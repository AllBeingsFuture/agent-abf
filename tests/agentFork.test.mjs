import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { fixture, finishHeld, mcp, until } from './agentFixture.mjs'
import { offline } from './offline.mjs'
import { agentConversation } from '../build/forks.js'

const requests = log => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
const adapter = ({ dir }, modes = true) => offline(dir, [
  '--record', join(dir, 'requests'), 'modern', '--fork', ...(modes ? ['--codex-modes'] : []),
])

test('full Codex forks inherit the source session once and resume their own thread', { timeout: 12000 }, async ctx => {
  const { e, lead, call, find, log } = await fixture(ctx, { workflow: { codexMode: 'read-only' } }, adapter)
  const args = { task_name: 'review', message: 'review code', agent_type: 'explorer', model: 'Fast', reasoning_effort: 'high' }
  assert.deepEqual(await call('spawn_agent', args), { task_name: '/root/review' })
  // The source must not advance past spawn before the fork takes its snapshot.
  assert.ok(requests(log).some(r => r.method === 'session/fork'))
  assert.match((await call('wait_agent')).messages[0], /local result/)
  const child = find('review')
  assert.equal(child.session, lead.session + '-fork')
  assert.equal(child.model, 'Fast')
  assert.equal(child.controls.find(c => c.kind === 'reasoning').value, 'high')
  assert.equal(child.forkContext, undefined)
  const fork = requests(log).find(r => r.method === 'session/fork')
  assert.equal(fork.params.sessionId, lead.session)
  assert.match(fork.params.systemPrompt.content[0].text, /You are \/root\/review/)
  const assignment = requests(log).at(-1).params.prompt[0].text
  assert.doesNotMatch(assignment, /hold-test/)
  assert.match(assignment, /You are \/root\/review\. Report to \/root\..*Your assigned role is explorer\./s)
  e.release(child.id)
  await call('followup_task', { target: 'review', message: 'fix' })
  assert.equal((await call('wait_agent')).timed_out, false)
  assert.equal(requests(log).filter(r => r.method === 'session/fork').length, 1)
  assert.equal(requests(log).find(r => r.method === 'session/load').params.sessionId, child.session)
  await call('spawn_agent', { task_name: 'isolated', message: 'review', fork_turns: 'none' })
  assert.equal((await call('wait_agent')).timed_out, false)
  assert.equal(requests(log).filter(r => r.method === 'session/new').length, 2)
  assert.doesNotMatch(requests(log).at(-1).params.prompt[0].text, /hold-test/)
})

for (const manual of [false, true]) {
  test(`failed image copy rolls back the entire ${manual ? 'plan' : 'native fork'} and permits a retry`, { timeout: 15000 }, async ctx => {
    const image = { preview: 'data:image/jpeg;base64,/9j/AA==', data: '/9j/AA==' }
    const { e, lead, call } = await fixture(ctx, manual ? { manual, text: 'plan' } : {}, adapter)
    // The offline adapter immediately finishes image prompts. Add the originals once the lead is ready.
    lead.pendingImages = lead.messages[0].images = e.attachments.store(lead.id, [image, image])
    if (manual) {
      lead.phase = 'plan'
      lead.steps = ['first', 'second'].map(title => ({ title, brief: 'inspect', agent: 'codex' }))
    }
    const launch = () => manual ? e.command('launch', { id: lead.id }, true)
      : call('spawn_agent', { task_name: 'first', message: 'inspect' })
    const count = () => e.db.prepare('SELECT COUNT(*) AS n FROM attachments').get().n
    const last = e.state.lastSeq
    assert.equal(count(), 2)
    e.db.exec(`CREATE TEMP TRIGGER fail_image BEFORE INSERT ON attachments
      WHEN (SELECT COUNT(*) FROM attachments) = ${manual ? 5 : 3}
      BEGIN SELECT RAISE(ABORT, 'image copy failed'); END`)
    await assert.rejects(launch(), /image copy failed/)
    e.pump()
    assert.equal(count(), 2)
    assert.equal(e.state.lastSeq, last)
    assert.deepEqual(e.state.tasks.map(t => t.id), [lead.id])
    assert.equal(e.pendingForks.size, 0)
    assert.equal(lead.teamLog, undefined)
    e.db.exec('DROP TRIGGER fail_image')
    await launch()
    assert.equal(count(), manual ? 6 : 4)
    assert.equal(e.state.tasks.length, manual ? 3 : 2)
    assert.equal(e.state.tasks.at(-2).seq, last + 1)
  })
}

test('a different channel receives visible context without opening the source session', { timeout: 12000 }, async ctx => {
  const { e, call, find, log } = await fixture(ctx, {}, async init => {
    adapter(init)
    const workerChannel = await init.e.command('codexChannels', {
      action: 'save', name: 'other', baseUrl: 'https://example.invalid/v1', apiKey: 'fixture',
    }, true)
    init.options.workflow = { workerChannel }
  })
  await call('spawn_agent', { task_name: 'other', message: 'review' })
  const child = find('other')
  await until(() => e.links.get(child.id)?.currentPrompt)
  finishHeld(e, child)
  assert.equal((await call('wait_agent')).timed_out, false)
  assert.equal(requests(log).some(r => r.method === 'session/fork'), false)
  assert.match(requests(log).at(-1).params.prompt[0].text, /user hold-test/)
})

