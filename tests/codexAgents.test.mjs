import test from 'node:test'
import { fixture, mcp, until, finishHeld } from './agentFixture.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { agentCompletion, AgentWaits, dispatchAgentTool } from '../build/codexAgents.js'
import { Engine } from '../build/engine.js'
import { git } from '../build/git.js'
import { offline, removeOffline } from './offline.mjs'

test('Rust V2 path, admission, addressing and wait semantics', () => {
  const root = { agentPath: '/root', phase: 'running' }
  const lead = { agentPath: '/root/ui', phase: 'running' }
  const worker = { agentPath: '/root/ui/edit', phase: 'review' }
  const other = { agentPath: '/root/ui2', phase: 'running' }
  const team = [worker, other, root, lead]
  const call = (name, args, limit = 3) => dispatchAgentTool(lead, team, limit, name, args)
  assert.deepEqual(call('list_agents', { path_prefix: '/root/ui' }).result.agents.map(a => a.agent_name),
    ['/root/ui', '/root/ui/edit'])
  const task = { task_name: 'review', message: 'Look at the diff' }
  assert.equal(call('spawn_agent', task).path, '/root/ui/review')
  assert.equal(call('spawn_agent', task).full, true)
  assert.equal(call('spawn_agent', { ...task, fork_turns: 'none' }).full, false)
  assert.throws(() => call('spawn_agent', { ...task, task_name: 'edit' }), /already exists/)
  assert.throws(() => call('spawn_agent', { ...task, task_name: '../foo' }), /must not contain/)
  assert.throws(() => call('spawn_agent', { ...task, channel: 'outside' }), /unknown field/)
  assert.throws(() => call('spawn_agent', task, 2), /limit reached/)
  assert.throws(() => call('interrupt_agent', { target: '/root' }), /not a spawned/)
  assert.throws(() => call('interrupt_agent', { target: '/root/ui' }), /itself/)
  assert.throws(() => call('send_message', { target: 'missing', message: 'test' }), /not found/)
  assert.equal(call('send_message', { target: 'edit', message: 'read later' }).trigger, false)
  assert.equal(call('followup_task', { target: 'edit', message: 'fix' }).trigger, true)
  assert.match(agentCompletion({ senderPath: worker.agentPath, text: 'failed', failure: true }),
    /Task name: \/root\/ui\nSender: \/root\/ui\/edit.*Agent errored: failed/s)
  assert.equal(call('wait_agent', {}).timeout, 30000)
  assert.equal(call('wait_agent', { timeout_ms: 1 }).timeout, 10000)
  assert.throws(() => call('wait_agent', { timeout_ms: 3600001 }), /at most/)
  assert.equal(dispatchAgentTool(root, [], 3, 'wait_agent', {}, 'TimedOut').result.timed_out, true)
})

test('only the addressed waiter wakes and cancelled waits release their subscription', async () => {
  const waits = new AgentWaits()
  const ctrl = new AbortController()
  const first = waits.wait('first', 1000, ctrl.signal)
  const second = waits.wait('second', 1000, ctrl.signal)
  waits.wake('first', 'Steered')
  assert.equal(await first, 'Steered')
  ctrl.abort()
  await assert.rejects(second, /cancelled/)
  assert.equal(waits.wake('second'), false)
  assert.equal(await waits.wait('first', 1, new AbortController().signal), 'TimedOut')
})

