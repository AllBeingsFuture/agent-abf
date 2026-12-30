import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, finishHeld, mcp, until } from './agentFixture.mjs'
import { offline } from './offline.mjs'

const requests = log => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
const configure = (dir, ...args) => offline(dir, ['--record', join(dir, 'requests'), ...args])
const channel = (e, name) => e.command('codexChannels', {
  action: 'save', name, baseUrl: 'https://example.invalid/' + name, apiKey: 'test-value',
}, true)
const spawn = (call, task_name) => call('spawn_agent', { task_name, message: 'review', fork_turns: 'none' })

test('read-only auto overrides an incompatible executor without dropping the worker channel', async ctx => {
  const workflow = { executor: 'claude', codexMode: 'read-only' }
  const { call, find } = await fixture(ctx, { workflow }, async ({ e }) => {
    workflow.workerChannel = await channel(e, 'restricted')
  })
  await assert.rejects(call('spawn_agent', { task_name: 'other', message: 'review', agent_type: 'claude' }), /Unavailable/)
  await spawn(call, 'assigned')
  await call('wait_agent')
  const worker = find('assigned')
  assert.equal(worker.agent, 'codex')
  assert.equal(worker.workflow.codexMode, 'read-only')
  assert.equal(worker.workflow.channel, workflow.workerChannel)
})

const modeOf = task => task.controls.find(c => c.kind === 'mode').value

test('a live read-only owner cannot prompt after its adapter stops confirming the mode', async ctx => {
  const { e, lead, log } = await fixture(ctx, { workflow: { codexMode: 'read-only' } },
    ({ dir }) => configure(dir, 'modern', '--modes'))
  assert.equal(modeOf(lead), 'plan')
  finishHeld(e, lead)
  await until(() => lead.phase === 'review' && !e.jobs.has(lead.id))
  const control = lead.controls.find(c => c.kind === 'mode')
  control.value = 'write'
  control.options = [{ id: 'read', name: 'Read' }, { id: 'write', name: 'Write' }]
  let requested
  e.links.get(lead.id).setControl = async (_, value) => { requested = value; return { controls: lead.controls } }
  await e.command('send', { id: lead.id, text: 'review again' }, true)
  await until(() => !e.jobs.has(lead.id))
  assert.equal(requested, 'read')
  assert.equal(lead.phase, 'failed')
  assert.match(lead.error, /无法确认 Codex 会话权限/)
  assert.equal(requests(log).filter(r => r.method === 'session/prompt').length, 1)
  assert.equal(e.hasLiveSession(lead), false)
})

for (const mode of ['read-only', 'workspace-write']) {
  test('tightening the owner to ' + mode + ' blocks direct and automatic reuse of broader workers', async ctx => {
    const { e, lead, call, find, log } = await fixture(ctx, { workflow: { codexMode: 'agent-full-access' } },
      ({ dir }) => configure(dir, 'modern', '--codex-modes'))
    await spawn(call, 'old')
    await call('wait_agent')
    const workers = [find('old')]
    assert.equal(modeOf(workers[0]), 'agent-full-access')
    if (mode === 'read-only') {
      await call('spawn_agent', { task_name: 'other', worker_provider: 'claude', message: 'review', fork_turns: 'none' })
      await call('wait_agent')
      workers.push(find('other'))
    }
    finishHeld(e, lead)
    await until(() => lead.phase === 'review' && !e.jobs.size)
    await e.command('chatMode', { id: lead.id, mode }, true)
    const beforeSend = requests(log).length
    await e.command('send', { id: lead.id, text: 'hold-test' }, true)
    // The client sets currentPrompt before the offline adapter records the request.
    await until(() => requests(log).slice(beforeSend).some(r => r.method === 'session/prompt'))
    const count = requests(log).length
    for (const worker of workers) {
      await assert.rejects(e.command('send', { id: worker.id, text: 'direct fix' }, true), /超出主助手权限/)
      await assert.rejects(call('followup_task', { target: worker.agentPath, message: 'fix' }), /broader permissions/)
      assert.equal(worker.phase, 'review')
      assert.ok(!worker.teamInbox?.length)
    }
    assert.equal(requests(log).length, count)
    await spawn(call, 'new')
    await call('wait_agent')
    assert.equal(modeOf(find('new')), mode)
  })
}

test('an idle member cannot accept a direct turn while the owner is switching permissions', async ctx => {
  const { e, lead, call, find } = await fixture(ctx, { workflow: { codexMode: 'agent-full-access' } },
    ({ dir }) => configure(dir, 'modern', '--codex-modes'))
  await spawn(call, 'old')
  await call('wait_agent')
  finishHeld(e, lead)
  await until(() => lead.phase === 'review' && !e.jobs.size)
  const worker = find('old')
  const link = e.links.get(lead.id)
  const setControl = link.setControl.bind(link)
  const gate = Promise.withResolvers()
  let pending = false
  link.setControl = async (...args) => {
    pending = true
    await gate.promise
    return setControl(...args)
  }
  const change = e.command('chatMode', { id: lead.id, mode: 'workspace-write' }, true)
  const send = () => e.command('send', { id: worker.id, text: 'direct fix' }, true)
  try {
    await until(() => pending)
    await assert.rejects(send(), /主助手正在处理请求/)
    assert.equal(worker.phase, 'review')
    assert.ok(!worker.messages.some(m => m.text === 'direct fix'))
  } finally {
    gate.resolve()
    await change
  }
  assert.equal(modeOf(lead), 'workspace-write')
  await assert.rejects(send(), /超出主助手权限/)
})

