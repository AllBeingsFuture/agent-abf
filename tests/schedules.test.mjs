import { offline, removeOffline } from './offline.mjs'
import { until } from './agentFixture.mjs'
import { Engine } from '../build/engine.js'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import assert from 'node:assert/strict'
import { editSchedule, finishScheduledTask, runSchedule, tickSchedules } from '../build/schedules.js'

const friday = new Date(2026,11,18,8).getTime()
const settings = {
  action:'save', project:'p', agent:'chosen', day:-2, time:'09:00',
  title:'Weekly update', text:'Summarize changes',
}
function setup(overrides = {}) {
  const state = { projects:[{id:'p'}], agents:[{id:'default'},{id:'chosen'}], tasks:[] }
  const id = editSchedule(state,{...settings,...overrides},friday)
  const engine = {
    state, quitting:false, save() {},
    async command(op,d) {
      assert.equal(op,'create')
      const task = { id: String(state.tasks.length + 1), ...d, phase:'running' }
      state.tasks.push(task)
      return task.id
    },
  }
  return {id,state,engine,item:state.schedules[0]}
}

test('loop intervals and optional run limits must be integers within bounds', () => {
  const { state, id, item } = setup({ loop: { intervalMinutes: 1440, maxRuns: 9999 } })
  for (const loop of [
    {}, ...[-1, 0.5, 1441, '0'].map(intervalMinutes => ({ intervalMinutes })),
    ...[0, 1.5, 10000, '1'].map(maxRuns => ({ intervalMinutes: 0, maxRuns })),
    ...[0, 1.5, 100, '3'].map(stallLimit => ({ intervalMinutes: 0, stallLimit })),
    ...['', '  ', 'a\nb', 'a\0b', 'a'.repeat(2001), 1].map(checkCommand => ({ intervalMinutes: 0, checkCommand })),
    { intervalMinutes: 0, stopWhen: 'Stop', checkCommand: 'exit 0' },
  ]) {
    assert.throws(() => editSchedule(state, { ...settings, id, loop }, friday), JSON.stringify(loop))
  }
  assert.equal(item.loop.intervalMinutes, 1440)
  assert.equal(item.loop.maxRuns, 9999)
  editSchedule(state, { ...settings, id, loop: { intervalMinutes: 0, maxRuns: 1 } }, friday)
  assert.equal(item.loop.maxRuns, 1)
  editSchedule(state, { ...settings, id }, friday)
  assert.equal(item.next, new Date(2026, 11, 18, 9).getTime())
})

test('stall detection handles repeated, empty and explicitly stalled replies, manual pauses and restart', async () => {
  const loop = { intervalMinutes: 0, stallLimit: 2, stopWhen: 'All checks pass' }
  const { state, engine, item, id } = setup({ loop })
  async function finish(body, expected, signal = '[[ABF_LOOP_CONTINUE]]') {
    await tickSchedules(engine, item.next)
    const task = state.tasks.at(-1)
    task.phase = 'review'
    const reply = { role: 'agent', text: body + '\n' + signal }
    finishScheduledTask(state, task, reply)
    assert.equal(reply.text, expected)
    // Polling and late finish events must not count the same result twice.
    finishScheduledTask(state, task, reply)
  }
  await finish('Almost there', 'Almost there')
  await finish('Almost   THERE', 'Almost   THERE')
  assert.equal(item.stalled, 1)
  await finish('One fixed', 'One fixed')
  assert.equal(item.stalled, 0)
  await finish('No new data\n[[ABF_LOOP_STALLED]]', 'No new data')
  editSchedule(state, { id, action: 'toggle', enabled: false })
  editSchedule(state, { id, action: 'toggle', enabled: true })
  assert.equal(item.stalled, 1)
  await finish('', '')
  assert.equal(item.enabled, false)
  assert.match(item.pauseReason, /2 轮无进展/)
  editSchedule(state, { id, action: 'toggle', enabled: true })
  assert.equal(item.stalled ?? 0, 0)
  await finish('Done', 'Done', '[[ABF_LOOP_STOP]]')
  assert.match(item.pauseReason, /满足停止条件/)
  assert.equal(item.loopRuns, 1)
})