test('ACP + MCP runs disjoint providers in one checkout, returns the first report and reuses its owner', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find, log } = await fixture(ctx)
  assert.equal(lead.agentPath, '/root')
  await call('spawn_agent', { task_name: 'slow', message: 'hold-test', fork_turns: 'none' })
  const slow = find('slow')
  await call('spawn_agent', { task_name: 'fast', message: 'review', agent_type: 'claude', fork_turns: 'none' })
  const fast = find('fast')
  assert.equal(fast.agent, 'claude')
  const first = await call('wait_agent')
  assert.match(first.messages[0], /FINAL_ANSWER.*Sender: \/root\/fast.*local result/s)
  assert.equal(slow.phase, 'running')
  assert.equal(fast.cwd, lead.cwd)
  assert.equal(slow.branch, lead.branch)
  assert.equal(lead.teamReports[0].status, 'sent')
  await call('send_message', { target: 'fast', message: 'note' })
  assert.equal(fast.phase, 'review')
  await call('followup_task', { target: '/root/fast', message: 'fix' })
  const next = await call('wait_agent')
  assert.equal(next.messages.length, 1)
  assert.equal(lead.teamReports.length, 2)
  assert.equal(e.state.tasks.length, 3)
  const requests = readFileSync(log, 'utf8').trim().split('\n').map(s => JSON.parse(s))
  assert.ok(requests.some(r => r.params.systemPrompt?.content[0].text.includes('Proactive multi-agent delegation')))
  assert.ok(requests.some(r => r.params._meta?.claudeCode?.options.disallowedTools.includes('Agent')))
  assert.ok(requests.some(r => /MESSAGE.*note.*NEW_TASK.*fix/s.test(r.params.prompt?.[0].text)))
  assert.doesNotMatch(JSON.stringify(requests), /ABF_AUTO_|Never spawn agents yourself/)
  assert.deepEqual(await call('interrupt_agent', { target: 'slow' }), { previous_status: 'running' })
  assert.equal(slow.phase, 'paused')
  await call('followup_task', { target: 'slow', message: 'resume' })
  assert.match((await call('wait_agent')).messages[0], /Sender: \/root\/slow/)
  assert.equal(slow.phase, 'review')
})

test('nested V2 results go to the immediate parent and user input breaks wait', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find } = await fixture(ctx)
  await call('spawn_agent', { task_name: 'review', message: 'hold-test' })
  const owner = find('review')
  await until(() => e.links.get(owner.id)?.currentPrompt)
  const childCall = mcp(ctx, e.links.get(owner.id).team.spec())
  await childCall('spawn_agent', { task_name: 'scope', message: 'check', fork_turns: 'none' })
  const result = await childCall('wait_agent')
  assert.match(result.messages[0], /Task name: \/root\/review\nSender: \/root\/review\/scope/)
  assert.equal(lead.teamReports.length, 0)
  assert.equal(find('review/scope').cwd, lead.cwd)
  const pending = call('wait_agent')
  await until(() => e.waits.waits.has(lead.id))
  await e.command('send', { id: lead.id, text: 'changed request' }, true)
  assert.match((await pending).message, /interrupted by new input/)
  e.stopTask(lead)
  assert.equal(owner.phase, 'paused')
  await e.command('session', { id: lead.id, action: 'archive' })
  assert.ok([lead, owner, find('review/scope')].every(t => t.archived))
})

test('nested automatic assessment sends only the new reply, even without ACP message IDs', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find } = await fixture(ctx)
  await call('spawn_agent', { task_name: 'owner', message: 'hold-test', fork_turns: 'none' })
  const owner = find('owner')
  await until(() => e.links.get(owner.id)?.currentPrompt)
  const parent = mcp(ctx, e.links.get(owner.id).team.spec())
  await parent('spawn_agent', { task_name: 'leaf', message: 'hold-test', fork_turns: 'none' })
  const leaf = find('owner/leaf')
  await until(() => e.links.get(leaf.id)?.currentPrompt)
  finishHeld(e, owner)
  await until(() => owner.phase === 'team')
  finishHeld(e, leaf)
  await until(() => lead.teamReports?.length && owner.phase === 'review')
  // The fixture emits two chunks per reply; the automatic prompt adds no user message.
  assert.deepEqual(owner.messages.filter(m => m.role === 'agent').map(m => m.text), ['local result', 'local result'])
  assert.deepEqual(owner.teamReports.map(r => [r.senderPath, r.status]), [['/root/owner/leaf', 'sent']])
  assert.deepEqual(lead.teamReports.map(r => [r.senderPath, r.text]), [['/root/owner', 'local result']])
})

