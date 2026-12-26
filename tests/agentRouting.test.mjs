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
        assert.ok(!worker.teamInbox?.length)
      }
    }
  })
}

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