test('a zero-delay loop waits for all pending work and stops only after its last run finishes', async () => {
  const { state, engine, item } = setup({ loop: { intervalMinutes: 0, maxRuns: 2 } })
  assert.equal(item.next, friday)
  await Promise.all([tickSchedules(engine, friday), tickSchedules(engine, friday)])
  const first = state.tasks[0]
  await tickSchedules(engine, friday + 1)
  first.phase = 'review'
  for (const key of ['jobs', 'busy', 'outbox', 'teamInbox']) {
    const owner = key === 'jobs' || key === 'busy' ? engine : first
    owner[key] = owner === engine ? new Set([first.id]) : [{ id: 'pending' }]
    await tickSchedules(engine, friday + 2)
    delete owner[key]
    assert.equal(state.tasks.length, 1, key)
    assert.equal(item.history.length, 1, key)
    assert.equal(item.loopRuns, 1, key)
  }
  await tickSchedules(engine, friday + 3)
  assert.equal(state.tasks.length, 2)
  assert.equal(item.loopRuns, 2)
  assert.equal(item.enabled, true)
  state.tasks[1].phase = 'done'
  await tickSchedules(engine, friday + 4)
  assert.equal(item.enabled, false)
  assert.equal(item.next, 0)
  assert.equal(item.history.length, 2)
})

test('switching to an unlimited loop runs immediately and measures delays from completion without catch-up', async () => {
  const { state, engine, id, item } = setup()
  const start = friday + 1000
  const interval = 5 * 60_000
  editSchedule(state, { ...settings, id, loop: { intervalMinutes: 5 } }, start)
  assert.equal(item.next, start)
  await tickSchedules(engine, start)
  const finished = start + 3 * interval
  state.tasks[0].phase = 'done'
  await tickSchedules(engine, finished)
  await tickSchedules(engine, finished + interval - 1)
  assert.equal(state.tasks.length, 1)
  await tickSchedules(engine, finished + interval)
  assert.equal(state.tasks.length, 2)
  state.tasks[1].phase = 'review'
  await tickSchedules(engine, finished + 2 * interval)
  await tickSchedules(engine, finished + 10 * interval)
  assert.equal(state.tasks.length, 3)
  assert.equal(item.history.length, 3)
  assert.equal(item.loopRuns, 3)
  assert.equal(item.enabled, true)
})

test('a failed, stopped, archived or deleted task disables its loop', async () => {
  for (const reason of ['failed', 'paused', 'archived', 'deleted']) {
    const { state, engine, item } = setup({ loop: { intervalMinutes: 0 } })
    await tickSchedules(engine, friday)
    if (reason === 'deleted') state.tasks.pop()
    else if (reason === 'archived') Object.assign(state.tasks[0], { phase: 'done', archived: true })
    else state.tasks[0].phase = reason
    await tickSchedules(engine, friday + 1)
    assert.equal(item.enabled, false, reason)
    assert.equal(item.next, 0, reason)
    assert.equal(item.loopRuns, 1, reason)
    assert.equal(state.tasks.length, reason === 'deleted' ? 0 : 1, reason)
  }
})

test('standalone manual runs during a pause neither resume the loop nor reset its limit', async () => {
  const { state, engine, id, item } = setup({ loop: { intervalMinutes: 0, maxRuns: 2 } })
  await tickSchedules(engine, friday)
  const pause = () => editSchedule(state, { id, action: 'toggle', enabled: false }, friday + 1)
  pause()
  pause()
  assert.equal(state.tasks[0].phase, 'running')
  assert.equal(item.enabled, false)
  state.tasks[0].phase = 'done'
  finishScheduledTask(state, state.tasks[0])
  await tickSchedules(engine, friday + 2)
  assert.equal(await runSchedule(engine, id, friday + 3), '2')
  assert.equal(item.history[0].manual, true)
  assert.equal(item.enabled, false)
  state.tasks[1].phase = 'review'
  await tickSchedules(engine, friday + 4)
  assert.equal(state.tasks.length, 2)
  editSchedule(state, { id, action: 'toggle' }, friday + 5)
  assert.equal(item.loopRuns, 1)
  await tickSchedules(engine, item.next)
  state.tasks[2].phase = 'review'
  await tickSchedules(engine, friday + 6)
  assert.equal(item.loopRuns, 2)
  assert.equal(item.enabled, false)
  assert.equal(state.tasks.length, 3)
})

