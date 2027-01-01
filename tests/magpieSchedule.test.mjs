import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Engine } from '../build/engine.js'
import { editSchedule, runSchedule, tickSchedules } from '../build/schedules.js'

const now = Date.parse('2027-01-01T00:00:00Z')
const settings = {
  action: 'save', project: 'p', agent: 'codex', title: 'Report', text: 'Summarize changes',
  day: -1, time: '09:00', fixedZone: true, zone: 'UTC', readOnly: true, continueLast: true,
}
const gateway = { id: 'magpie', name: 'Magpie', baseUrl: 'http://127.0.0.1:0/v1', apiKey: 'offline' }

// Exercise the actual schedule/create/send boundary without letting any task run.
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-magpie-schedule-'))
  function open() {
    const engine = new Engine(dir, dir, process.execPath, () => {})
    engine.pump = () => {}
    return engine
  }
  let engine = open()
  function close() {
    engine.shutdown()
    engine.db.close()
  }
  t.after(() => {
    close()
    rmSync(dir, { recursive: true, force: true })
  })
  function reopen() {
    engine.save()
    close()
    engine = open()
    return engine
  }
  for (const id of ['p', 'other']) engine.state.projects.push({
    id, name: id, path: dir, base: '', workflow: { channel: 'magpie', claudeChannel: 'magpie', workerChannel: 'magpie' },
  })
  const save = data => {
    const id = editSchedule(engine.state, { ...settings, ...data }, now)
    return engine.state.schedules.find(s => s.id === id)
  }
  const run = async item => {
    const task = engine.task(await runSchedule(engine, item.id, now))
    Object.assign(task, { phase: 'review', session: task.id, cwd: dir, supportsResume: true })
    return task
  }
  return { engine, save, run, reopen }
}

test('restart preserves an explicit Magpie choice without migrating a project Magpie default', t => {
  const { save, reopen } = setup(t)
  const legacy = save({})
  delete legacy.channel
  const explicit = save({ channel: 'magpie' })
  const restored = reopen().state.schedules
  assert.equal(restored.find(item => item.id === legacy.id).channel, '')
  assert.equal(restored.find(item => item.id === explicit.id).channel, 'magpie')
})

for (const agent of ['codex', 'claude']) {
  test(agent + ' schedules use only the explicit route and resume only matching sessions', async t => {
    const { engine, save, run } = setup(t)
    engine.setMagpieChannel(gateway)
    const item = save({ agent })
    assert.equal(item.channel, '')
    const local = await run(item)
    assert.equal(local.workflow.channel, undefined)
    assert.equal(local.workflow.claudeChannel, undefined)
    assert.equal(local.workflow.workerChannel, undefined)

    save({ id: item.id, agent, channel: 'magpie', github: {}, workflow: { codexMode: 'agent-full-access' } })
    const routed = await run(item)
    assert.notEqual(routed.id, local.id)
    assert.equal(routed.workflow.channel, agent === 'codex' ? 'magpie' : undefined)
    assert.equal(routed.workflow.claudeChannel, agent === 'claude' ? 'magpie' : undefined)
    assert.equal(routed.workflow.codexMode, 'read-only')
    assert.equal(routed.auto, undefined)
    assert.equal(routed.github, undefined)
    save({ id: item.id, agent, title: 'Edited' })
    assert.equal((await run(item)).id, routed.id)
    assert.equal(item.history[0].continued, true)
    assert.equal(routed.messages.length, 2)

    save({ id: item.id, agent, channel: '' })
    const reset = await run(item)
    assert.notEqual(reset.id, routed.id)
    assert.equal(engine.taskChannel(reset), undefined)
    assert.equal((await run(item)).id, reset.id)
  })

  test(agent + ' team loops keep the selected Magpie route for the lead and workers', async t => {
    const { engine, save } = setup(t)
    engine.setMagpieChannel(gateway)
    const item = save({ agent, channel: 'magpie', auto: true, readOnly: agent === 'codex', loop: { intervalMinutes: 1 } })
    await tickSchedules(engine, item.next)
    assert.equal(item.loopRuns, 1)
    const lead = engine.task(item.lastTask)
    assert.equal(lead.scheduleId, item.id)
    assert.equal(lead.agentPath, '/root')
    assert.equal(lead.workflow.executor, agent)
    assert.equal(engine.taskChannel(lead), gateway)
    const workflow = engine.memberWorkflow(lead, agent)
    assert.equal(engine.taskChannel({ agent, workflow }), gateway)
    assert.equal(workflow.codexMode, agent === 'codex' ? 'read-only' : 'workspace-write')

    Object.assign(lead, { phase: 'review', session: lead.id, cwd: engine.state.projects[0].path, supportsResume: true })
    await tickSchedules(engine, now + 1000)
    const due = item.next
    assert.ok(due > now)
    engine.setMagpieChannel()
    await tickSchedules(engine, due)
    assert.equal(item.enabled, true)
    assert.equal(item.loopRuns, 1)
    assert.ok(item.next >= due + 60_000)
    assert.equal(lead.messages.length, 1)
    engine.setMagpieChannel(gateway)
    await tickSchedules(engine, item.next)
    assert.equal(item.loopRuns, 2)
    assert.equal(item.lastTask, lead.id)
    assert.equal(lead.messages.length, 2)
  })

  test(agent + ' schedules skip offline runs, report manual attempts and resume after reconnect', async t => {
    const { engine, save, run } = setup(t)
    const item = save({ agent, channel: 'magpie' })
    const first = item.next
    await tickSchedules(engine, first)
    assert.equal(item.enabled, true)
    assert.ok(item.next > first)
    assert.match(item.history[0].note, /Magpie.*跳过/)
    assert.equal(engine.state.tasks.length, 0)

    engine.setMagpieChannel(gateway)
    const task = await run(item)
    engine.setMagpieChannel()
    const next = item.next
    await assert.rejects(runSchedule(engine, item.id, now), /Magpie/)
    assert.equal(item.next, next)
    assert.equal(item.history[0].manual, true)
    assert.match(item.history[0].note, /Magpie/)
    assert.equal(task.messages.length, 1)

    engine.setMagpieChannel({ ...gateway, validate: async () => { throw Error('disconnected') } })
    await tickSchedules(engine, next)
    assert.equal(item.enabled, true)
    assert.equal(item.lastTask, task.id)
    assert.match(item.history[0].note, /Magpie.*跳过/)
    assert.equal(task.messages.length, 1)
    assert.equal(engine.state.tasks.length, 1)

    engine.setMagpieChannel(gateway)
    await tickSchedules(engine, item.next)
    assert.equal(item.history[0].continued, true)
    assert.equal(task.messages.length, 2)
  })
}