for (const live of [true, false]) {
  test(`four results arrive once without wait or user input (${live ? 'live' : 'next prompt'})`, { timeout: 15000 }, async ctx => {
    const { e, lead, call, find, log } = await fixture(ctx, { text: live ? 'steer-test' : 'hold-test' })
    const names = ['a', 'b', 'c', 'd']
    await Promise.all(names.map(task_name => call('spawn_agent', { task_name, message: 'hold-test', fork_turns: 'none' })))
    await until(() => names.every(name => e.links.get(find(name).id)?.currentPrompt))
    for (const name of names) finishHeld(e, find(name))
    await until(() => lead.teamReports?.length === names.length)
    if (live) {
      await until(() => lead.teamReports.every(r => r.status === 'sent'))
      assert.equal(lead.phase, 'running')
    } else {
      assert.ok(lead.teamReports.every(r => r.status === 'queued'))
      finishHeld(e, lead)
      await until(() => lead.phase === 'review')
      assert.ok(lead.teamReports.every(r => r.status === 'sent'))
    }
    // Count actual ACP payloads, including multiple reports batched in a single request.
    const requests = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const report = /Message Type: FINAL_ANSWER\nTask name: \/root\nSender: (\S+)\nPayload:\nlocal result/g
    const deliveries = requests.flatMap(({ method, params }) =>
      [...(params.prompt?.[0].text ?? '').matchAll(report)].map(([, sender]) => [sender, method]))
    assert.deepEqual(deliveries.sort(), names.map(name => ['/root/' + name, live ? '_session/steering' : 'session/prompt']))
  })
}

test('Gemini worker uses ACP, preserves managed settings and receives only the abf tool bridge', { timeout: 15000 }, async ctx => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-gemini-test-'))
  const entry = join(dir, 'gemini.js')
  const settings = join(dir, 'system.json')
  const log = join(dir, 'requests')
  const previous = { ...process.env }
  const keys = ['GEMINI_CLI_EXECUTABLE', 'GEMINI_CLI_SYSTEM_SETTINGS_PATH']
  ctx.after(() => {
    for (const key of keys) {
      if (previous[key] == null) delete process.env[key]
      else process.env[key] = previous[key]
    }
    return removeOffline(dir)
  })
  writeFileSync(settings, JSON.stringify({ experimental: { enableAgents: true }, security: { strict: true } }))
  writeFileSync(entry, [
    'const fs = require("node:fs")',
    'if (process.argv[2] !== "--acp") throw Error("expected ACP")',
    'const s = JSON.parse(fs.readFileSync(process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH))',
    'if (!s.security.strict || s.experimental.enableAgents !== false) throw Error("bad settings")',
    'process.argv.splice(2, 1, "--record", ' + JSON.stringify(log) + ', "modern")',
    'void import(' + JSON.stringify(new URL('./fake.mjs', import.meta.url).href) + ')',
  ].join('\n'), { mode: 0o700 })
  process.env.GEMINI_CLI_EXECUTABLE = entry
  process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = settings
  const { call, find, lead } = await fixture(ctx, { geminiWorker: true })
  await assert.rejects(call('spawn_agent', { task_name: 'wrong', agent_type: 'codex', message: 'x' }), /Unavailable/)
  await call('spawn_agent', { task_name: 'gemini', message: 'check', fork_turns: 'none' })
  const result = await call('wait_agent')
  assert.match(result.messages[0], /local result/)
  assert.equal(find('gemini').cwd, lead.cwd)
  const first = JSON.parse(readFileSync(log, 'utf8').split('\n')[0])
  assert.deepEqual(first.params.mcpServers.map(s => s.name), ['abf_team'])
  assert.equal(JSON.parse(readFileSync(settings, 'utf8')).experimental.enableAgents, true)
})

test('turn completion before worker results does not wait for the whole team or drop a follow-up', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find } = await fixture(ctx)
  await call('spawn_agent', { task_name: 'late', message: 'hold-test', fork_turns: 'none' })
  await call('spawn_agent', { task_name: 'early', message: 'hold-test', fork_turns: 'none' })
  await until(() => e.links.get(find('early').id)?.currentPrompt)
  // Simulate an ACP transport that cannot inject input while a model is running.
  // End only the root prompt, then the first worker, via the local fixture.
  finishHeld(e, lead)
  await until(() => lead.phase === 'team')
  finishHeld(e, find('early'))
  await until(() => lead.teamReports?.[0]?.status === 'sent')
  assert.equal(find('late').phase, 'running')
  assert.equal(lead.phase, 'team')
  finishHeld(e, find('late'))
  await until(() => lead.phase === 'review')
  assert.deepEqual(lead.teamReports.map(r => r.status), ['sent', 'sent'])
  await e.command('send', { id: lead.id, text: 'hold-test' }, true)
  await until(() => e.links.get(lead.id)?.currentPrompt)
  await call('followup_task', { target: 'early', message: 'correct' })
  assert.match((await call('wait_agent')).messages[0], /Sender: \/root\/early/)
  finishHeld(e, lead)
  await until(() => lead.phase === 'review')
  assert.equal(e.state.tasks.length, 3)
})