test('stopping a manual run after enabling the loop cannot start an automatic run', async () => {
  const { state, engine, id, item } = setup({ loop: { intervalMinutes: 0 } })
  editSchedule(state, { id, action: 'toggle' }, friday)
  await runSchedule(engine, id, friday)
  editSchedule(state, { id, action: 'toggle' }, friday)
  state.tasks[0].phase = 'paused'
  finishScheduledTask(state, state.tasks[0])
  await tickSchedules(engine, friday + 1)
  assert.equal(item.enabled, false)
  assert.equal(state.tasks.length, 1)
})

test('loop progress outlives the 20-entry history and an unbound dispatch is not replayed', async () => {
  const { state, engine, item } = setup({ loop: { intervalMinutes: 0, maxRuns: 22 } })
  for (let round = 1; round <= 22; round++) {
    await tickSchedules(engine, friday + round)
    assert.equal(item.loopRuns, round)
    state.tasks.at(-1).phase = 'review'
  }
  await tickSchedules(engine, friday + 23)
  assert.equal(item.enabled, false)
  assert.equal(item.history.length, 20)
  editSchedule(state, { id: item.id, action: 'toggle' }, friday + 24)
  let reserved
  engine.save = () => { reserved ??= structuredClone(state) }
  await tickSchedules(engine, friday + 24)
  assert.equal(item.loopRuns, 1)
  assert.equal(reserved.schedules[0].history[0].task, undefined)
  await tickSchedules({ ...engine, state: reserved, command: assert.fail }, friday + 25)
  assert.equal(reserved.schedules[0].enabled, false)
})

test('multiple weekdays follow the fixed local calendar and validate selections', async () => {
  const { state, engine, id, item } = setup()
  const recurring = { ...settings, id, day: -3, time: '00:30', fixedZone: true, zone: 'Asia/Shanghai' }
  for (const weekdays of [[], [7], [1, 1], [-1], [1.1], ['1'], '123', undefined])
    assert.throws(() => editSchedule(state, { ...recurring, weekdays }), /星期/)
  const days = [1, 3, 5]
  editSchedule(state, { ...recurring, weekdays: days }, Date.parse('2026-12-17T16:20:00Z'))
  days.push(6)
  assert.deepEqual(item.weekdays, [1, 3, 5])
  for (const due of ['2026-12-17T16:30Z', '2026-12-20T16:30Z', '2026-12-22T16:30Z']) {
    assert.equal(item.next, Date.parse(due))
    await tickSchedules(engine, item.next)
    state.tasks.at(-1).phase = 'review'
  }
  assert.equal(state.tasks.length, 3)
  editSchedule(state, { ...recurring, day: -1 })
  assert.equal(item.weekdays, undefined)
})

test('weekday dispatch uses the selected executor, skips weekends and blocks overlapping tasks', async () => {
  const {engine,state,item} = setup()
  const due = item.next
  await Promise.all([tickSchedules(engine,due),tickSchedules(engine,due+1000)])
  assert.equal(state.tasks.length,1)
  assert.equal(state.tasks[0].workflow.executor,'chosen')
  assert.equal(state.tasks[0].workflow.codexMode,'workspace-write')
  assert.equal(item.next,new Date(2026,11,21,9).getTime())
  await tickSchedules(engine,item.next)
  assert.match(item.history[0].note,/跳过/)
  assert.equal(state.tasks.length,1)
  state.tasks[0].phase = 'review'
  await tickSchedules(engine,item.next)
  assert.equal(state.tasks.length,2)
  assert.equal(item.history[0].task,'2')
})

test('a missed Friday does not suppress the current Monday run or cause a duplicate', async () => {
  const {engine,state,item} = setup()
  const missed = item.next
  const monday = new Date(2026,11,21,9).getTime()
  await Promise.all([tickSchedules(engine,monday+5000),tickSchedules(engine,monday+59000)])
  assert.equal(state.tasks.length,1)
  assert.deepEqual(item.history[0],{at:monday,manual:false,task:'1'})
  assert.equal(item.history[1].at,missed)
  assert.match(item.history[1].note,/错过/)
  assert.equal(item.next,new Date(2026,11,22,9).getTime())
})