test('widening the owner does not upgrade an existing read-only worker on reload', async ctx => {
  const { e, lead, call, find } = await fixture(ctx, { workflow: { codexMode: 'read-only' } },
    ({ dir }) => configure(dir, 'modern', '--codex-modes'))
  await spawn(call, 'reader')
  await call('wait_agent')
  const reader = find('reader')
  finishHeld(e, lead)
  await until(() => lead.phase === 'review' && !e.jobs.size)
  e.release(reader.id)
  await e.command('chatMode', { id: lead.id, mode: 'workspace-write' }, true)
  await e.command('send', { id: lead.id, text: 'hold-test' }, true)
  await until(() => e.links.get(lead.id)?.currentPrompt)
  await call('followup_task', { target: 'reader', message: 'review again' })
  await call('wait_agent')
  assert.equal(reader.phase, 'review', reader.error)
  assert.equal(modeOf(reader), 'read-only')
})

for (const adapter of ['modern', 'legacy']) {
  test('live permission switches update advertised and enforced providers on ' + adapter + ' ACP', async ctx => {
    const { e, lead, log, call } = await fixture(ctx, { workflow: { codexMode: 'agent' } },
      ({ dir }) => configure(dir, adapter, '--codex-modes'))
    const link = e.links.get(lead.id)
    for (const mode of ['read-only', 'agent']) {
      finishHeld(e, lead)
      await until(() => lead.phase === 'review' && !e.jobs.has(lead.id))
      await e.command('chatMode', { id: lead.id, mode }, true)
      await e.command('send', { id: lead.id, text: 'hold-test' }, true)
      await until(() => link.currentPrompt)
      assert.equal(e.links.get(lead.id), link)
      const args = { task_name: 'other', message: 'review', agent_type: 'claude', fork_turns: 'none' }
      if (mode === 'read-only') await assert.rejects(call('spawn_agent', args), /Unavailable/)
      else {
        await call('spawn_agent', args)
        await call('wait_agent')
      }
      const prompt = requests(log).findLast(r => r.method === 'session/prompt' && r.params.prompt[0].text.endsWith('hold-test'))
      assert.match(prompt.params.prompt[0].text, mode === 'read-only'
        ? /Available worker_provider values: codex\./ : /Available worker_provider values: codex, claude/)
    }
  })
}

for (const [initial, current] of [['agent-full-access', 'workspace-write'], ['workspace-write', 'agent']]) {
  test(`Codex via a resumed Claude worker keeps the narrower mode after ${initial} → ${current}`, async ctx => {
    const { e, lead, call, find } = await fixture(ctx, { workflow: { codexMode: initial } },
      ({ dir }) => configure(dir, 'modern', '--codex-modes'))
    await call('spawn_agent', { task_name: 'owner', worker_provider: 'claude', message: 'review', fork_turns: 'none' })
    await call('wait_agent')
    const owner = find('owner')
    assert.equal(owner.agent, 'claude')
    assert.equal(owner.workflow.codexMode, initial)
    finishHeld(e, lead)
    await until(() => lead.phase === 'review' && !e.jobs.size)
    await e.command('chatMode', { id: lead.id, mode: current }, true)
    await e.command('send', { id: lead.id, text: 'hold-test' }, true)
    await until(() => e.links.get(lead.id)?.currentPrompt)
    await call('followup_task', { target: 'owner', message: 'hold-test' })
    await until(() => e.links.get(owner.id)?.currentPrompt)
    const nested = mcp(ctx, e.links.get(owner.id).team.spec())
    await nested('spawn_agent', { task_name: 'leaf', worker_provider: 'codex', message: 'review', fork_turns: 'none' })
    await nested('wait_agent')
    const leaf = find('owner/leaf')
    assert.equal(leaf.phase, 'review', leaf.error)
    assert.equal(leaf.agent, 'codex')
    assert.equal(leaf.workflow.codexMode, 'workspace-write')
    assert.equal(modeOf(leaf), 'workspace-write')
    finishHeld(e, owner)
    await call('wait_agent')
  })
}

test('nested Codex workers honor the nearest route and explicit local default', async ctx => {
  let a, b
  const { e, call, log, find } = await fixture(ctx, {}, async ({ dir, e, options }) => {
    configure(dir, 'modern', '--record-channel')
    a = await channel(e, 'a')
    b = await channel(e, 'b')
    options.workflow = { workerChannel: a }
  })
  await spawn(call, 'owner')
  await call('wait_agent')
  const owner = find('owner')
  assert.equal(owner.workflow.channel, a)
  for (const [route, name] of [[b, 'alternate'], ['', 'local']]) {
    await until(() => owner.phase === 'review' && !e.jobs.has(owner.id))
    await e.command('switchChannel', { id: owner.id, worker: true, channel: route }, true)
    await call('followup_task', { target: 'owner', message: 'hold-test' })
    await until(() => e.links.get(owner.id)?.currentPrompt)
    const nested = mcp(ctx, e.links.get(owner.id).team.spec())
    await spawn(nested, name)
    await nested('wait_agent')
    assert.equal(find('owner/' + name).workflow.channel, route || undefined)
    const actual = requests(log).findLast(r => r.method === 'fixture/channel')
    assert.equal(actual.baseUrl, route ? 'https://example.invalid/b' : undefined)
    finishHeld(e, owner)
    await call('wait_agent')
  }
})