test('an idle provider unloads at capacity and a follow-up restores its original path and session', { timeout: 15000 }, async ctx => {
  const { e, call, find, log } = await fixture(ctx)
  e.maxWorkers = 1
  await call('spawn_agent', { task_name: 'one', message: 'start', fork_turns: 'none' })
  await call('wait_agent')
  const one = find('one')
  await call('spawn_agent', { task_name: 'two', message: 'next', fork_turns: 'none' })
  await call('wait_agent')
  assert.equal(e.hasLiveSession(one), false)
  assert.deepEqual((await call('list_agents', { path_prefix: 'one' })).agents, [])
  assert.deepEqual(await call('interrupt_agent', { target: 'one' }), { previous_status: 'not_found' })
  await assert.rejects(call('spawn_agent', { task_name: 'one', message: 'duplicate' }), /already exists/)
  await call('followup_task', { target: 'one', message: 'finish' })
  assert.match((await call('wait_agent')).messages[0], /Sender: \/root\/one/)
  assert.equal(find('one').id, one.id)
  assert.equal(e.hasLiveSession(one), true)
  assert.equal((await call('list_agents', { path_prefix: 'one' })).agents[0].agent_status.completed, 'local result')
  assert.equal(e.hasLiveSession(find('two')), false)
  assert.match(readFileSync(log, 'utf8'), /session\/load/)
})

test('waking an idle parent during a nested follow-up waits for a shared worker slot', { timeout: 15000 }, async ctx => {
  const { e, call, find } = await fixture(ctx)
  e.maxWorkers = 3
  const spawn = (dispatch, task_name, message = 'hold-test') =>
    dispatch('spawn_agent', { task_name, message, fork_turns: 'none' })
  const prompting = task => e.links.get(task.id)?.currentPrompt
  const running = () => e.state.tasks.filter(t => t.parent && e.jobs.has(t.id))

  await spawn(call, 'owner')
  const owner = find('owner')
  await until(() => prompting(owner))
  const parentCall = mcp(ctx, e.links.get(owner.id).team.spec())
  await spawn(parentCall, 'leaf', 'review')
  await parentCall('wait_agent')
  finishHeld(e, owner)
  await call('wait_agent')
  assert.equal(owner.phase, 'review')

  const leaf = find('owner/leaf')
  await spawn(call, 'one')
  await spawn(call, 'two')
  await call('followup_task', { target: 'owner/leaf', message: 'hold-test' })
  await until(() => [find('one'), find('two'), leaf].every(prompting))
  const leafCall = mcp(ctx, e.links.get(leaf.id).team.spec())
  await leafCall('send_message', { target: '/root/owner', message: 'status hold-test' })
  assert.equal(running().length, e.maxWorkers)
  assert.equal(e.jobs.has(owner.id), false)

  finishHeld(e, find('one'))
  await until(() => prompting(owner))
  assert.equal(running().length, e.maxWorkers)
  assert.equal(owner.phase, 'running')
  assert.equal(leaf.phase, 'running')
})

test('new chats ignore stale orchestration options and never enable team tools', async ctx => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-v2-chat-'))
  const log = join(dir, 'requests')
  const e = new Engine(dir, offline(dir, ['--record', log, 'modern']), process.execPath, () => {})
  ctx.after(async () => {
    e.shutdown()
    await until(() => !e.jobs.size)
    e.db.close()
    await removeOffline(dir)
  })
  const id = await e.command('chat', { agent: 'codex', auto: true, manual: true, workerChannel: 'stale', text: 'question' })
  await until(() => !e.jobs.size)
  const chat = e.task(id)
  assert.equal(chat.phase, 'review', chat.error)
  assert.equal(chat.auto, undefined)
  assert.equal(chat.manual, undefined)
  assert.equal(chat.agentPath, undefined)
  assert.equal(chat.workflow.workerChannel, undefined)
  assert.equal(e.links.get(id)?.team, undefined)
  assert.doesNotMatch(readFileSync(log, 'utf8'), /Proactive multi-agent delegation is active|ABF_AUTO_/)
  assert.equal(chat.messages.at(-1).text, 'local result')
})