test('missed and paused runs never catch up, editing preserves pause and history', async () => {
  const {engine,state,item,id} = setup()
  await tickSchedules(engine,item.next+60_000)
  assert.equal(state.tasks.length,0)
  assert.match(item.history[0].note,/错过/)
  editSchedule(state,{id,action:'toggle'})
  editSchedule(state,{...settings,id,day:5,time:'10:30'})
  assert.equal(item.enabled,false)
  assert.equal(item.history.length,1)
  editSchedule(state,{id,action:'toggle'},new Date(2026,11,21).getTime())
  assert.equal(item.next,new Date(2026,11,25,10,30).getTime())
  await tickSchedules(engine,item.next)
  assert.equal(state.tasks.length,1)
  editSchedule(state,{id,action:'delete'})
  assert.equal(state.schedules.length,0)
  assert.equal(state.tasks.length,1)
})

test('invalid settings rejected, unavailable Agent pauses a schedule, and no dispatch during shutdown', async () => {
  const {engine,state,item} = setup()
  for (const bad of [{day:7},{time:'24:00'},{agent:'missing'},{project:'sample'},{text:' '}]) {
    assert.throws(() => editSchedule(state,{...settings,...bad}))
  }
  assert.equal(state.schedules.length,1)
  await tickSchedules({...engine,quitting:true},item.next)
  assert.equal(item.history.length,0)
  state.agents = []
  await tickSchedules(engine,item.next)
  assert.equal(item.enabled,false)
  assert.equal(state.tasks.length,0)
  assert.match(item.history[0].note,/Agent/)
})

test('scheduled work survives engine restart and overrides project executor without stale model', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-schedule-'))
  const start = () => new Engine(dir, offline(dir), process.execPath, () => {})
  let engine = start()
  t.after(() => {
    engine.shutdown()
    engine.db.close()
    return removeOffline(dir)
  })
  engine.state.projects.push({ id:'p', path:dir, name:'local', base:'', workflow:{executor:'codex',model:'old'} })
  const id = await engine.command('schedule',{...settings,agent:'claude'})
  engine.shutdown()
  engine.db.close()
  engine = start()
  engine.pump = () => {}
  const saved = engine.state.schedules[0]
  assert.equal(saved.id,id)
  await tickSchedules(engine,saved.next)
  assert.equal(engine.state.tasks.length,1)
  assert.equal(engine.state.tasks[0].agent,'claude')
  assert.ok(!engine.state.tasks[0].workflow.model)
  assert.equal(saved.history[0].task,engine.state.tasks[0].id)
})

