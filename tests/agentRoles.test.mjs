import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { finishHeld, fixture, until } from './agentFixture.mjs'
import { offline } from './offline.mjs'

function team(ctx, files = {}, workflow = {}, flags = []) {
  return fixture(ctx, { workflow }, ({ dir }) => {
    const old = process.env.CODEX_HOME
    const home = process.env.CODEX_HOME = join(dir, 'codex')
    ctx.after(() => {
      if (old == null) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = old
    })
    mkdirSync(join(home, 'agents', 'nested'), { recursive: true })
    if (flags.length) offline(dir, ['--record', join(dir, 'requests'), 'modern', ...flags])
    if (typeof files === 'function') files = files(realpathSync(join(dir, 'repo')))
    for (const [name, value] of Object.entries(files)) writeFileSync(join(home, name), value)
  })
}

const spawn = (call, task_name, args) => call('spawn_agent', { task_name, message: 'review', fork_turns: 'none', ...args })
const effort = task => task.controls?.find(c => c.kind === 'reasoning')?.value
const records = log => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))

async function expectReport(call, worker, heldEngine) {
  // Full forks inherit the fixture's hold-test marker from the lead.
  if (heldEngine) {
    await until(() => heldEngine.links.get(worker.id)?.currentPrompt)
    finishHeld(heldEngine, worker)
  }
  await until(() => ['review', 'failed'].includes(worker.phase))
  assert.equal(worker.phase, 'review', worker.error)
  const result = await call('wait_agent')
  assert.equal(result.timed_out, false)
  assert.equal(result.messages?.length, 1)
  assert.match(result.messages[0], /FINAL_ANSWER.*local result/s)
  assert.ok(result.messages[0].includes('Sender: ' + worker.agentPath + '\n'))
}

test('spawn overrides only this worker, preserving project and parent model settings', async ctx => {
  const { call, lead, find, log } = await team(ctx, {
    'config.toml': '[agents]\ndefault_subagent_model="Fast"\ndefault_subagent_reasoning_effort="high"',
  }, { model: '6.3 Astra' })
  await spawn(call, 'first', { agent_type: 'explorer', worker_provider: 'codex', model: 'Fast', reasoning_effort: 'low' })
  await call('wait_agent')
  const first = find('first')
  assert.deepEqual([first.model, effort(first), first.agentRole.name], ['Fast', 'low', 'explorer'])
  assert.equal(first.workflow.model, '6.3 Astra')
  assert.deepEqual(records(log).filter(r => r.method === 'session/set_config_option')
    .map(r => [r.params.configId, r.params.value]), [['model', 'Fast'], ['effort', 'low']])
  await spawn(call, 'second', { agent_type: 'codex' })
  await call('wait_agent')
  assert.deepEqual([find('second').model, effort(find('second'))], ['6.3 Astra', 'high'])
  assert.deepEqual([lead.model, effort(lead)], ['6.3 Astra', 'medium'])
})

test('declared and discovered roles use role settings and keep developer instructions private to the selected worker', async ctx => {
  const { e, call, find, log } = await team(ctx, {
    'config.toml': '[agents.check]\ndescription="Review changes"\nconfig_file="agents/review.toml"',
    'agents/review.toml': 'model="Fast"\nmodel_reasoning_effort="xhigh"\ndeveloper_instructions="Verify evidence R17"',
    'agents/nested/skill.toml': 'name="proof"\ndescription="Check logic"\ndeveloper_instructions="Check assumptions A20"',
  })
  await spawn(call, 'reviewer', { agent_type: 'check', model: '6.3 Astra', reasoning_effort: 'low', fork_turns: 'all' })
  await expectReport(call, find('reviewer'), e)
  await spawn(call, 'proofreader', { agent_type: 'proof' })
  await expectReport(call, find('proofreader'))
  assert.deepEqual([find('reviewer').model, effort(find('reviewer'))], ['Fast', 'xhigh'])
  const [lead, check, proof] = records(log).filter(r => r.method === 'session/new').map(r => r.params.systemPrompt.content[0].text)
  assert.match(lead, /Review changes/)
  assert.match(lead, /Check logic/)
  assert.doesNotMatch(lead, /R17|A20/)
  assert.match(check, /Verify evidence R17/)
  assert.doesNotMatch(check, /A20/)
  assert.match(proof, /Check assumptions A20/)
  assert.doesNotMatch(proof, /R17/)
})