test('switching the project or agent clears an omitted route and rejects unsupported selections', async t => {
  const { engine, save, run } = setup(t)
  engine.setMagpieChannel(gateway)
  const item = save({ channel: 'magpie' })
  const first = await run(item)
  save({ id: item.id, agent: 'claude' })
  assert.equal(item.channel, '')
  const changed = await run(item)
  assert.notEqual(changed.id, first.id)
  assert.equal(engine.taskChannel(changed), undefined)
  save({ id: item.id, agent: 'claude', channel: 'magpie' })
  save({ id: item.id, agent: 'claude', project: 'other' })
  assert.equal(item.channel, '')
  engine.state.agents.push({ id: 'other' })
  assert.throws(() => save({ agent: 'other', channel: 'magpie' }), /Magpie/)
  assert.throws(() => save({ agent: 'claude', channel: 'custom' }), /渠道/)
  assert.equal(engine.state.schedules.length, 1)
})

test('editing retains a legacy Codex channel without making it a default or a Claude route', async t => {
  const { engine, save, run } = setup(t)
  const custom = await engine.command('codexChannels', { ...gateway, id: undefined, name: 'Pinned', action: 'save' }, true)
  const item = save({})
  item.channel = custom
  save({ id: item.id, title: 'Edited' })
  assert.equal((await run(item)).workflow.channel, custom)
  assert.throws(() => save({ id: item.id, agent: 'claude', channel: custom }), /渠道/)
  assert.equal(save({}).channel, '')
  save({ id: item.id, channel: '' })
  assert.equal((await run(item)).workflow.channel, undefined)
})

test('a gateway replacement or a newly active session during validation skips that occurrence', async t => {
  const { engine, save, run } = setup(t)
  const item = save({ agent: 'claude', channel: 'magpie' })
  engine.setMagpieChannel({ ...gateway, validate: async () => engine.setMagpieChannel(gateway) })
  await tickSchedules(engine, item.next)
  assert.equal(item.enabled, true)
  assert.match(item.history[0].note, /Magpie.*跳过/)
  assert.equal(engine.state.tasks.length, 0)

  const task = await run(item)
  engine.setMagpieChannel({ ...gateway, validate: async () => { task.phase = 'running' } })
  await tickSchedules(engine, item.next)
  assert.equal(item.enabled, true)
  assert.match(item.history[0].note, /尚未结束/)
  assert.equal(task.messages.length, 1)
  assert.equal(engine.state.tasks.length, 1)
})