test('a conditional loop uses only the final reply of its own turn and persists its due time', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-loop-'))
  const calls = []
  const alerts = []
  const replies = [
    [{ role: 'agent', text: 'One left.\n[[ABF_LOOP_CONTINUE]]' }],
    [{ role: 'agent', text: 'Verified.\n[[ABF_LOOP_STOP]]\n' }],
    [{ role: 'agent', text: '[[ABF_LOOP_CONTINUE]]' }, { role: 'tool', text: 'Failed' }],
    [{ role: 'agent', text: 'Unable to verify.' }],
  ]
  function start() {
    const e = new Engine(dir, offline(dir), process.execPath, () => {}, undefined, task => alerts.push(task.id))
    e.connect = async task => {
      task.session = 'test'
      task.supportsResume = true
      return { send: async text => {
        calls.push(text)
        task.messages.push(...replies.shift())
      } }
    }
    return e
  }
  let e = start()
  const close = () => { e.shutdown(); e.db.close() }
  t.after(() => { close(); return removeOffline(dir) })
  const project = await e.command('add', { path: dir })
  const id = await e.command('schedule', { ...settings, agent: 'claude', project,
    loop: { intervalMinutes: 3, stopWhen: 'All checks pass' } })
  const run = async () => {
    await tickSchedules(e, e.state.schedules[0].next)
    for (let i = 0; e.jobs.size && i < 200; i++) await delay(10)
    assert.equal(e.jobs.size, 0)
    assert.equal(e.state.tasks[0].phase, 'review', e.state.tasks[0].error)
  }
  await run()
  const first = e.state.schedules[0]
  assert.equal(first.enabled, true)
  assert.deepEqual(alerts, [])
  assert.equal(first.next, first.loopFinishedAt + 180_000)
  assert.deepEqual(e.state.tasks[0].messages.map(m => m.text), [settings.text, 'One left.'])
  close()
  e = start()
  const item = e.state.schedules[0]
  assert.equal(item.next, first.next)
  // A stop click may arrive just after the task has finished. Do not start
  // the next round or discard the remaining delay on a subsequent resume.
  await e.command('schedule', { id, action: 'stop' }, true)
  assert.equal(item.enabled, false)
  await tickSchedules(e, first.next)
  assert.equal(calls.length, 1)
  await e.command('schedule', { id, action: 'toggle', enabled: true }, true)
  assert.equal(item.next, first.next)
  await tickSchedules(e, item.next - 1)
  assert.equal(calls.length, 1)
  await run()
  assert.equal(item.enabled, false)
  assert.equal(item.loopRuns, 2)
  assert.equal(item.history[0].continued, true)
  assert.match(item.pauseReason, /满足停止条件/)
  assert.deepEqual(alerts, [item.lastTask])
  assert.equal(e.state.tasks[0].messages.at(-1).text, 'Verified.')
  for (let i = 0; i < 2; i++) {
    await e.command('schedule', { id, action: 'toggle' })
    await run()
    assert.equal(item.enabled, false)
    assert.match(item.pauseReason, /未确认/)
  }
  assert.equal(calls.length, 4)
  assert.equal(alerts.length, 3)
  for (const prompt of calls) assert.match(prompt, /All checks pass/)

  e.pump = () => {}
  await e.command('schedule', { id, action: 'toggle' })
  await tickSchedules(e, item.next)
  assert.equal(e.state.tasks[0].phase, 'queued')
  close()
  e = start()
  assert.equal(e.state.schedules[0].enabled, false)
  await tickSchedules(e, Date.now() + 3600_000)
  assert.equal(calls.length, 4)
})

async function checkedLoop(t, script) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-accept-'))
  const engine = new Engine(dir, offline(dir), process.execPath, () => {})
  t.after(async () => {
    engine.shutdown()
    await until(() => !engine.jobs.size)
    engine.db.close()
    await removeOffline(dir)
  })
  const prompts = []
  engine.connect = async task => {
    task.session = 'test'
    task.supportsResume = true
    return { send: async text => {
      prompts.push(text)
      task.messages.push({ role: 'agent', text: 'All done!\n[[ABF_LOOP_STOP]]' })
    } }
  }
  const project = await engine.command('add', { path: dir })
  writeFileSync(join(dir, 'accept.cjs'), script)
  const loop = { intervalMinutes: 1, maxRuns: 3, checkCommand: '"' + process.execPath + '" accept.cjs' }
  const data = { ...settings, project, agent: 'codex', loop }
  const save = (options = {}) => engine.command('schedule', { ...data, ...options }, true)
  await assert.rejects(engine.command('schedule', data), /桌面端/)
  await assert.rejects(save({ readOnly: true }), /报告模式/)
  const id = await save()
  const item = engine.state.schedules[0]
  const change = action => engine.command('schedule', { action, id }, true)
  return { engine, item, prompts, save, change }
}

test('only the local exit code determines acceptance, with no command or output leaked into a prompt', async t => {
  const { engine, item, prompts, change } = await checkedLoop(t,
    "const fs = require('node:fs'); console.log('private result'); if (!fs.existsSync('ran')) { fs.writeFileSync('ran', ''); process.exitCode = 5 }")
  const run = async () => {
    await tickSchedules(engine, item.next)
    await until(() => !engine.jobs.size)
  }
  await run()
  assert.equal(item.history[0].exitCode, 5)
  assert.equal(item.enabled, true)
  assert.equal(item.next, item.loopFinishedAt + 60000)
  await run()
  assert.equal(item.history[0].exitCode, 0)
  assert.equal(item.enabled, false)
  assert.match(item.pauseReason, /验收通过/)
  assert.match(prompts[1], /exit code 5/)
  assert.doesNotMatch(prompts.join(' '), /accept\.cjs|private result/)
  await change('run')
  await until(() => !engine.jobs.size)
  assert.equal(item.history[0].exitCode, undefined)
  assert.equal(item.loopRuns, 2)
})