test('an unconfirmed fork cannot receive a prompt', { timeout: 12000 }, async ctx => {
  const { e, lead, call, find, log } = await fixture(ctx, { workflow: { codexMode: 'read-only' } }, init => adapter(init, false))
  await call('spawn_agent', { task_name: 'unsafe', message: 'review' })
  assert.match((await call('wait_agent')).messages[0], /无法确认 Codex 子任务权限/)
  assert.equal(find('unsafe').phase, 'failed')
  assert.equal(find('unsafe').session, undefined)
  assert.equal(requests(log).filter(r => r.method === 'session/prompt').length, 1)

  // A retry on a capable but different channel must not fork the now-advanced parent.
  const child = find('unsafe')
  assert.equal(child.agentFork.session, undefined)
  lead.messages.push({ role: 'agent', text: 'after-snapshot' })
  const channel = await e.command('codexChannels', {
    action: 'save', name: 'retry', baseUrl: 'https://example.invalid/v1', apiKey: 'fixture',
  }, true)
  await e.command('switchChannel', { id: child.id, channel }, true)
  adapter({ dir: e.dir })
  await call('followup_task', { target: 'unsafe', message: 'retry review' })
  await until(() => e.links.get(child.id)?.currentPrompt)
  finishHeld(e, child)
  await call('wait_agent')
  const calls = requests(log)
  assert.equal(calls.filter(r => r.method === 'session/fork').length, 1)
  assert.equal(calls.filter(r => r.method === 'session/new').length, 2)
  const retry = calls.findLast(r => r.method === 'session/prompt').params.prompt[0].text
  assert.match(retry, /user hold-test/)
  assert.doesNotMatch(retry, /after-snapshot/)
})

test('interrupting a pending native fork releases the source and retries from captured text', { timeout: 12000 }, async ctx => {
  const { e, call, find, log } = await fixture(ctx, {}, adapter)
  const gate = Promise.withResolvers()
  const connect = e.connect.bind(e)
  let blocked = false
  e.connect = async (task, ...args) => {
    if (task.parent && !blocked) {
      blocked = true
      await gate.promise
      throw Error('cancelled during startup')
    }
    return connect(task, ...args)
  }
  const spawning = call('spawn_agent', { task_name: 'pending', message: 'check' })
  try {
    await until(() => blocked)
    await call('interrupt_agent', { target: 'pending' })
    await spawning
    assert.equal(e.pendingForks.size, 0)
  } finally {
    gate.resolve()
  }
  const child = find('pending')
  await until(() => !e.jobs.has(child.id))
  await call('followup_task', { target: 'pending', message: 'retry' })
  await until(() => e.links.get(child.id)?.currentPrompt)
  finishHeld(e, child)
  await call('wait_agent')
  assert.equal(requests(log).some(r => r.method === 'session/fork'), false)
  assert.match(requests(log).findLast(r => r.method === 'session/prompt').params.prompt[0].text, /user hold-test/)
})

test('nested fallback history follows the original fork boundary after follow-ups', () => {
  const root = { id: 'r', messages: [{ role: 'user', text: 'initial' }, { role: 'tool', text: 'local only' },
    { role: 'agent', text: 'later' }] }
  const child = { id: 'c', parent: 'r', agentFork: { end: 2 }, messages: [{ role: 'user', text: 'research' },
    { role: 'agent', text: 'findings' }] }
  const leaf = { parent: 'c', agentFork: { end: 2 }, messages: [{ role: 'user', text: 'verify' }] }
  assert.equal(agentConversation(leaf, [root, child]), 'user initial\nuser research\nagent findings\nuser verify')
  delete child.agentFork
  assert.doesNotMatch(agentConversation(leaf, [root, child]), /initial/)
})

test('restart keeps unread mail and paused worker identities without replaying work', { timeout: 15000 }, async ctx => {
  const { lead, call, find, log, restart } = await fixture(ctx, { workflow: { codexMode: 'read-only' } }, adapter)
  await call('spawn_agent', { task_name: 'owner', message: 'first' })
  await until(() => lead.teamReports?.[0]?.status === 'queued')
  const { id, session } = find('owner')
  await call('send_message', { target: 'owner', message: 'pending memo' })
  const count = requests(log).length
  const e = await restart()
  e.pump()
  assert.equal(e.jobs.size, 0)
  assert.equal(e.links.size, 0)
  assert.equal(requests(log).length, count)
  assert.equal(e.task(lead.id).teamReports[0].status, 'queued')
  await e.command('send', { id: lead.id, text: 'continue hold-test' }, true)
  await until(() => e.links.get(lead.id)?.currentPrompt)
  const active = mcp(ctx, e.links.get(lead.id).team.spec())
  assert.deepEqual((await active('list_agents')).agents.map(a => a.agent_name), ['/root'])
  await active('followup_task', { target: 'owner', message: 'second' })
  assert.match((await active('wait_agent')).messages[0], /Sender: \/root\/owner/)
  assert.equal(find('owner').id, id)
  const after = requests(log).slice(count)
  assert.deepEqual(after.filter(r => r.method === 'session/load').map(r => r.params.sessionId), [lead.session, session])
  const prompts = after.filter(r => r.method === 'session/prompt').map(r => r.params.prompt[0].text)
  assert.match(prompts[0], /FINAL_ANSWER.*local result/s)
  assert.match(prompts[1], /pending memo.*second/s)
  finishHeld(e, e.task(lead.id))
  await until(() => !e.jobs.size)
  assert.deepEqual(e.task(lead.id).teamReports.map(r => r.status), ['sent', 'sent'])
})
