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

for (const executor of [undefined, 'codex']) {
  test('Codex workers use the execution model with ' + (executor || 'automatic') + ' routing', async ctx => {
    const workflow = { planner: 'codex', executor, plannerModel: '6.3 Astra', model: 'Fast' }
    const { lead, log, call, find } = await fixture(ctx, { workflow })
    await spawn(call, 'assigned')
    await call('wait_agent')
    assert.equal(lead.model, workflow.plannerModel)
    assert.equal(find('assigned').model, workflow.model)
    assert.ok(requests(log).some(r => r.method === 'session/set_config_option' &&
      r.params.configId === 'model' && r.params.value === workflow.model))
  })
}

test('read-only auto overrides an incompatible executor without dropping the worker channel', async ctx => {
  const workflow = { executor: 'claude', model: 'Fast', codexMode: 'read-only' }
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
  assert.notEqual(worker.model, workflow.model)
})

for (const codexMode of ['read-only', 'workspace-write']) {
  test('manual confirmation respects Codex permissions in ' + codexMode, async ctx => {
    const restricted = codexMode === 'read-only'
    const workflow = { planner: 'codex', codexMode, model: 'Fast', plannerModel: '6.3 Astra' }
    const { e, lead, log } = await fixture(ctx, { manual: true, text: '检查导航和键盘操作', workflow },
      ({ dir }) => configure(dir, 'modern', '--windows-team', '--codex-modes'))
    assert.equal(lead.phase, 'plan', lead.error)
    const agents = ['codex', restricted ? 'codex' : 'claude']
    assert.deepEqual(lead.steps.map(step => step.agent), agents)
    if (restricted) {
      const prompt = requests(log).find(r => r.method === 'session/prompt').params.prompt[0].text
      assert.match(prompt, /agent IDs: \["codex"\]/)
      const steps = [lead.steps[0], { ...lead.steps[1], agent: 'claude' }]
      await assert.rejects(e.command('launch', { id: lead.id, steps }), /只读/)
      assert.equal(e.state.tasks.length, 1)
      assert.deepEqual(lead.steps.map(step => step.agent), agents)
    }
    await e.command('launch', { id: lead.id })
    if (restricted)
      await assert.rejects(e.command('teamAdd', { id: lead.id, agent: 'claude', text: 'review' }), /只读/)
    await until(() => !e.jobs.size)
    const workers = e.state.tasks.filter(t => t.parent === lead.id).reverse()
    assert.deepEqual(workers.map(t => t.agent), agents)
    assert.ok(workers.every(t => t.model === workflow.model && t.workflow.codexMode === codexMode))
    if (!restricted) {
      await e.command('chatMode', { id: lead.id, mode: 'read-only' }, true)
      for (const worker of workers) {
        const reply = { role: 'agent', text: 'MARK ' + JSON.stringify({ action: 'followup_task', to: worker.seq, text: 'fix' }) }
        e.teamReply(lead, lead, [reply], reply, 'MARK')
        assert.match(lead.messages.at(-1).text, /只读模式下无法续派/)
        await assert.rejects(e.command('send', { id: worker.id, text: 'direct fix' }, true), /超出主助手权限/)
        assert.ok(!worker.teamInbox?.length)
      }
    }
  })
}

const modeOf = task => task.controls.find(c => c.kind === 'mode').value

test('read-only manual plans confirm the adapter alias on the owner and every worker', async ctx => {
  const { e, lead, log } = await fixture(ctx, {
    manual: true, text: 'planning fixture', workflow: { codexMode: 'read-only' },
  }, ({ dir }) => configure(dir, 'modern', '--modes'))
  assert.equal(lead.phase, 'plan', lead.error)
  assert.equal(modeOf(lead), 'plan')
  const switches = () => requests(log).filter(r => r.method === 'session/set_config_option' && r.params.configId === 'mode')
  assert.equal(switches().length, 1)
  assert.ok(requests(log).findIndex(r => r.method === 'session/set_config_option' && r.params.configId === 'mode') <
    requests(log).findIndex(r => r.method === 'session/prompt'))
  await e.command('launch', { id: lead.id })
  await until(() => !e.jobs.size)
  const workers = e.state.tasks.filter(t => t.parent === lead.id)
  assert.equal(workers.length, 2)
  assert.ok(workers.every(t => t.phase === 'review' && modeOf(t) === 'plan'))
  assert.deepEqual(switches().map(r => r.params.value), ['plan', 'plan', 'plan'])
})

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
    await e.command('send', { id: lead.id, text: 'hold-test' }, true)
    await until(() => e.links.get(lead.id)?.currentPrompt)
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

test('a manual team owner cannot change permissions while a directly messaged member is working', async ctx => {
  const { e, lead } = await fixture(ctx, {
    manual: true, text: 'planning fixture', workflow: { codexMode: 'workspace-write' },
  }, ({ dir }) => configure(dir, 'modern', '--codex-modes'))
  await e.command('launch', { id: lead.id })
  await until(() => lead.phase === 'review' && !e.jobs.size)
  const worker = e.state.tasks.find(t => t.parent === lead.id)
  await e.command('send', { id: worker.id, text: 'hold-test' }, true)
  await until(() => e.links.get(worker.id)?.currentPrompt)
  assert.equal(lead.phase, 'review')
  const change = () => e.command('chatMode', { id: lead.id, mode: 'read-only' }, true)
  await assert.rejects(change(), /成员正在执行任务/)
  assert.equal(modeOf(lead), 'workspace-write')
  finishHeld(e, worker)
  await until(() => !e.jobs.size)
  await change()
  assert.equal(modeOf(lead), 'read-only')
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