test('a changed workspace or a newly read-only session prevents acceptance commands from running', async t => {
  const { engine, item, change } = await checkedLoop(t, 'process.exitCode = 0')
  const connect = engine.connect
  for (const mode of ['plan', 'read', 'read-only', 'different-directory']) {
    engine.connect = async task => {
      const link = await connect(task)
      if (mode === 'different-directory') task.cwd = tmpdir()
      else task.controls = [{ kind: 'mode', value: mode }]
      return link
    }
    if (!item.enabled) await change('toggle')
    await tickSchedules(engine, item.next)
    await until(() => !engine.jobs.size)
    assert.equal(item.enabled, false, mode)
    assert.equal(item.history[0].exitCode, undefined)
    assert.match(item.pauseReason, /目录或权限/)
  }
})

test('stopping a check cancels its process, and a command that cannot execute pauses the loop', async t => {
  const { engine, item, save, change } = await checkedLoop(t, 'setTimeout(() => {}, 20000)')
  await tickSchedules(engine, item.next)
  await until(() => item.history[0].checking)
  await assert.rejects(save({ id: item.id }), /停止本轮/)
  await change('toggle')
  assert.equal(item.history[0].checking, true)
  await tickSchedules(engine, Date.now() + 60_000)
  assert.equal(item.history.length, 1)
  await change('stop')
  await until(() => !engine.jobs.size)
  assert.equal(item.enabled, false)
  assert.equal(item.history[0].checking, undefined)
  assert.equal(item.history[0].phase, 'paused')
  await save({ id: item.id, loop: { ...item.loop, checkCommand: 'exit 127' } })
  await change('toggle')
  await tickSchedules(engine, item.next)
  await until(() => !engine.jobs.size)
  assert.equal(item.enabled, false)
  assert.match(item.pauseReason, /127/)
})

test('fixed schedule keeps its zone across DST changes and never fires the repeated hour twice', async () => {
  const { nextRun } = await import('../build/scheduleTime.js')
  const plan = { day: -1, time: '02:30', zone: 'America/New_York' }
  assert.equal(new Date(nextRun(plan, Date.parse('2026-03-08T05:00Z'))).toISOString(), '2026-03-09T06:30:00.000Z')
  plan.time = '01:30'
  const first = nextRun(plan, Date.parse('2026-11-01T04:00Z'))
  assert.equal(new Date(first).toISOString(), '2026-11-01T05:30:00.000Z')
  assert.equal(new Date(nextRun(plan, first)).toISOString(), '2026-11-02T06:30:00.000Z')
  const { state, id, item, engine } = setup()
  const now = Date.parse('2026-12-18T00:00:00Z')
  assert.throws(() => editSchedule(state, { ...settings, fixedZone: true, zone: 'Local/Guess' }, now), /时区/)
  editSchedule(state, { ...settings, id, fixedZone: true, zone: 'Asia/Kathmandu' }, now)
  assert.equal(item.next, Date.parse('2026-12-18T03:15:00Z'))
  editSchedule(state, { action: 'toggle', id }, now)
  editSchedule(state, { action: 'toggle', id }, now)
  await tickSchedules(engine, item.next)
  assert.equal(item.zone, 'Asia/Kathmandu')
  assert.equal(state.tasks.length, 1)
  assert.equal(item.next, Date.parse('2026-12-21T03:15:00Z'))
})

test('manual report preserves pause, continues only the originally scheduled agent and records each run', async () => {
  const { state, id, item, engine } = setup()
  editSchedule(state, { ...settings, id, continueLast: true, readOnly: true }, friday)
  editSchedule(state, { id, action: 'toggle' }, friday)
  const run = at => runSchedule(engine, id, at)
  assert.equal(await run(friday), '1')
  const task = state.tasks[0]
  assert.equal(task.workflow.codexMode, 'read-only')
  assert.equal(task.scheduleId, id)
  assert.equal(item.next, 0)
  await assert.rejects(run(friday + 1), /尚未结束/)
  Object.assign(task, { phase: 'review', role: 'worker', session: 'first', cwd: '/test', supportsResume: true })
  const create = engine.command
  const sent = []
  engine.command = async (op, d) => {
    if (op === 'create') return create(op, d)
    assert.equal(op, 'send')
    sent.push(d)
    task.phase = 'running'
  }
  assert.equal(await run(friday + 2), '1')
  assert.deepEqual(sent, [{ id: task.id, text: item.text }])
  assert.equal(item.history[0].continued, true)
  assert.equal(item.history[1].phase, 'review')
  assert.equal(item.enabled, false)
  task.phase = 'done'
  task.agent = 'default'
  assert.equal(await run(friday + 3), '2')
  assert.equal(sent.length, 1)
  assert.equal(item.history.length, 3)
  assert.ok(item.history.every(run => run.manual))
})