test('fresh workers apply configured default role, full forks omit implicit role, Claude skips Codex defaults', async ctx => {
  const { e, call, find } = await team(ctx, {
    'config.toml': '[agents]\ndefault_subagent_model="Fast"\ndefault_subagent_reasoning_effort="high"',
    'agents/default.toml': 'name="default"\ndescription="Default role"\ndeveloper_instructions="Test default"\nmodel_reasoning_effort="low"',
  })
  await spawn(call, 'fresh', {})
  await expectReport(call, find('fresh'))
  assert.deepEqual([find('fresh').model, effort(find('fresh'))], ['Fast', 'low'])
  await spawn(call, 'forked', { fork_turns: 'all' })
  await expectReport(call, find('forked'), e)
  assert.deepEqual([find('forked').model, effort(find('forked'))], ['Fast', 'high'])
  await spawn(call, 'other', { agent_type: 'worker', worker_provider: 'claude' })
  await expectReport(call, find('other'))
  assert.deepEqual([find('other').agent, find('other').model, effort(find('other'))], ['claude', '6.3 Astra', 'medium'])
})

test('invalid roles, disallowed providers and unsupported policies never start a worker', async ctx => {
  const { call, e } = await team(ctx, {
    'agents/locked.toml': 'name="locked"\ndescription="Restricted"\ndeveloper_instructions="Review"\n[features]\nshell_tool=false',
  }, { codexMode: 'read-only' })
  await assert.rejects(spawn(call, 'bad', { agent_type: 'missing' }), /Unknown agent_type/)
  await assert.rejects(spawn(call, 'bad', { agent_type: 'locked' }), /Unsupported agent role setting/)
  await assert.rejects(spawn(call, 'bad', { agent_type: 'worker', worker_provider: 'claude' }), /Unavailable worker provider/)
  await assert.rejects(spawn(call, 'bad', { agent_type: 'claude', worker_provider: 'codex' }), /Conflicting/)
  await assert.rejects(spawn(call, 'bad', { model: 'missing' }), /Unavailable worker model/)
  await assert.rejects(spawn(call, 'bad', { reasoning_effort: 'missing' }), /Unsupported reasoning_effort/)
  assert.equal(e.state.tasks.length, 1)
})

test('the child checks effort after switching model and never prompts with an unsupported combination', async ctx => {
  const { call, find, log } = await team(ctx)
  await spawn(call, 'unsupported', { model: 'Fast', reasoning_effort: 'persistent' })
  await call('wait_agent')
  assert.equal(find('unsupported').phase, 'failed')
  assert.match(find('unsupported').error, /persistent/)
  assert.equal(records(log).filter(r => r.method === 'session/prompt').length, 1)
})

test('trusted project role descriptions preserve restrictions in the underlying user role', async ctx => {
  const { call, find } = await team(ctx, project => {
    mkdirSync(join(project, '.codex'))
    writeFileSync(join(project, '.codex', 'config.toml'),
      '[agents]\ndefault_subagent_model="Fast"\n[agents.locked]\ndescription="Project reviewer"')
    return {
      'config.toml': '[projects.' + JSON.stringify(project) + ']\ntrust_level="trusted"',
      'agents/locked.toml': 'name="locked"\ndescription="Restricted"\ndeveloper_instructions="Review"\n[features]\nshell_tool=false',
    }
  })
  await assert.rejects(spawn(call, 'blocked', { agent_type: 'locked' }), /Unsupported agent role setting/)
  await spawn(call, 'local', {})
  await call('wait_agent')
  assert.equal(find('local').model, 'Fast')
})

test('a child with a broader adapter mode must confirm the read-only alias before prompting', async ctx => {
  const { call, find, log } = await team(ctx, {}, { codexMode: 'read-only' }, ['--modes'])
  await spawn(call, 'reader', { agent_type: 'explorer' })
  await call('wait_agent')
  assert.equal(find('reader').controls.find(c => c.kind === 'mode').value, 'plan')
  const calls = records(log)
  const mode = calls.findIndex(r => r.method === 'session/set_config_option' && r.params.configId === 'mode')
  assert.ok(mode > 0 && mode < calls.findLastIndex(r => r.method === 'session/prompt'))
})