test('manual worker stop wakes a parent already waiting for the next result', { timeout: 10000 }, async ctx => {
  const { e, lead, call, find } = await fixture(ctx)
  await call('spawn_agent', { task_name: 'work', message: 'hold-test', fork_turns: 'none' })
  const worker = find('work')
  const result = call('wait_agent').catch(error => error.message)
  await until(() => e.waits.waits.has(lead.id))
  e.stopTask(worker)
  assert.equal(e.waits.waits.has(lead.id), false)
  assert.equal((await result).timed_out, false)
  assert.equal(worker.phase, 'paused')
  assert.equal(lead.teamReports.length, 0)
})

test('a disconnected lead leaves no running workers in the shared checkout', { timeout: 10000 }, async ctx => {
  const { e, lead, call, find } = await fixture(ctx)
  await call('spawn_agent', { task_name: 'build', message: 'hold-test', fork_turns: 'none' })
  const worker = find('build')
  await call('spawn_agent', { task_name: 'early', message: 'check', fork_turns: 'none' })
  await until(() => e.links.get(worker.id)?.currentPrompt && lead.teamReports?.length === 1)
  e.links.get(lead.id).close()
  await until(() => lead.phase === 'failed')
  assert.equal(worker.phase, 'paused')
  assert.equal(e.hasLiveSession(worker), false)
  assert.equal(lead.teamReports[0].status, 'queued')
  await e.command('send', { id: lead.id, text: 'resume' }, true)
  await until(() => lead.phase === 'review')
  assert.deepEqual(lead.teamReports.map(r => [r.senderPath, r.status]), [['/root/early', 'sent']])
  assert.equal(worker.phase, 'paused')
})

test('a nested owner failure stops its subtree, reports once and leaves siblings alone', { timeout: 10000 }, async ctx => {
  const { e, call, lead, find } = await fixture(ctx)
  for (const task_name of ['owner', 'sibling'])
    await call('spawn_agent', { task_name, message: 'hold-test', fork_turns: 'none' })
  const owner = find('owner')
  await until(() => e.links.get(owner.id)?.currentPrompt)
  const nested = mcp(ctx, e.links.get(owner.id).team.spec())
  await nested('spawn_agent', { task_name: 'leaf', message: 'hold-test', fork_turns: 'none' })
  const leaf = find('owner/leaf')
  await until(() => e.links.get(leaf.id)?.currentPrompt)
  e.links.get(owner.id).close()
  const first = await call('wait_agent')
  assert.match(first.messages[0], /Sender: \/root\/owner.*Agent errored/s)
  assert.equal(leaf.phase, 'paused')
  assert.equal(find('sibling').phase, 'running')
  assert.equal(lead.teamReports.length, 1)
  await assert.rejects(call('followup_task', { target: 'owner/leaf', message: 'fix' }), /Resume the parent/)
  await call('followup_task', { target: 'owner', message: 'recover' })
  const recovered = await call('wait_agent')
  assert.match(recovered.messages[0], /Sender: \/root\/owner.*local result/s)
  assert.equal(leaf.phase, 'paused')
  assert.equal(find('sibling').phase, 'running')
})

test('several workers can finish together without losing or duplicating a result', { timeout: 10000 }, async ctx => {
  const { e, lead, call, find } = await fixture(ctx)
  const names = ['a', 'b', 'c', 'd']
  await Promise.all(names.map(task_name => call('spawn_agent', { task_name, message: 'hold-test', fork_turns: 'none' })))
  await until(() => names.every(n => e.links.get(find(n).id)?.currentPrompt))
  const pending = call('wait_agent')
  await until(() => e.waits.waits.has(lead.id))
  for (const name of names) finishHeld(e, find(name))
  const received = (await pending).messages
  await until(() => lead.teamReports.length === 4)
  if (received.length < names.length) received.push(...(await call('wait_agent')).messages)
  assert.deepEqual(received.map(m => m.match(/Sender: \/root\/(\w+)/)[1]).sort(), names)
  assert.ok(lead.teamReports.every(r => r.status === 'sent'))
})

test('followup_task rejects root targets and self messages are handled before the first spawn', async ctx => {
  const { call, lead } = await fixture(ctx)
  await assert.rejects(call('followup_task', { target: '/root', message: 'self' }), /root|itself/)
  await assert.rejects(call('send_message', { target: '/root', message: 'self' }), /itself/)
  assert.equal(lead.teamInbox, undefined)
})