test('a removed project cannot start or continue a schedule, and late dispatch cannot overlap edits', async () => {
  const { state, id, item, engine } = setup()
  let unblock
  const pending = new Promise(resolve => { unblock = resolve })
  engine.command = () => pending
  const start = tickSchedules(engine, item.next)
  assert.throws(() => editSchedule(state, { id, action: 'toggle' }), /分派/)
  await tickSchedules(engine, item.next)
  unblock('created')
  await start
  assert.equal(item.history.length, 1)
  state.projects[0].removed = true
  await tickSchedules(engine, item.next)
  assert.equal(item.enabled, false)
  assert.match(item.history[0].note, /项目/)
})

test('schedules fall back to new sessions after losing a non-resumable link or changing permissions', async () => {
  for (const reason of ['disconnected', 'broader mode', 'archived']) {
    const { state, engine, id } = setup()
    state.agents.push({ id: 'codex' })
    editSchedule(state, { ...settings, id, agent: 'codex', continueLast: true, readOnly: true }, friday)
    await runSchedule(engine, id, friday)
    const first = state.tasks[0]
    Object.assign(first, {
      role: 'worker', phase: 'review', session: 'one', cwd: '/test', supportsResume: reason !== 'disconnected',
      controls: [{ kind: 'mode', value: reason === 'broader mode' ? 'agent-full-access' : 'read-only' }],
      archived: reason === 'archived',
    })
    engine.hasLiveSession = () => false
    assert.equal(await runSchedule(engine, id, friday + 1), '2', reason)
    assert.equal(state.tasks[1].workflow.codexMode, 'read-only')
  }
})

test('scheduled reports prefer declared planning mode and never reuse a broadened ACP link', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-plan-'))
  const log = join(dir, 'calls')
  const e = new Engine(dir, offline(dir, ['--record', log, 'modern', '--modes']), process.execPath, () => {})
  const settle = async () => {
    for (let i = 0; e.jobs.size && i < 200; i++) await delay(25)
    assert.equal(e.jobs.size, 0)
  }
  t.after(async () => {
    e.shutdown()
    await settle()
    e.db.close()
    return removeOffline(dir)
  })
  const project = await e.command('add', { path: dir })
  const agent = e.state.agents.at(-1).id
  const id = await e.command('schedule', { ...settings, project, agent, readOnly: true, continueLast: true })
  const run = async () => {
    await e.command('schedule', { id, action: 'run' })
    await settle()
    const task = e.state.tasks[0]
    assert.equal(task.phase, 'review', task.error)
    assert.equal(task.scheduleMode, 'plan')
    return task
  }
  const first = await run()
  assert.equal(first.model, '6.3 Astra')
  const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(calls.map(c => c.method), ['session/new', 'session/set_config_option', 'session/prompt'])
  assert.match(calls[0].params.systemPrompt.content[0].text, /scheduled report is read-only/)
  assert.equal(calls[1].params.value, 'plan')
  assert.equal((await run()).id, first.id)
  first.controls.find(c => c.kind === 'mode').value = 'write'
  assert.notEqual((await run()).id, first.id)
})

test('the next scheduled time starts a separate task after an interrupted run', async () => {
  const { state, engine, item } = setup()
  item.continueLast = true
  await tickSchedules(engine, item.next)
  state.tasks[0].phase = 'paused'
  await tickSchedules(engine, item.next)
  assert.equal(state.tasks.length, 2)
  assert.equal(state.tasks[0].phase, 'paused')
  assert.equal(item.lastTask, state.tasks[1].id)
})