test('a wait cannot outlive its ACP prompt or steal the next turn’s result', { timeout: 10000 }, async ctx => {
  const { e, lead, call, find } = await fixture(ctx)
  const abandoned = call('wait_agent').catch(error => error.message)
  await until(() => e.waits.waits.has(lead.id))
  finishHeld(e, lead)
  await until(() => lead.phase === 'review')
  assert.equal(e.waits.waits.has(lead.id), false)
  assert.match(await abandoned, /cancelled/i)
  await e.command('send', { id: lead.id, text: 'hold-test' }, true)
  await until(() => e.links.get(lead.id)?.currentPrompt)
  await call('spawn_agent', { task_name: 'new_turn', message: 'result', fork_turns: 'none' })
  const next = await call('wait_agent')
  assert.match(next.messages[0], /Sender: \/root\/new_turn/)
  assert.equal(find('new_turn').phase, 'review')
})

test('a passive message stays queued when the recipient is idle and is read with its next assignment', async ctx => {
  const { e, lead, call, find, log } = await fixture(ctx)
  await call('spawn_agent', { task_name: 'receiver', message: 'read', fork_turns: 'none' })
  await call('wait_agent')
  const worker = find('receiver')
  await call('send_message', { target: 'receiver', message: 'keep this context' })
  assert.equal(worker.phase, 'review')
  assert.equal(e.jobs.has(worker.id), false)
  assert.equal(lead.teamLog[0].status, 'queued')
  await call('followup_task', { target: 'receiver', message: 'handle changes' })
  await call('wait_agent')
  const text = readFileSync(log, 'utf8')
  assert.equal(text.split('keep this context').length, 2)
  assert.equal(lead.teamLog.filter(m => m.status === 'sent').length, 2)
})

test('a failed live delivery is recovered once by wait_agent', { timeout: 10000 }, async ctx => {
  const { e, lead, call } = await fixture(ctx, { text: 'steer-test' })
  const link = e.links.get(lead.id)
  const pending = Promise.withResolvers()
  const attempted = Promise.withResolvers()
  link.steer = async text => {
    attempted.resolve(text)
    return pending.promise
  }
  await call('spawn_agent', { task_name: 'first', message: 'check', fork_turns: 'none' })
  const text = await attempted.promise
  assert.match(text, /Sender: \/root\/first/)
  const result = call('wait_agent')
  pending.resolve(false)
  assert.deepEqual((await result).messages, [text])
  assert.equal(lead.teamReports[0].status, 'sent')
})

test('an adapter without mode metadata keeps read-only workers read-only', async ctx => {
  const { call, find } = await fixture(ctx, { workflow: { codexMode: 'read-only' } })
  await call('spawn_agent', { task_name: 'review', message: 'read', fork_turns: 'none' })
  await call('wait_agent')
  assert.equal(find('review').workflow.codexMode, 'read-only')
  await assert.rejects(call('spawn_agent', { task_name: 'other', agent_type: 'claude', message: 'read' }), /Unavailable/)
  assert.equal(find('other'), undefined)
})

test('a correction updates the original file on the lead branch while a sibling is running', async ctx => {
  const { e, call, lead, find } = await fixture(ctx)
  await call('spawn_agent', { task_name: 'slow', message: 'hold-test', fork_turns: 'none' })
  await call('spawn_agent', { task_name: 'editor', message: 'write code-A', fork_turns: 'none' })
  await call('wait_agent')
  const file = join(lead.cwd, 'result.txt')
  const editor = find('editor')
  const link = e.links.get(editor.id)
  assert.equal(readFileSync(file, 'utf8'), 'code-A')
  await call('followup_task', { target: 'editor', message: 'correct code-B' })
  const fixed = await call('wait_agent')
  assert.match(fixed.messages[0], /Sender: \/root\/editor/)
  assert.equal(readFileSync(file, 'utf8'), 'code-B')
  assert.equal(e.links.get(editor.id), link)
  assert.equal(find('slow').phase, 'running')
  assert.equal(await git(editor.cwd, 'branch', '--show-current'), lead.branch)
  assert.equal((await git(lead.cwd, 'worktree', 'list', '--porcelain')).match(/^worktree /gm).length, 2)
})
