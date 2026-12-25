import { offline } from './offline.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { editSchedule, tickSchedules } from '../build/schedules.js'

const friday = new Date(2026,11,18,8).getTime()
const settings = {
  action:'save', project:'p', agent:'chosen', day:-2, time:'09:00',
  title:'Weekly update', text:'Summarize changes',
}
function setup() {
  const state = { projects:[{id:'p'}], agents:[{id:'default'},{id:'chosen'}], tasks:[] }
  const id = editSchedule(state,settings,friday)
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
  const { Engine } = await import('../build/engine.js')
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'abf-schedule-'))
  const start = () => new Engine(dir, offline(dir), process.execPath, () => {})
  let engine = start()
  t.after(() => {
    engine.shutdown()
    engine.db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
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
  const { runSchedule } = await import('../build/schedules.js')
  const { state, id, item, engine } = setup()
  editSchedule(state, { ...settings, id, continueLast: true, readOnly: true }, friday)
  editSchedule(state, { id, action: 'toggle' }, friday)
  const run = at => runSchedule(engine, id, at)
  assert.equal(await run(friday), '1')
  const task = state.tasks[0]
  assert.equal(task.workflow.codexMode, 'read-only')
  assert.equal(task.workflow.autoCI, false)
  assert.equal(task.workflow.testCommand, '')
  assert.equal(task.workflow.setupCommand, '')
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
  const { runSchedule } = await import('../build/schedules.js')
  for (const reason of ['disconnected', 'broader mode', 'test enabled', 'archived', 'setup command']) {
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
    if (reason === 'test enabled') first.workflow.testCommand = 'npm test'
    if (reason === 'setup command') first.workflow.setupCommand = 'npm ci'
    assert.equal(await runSchedule(engine, id, friday + 1), '2', reason)
    assert.equal(state.tasks[1].workflow.codexMode, 'read-only')
  }
})

test('scheduled reports prefer declared planning mode and never reuse a broadened ACP link', async t => {
  const { Engine } = await import('../build/engine.js')
  const { mkdtempSync, rmSync, readFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { setTimeout: delay } = await import('node:timers/promises')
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
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  })
  const project = await e.command('add', { path: dir })
  const agent = e.state.agents.at(-1).id
  await e.command('workflow', { project, workflow: { executor: agent, model: 'missing-model', testCommand: 'bad' } })
  const id = await e.command('schedule', { ...settings, project, agent, readOnly: true, continueLast: true })
  const run = async () => {
    await e.command('schedule', { id, action: 'run' })
    await settle()
    const task = e.state.tasks[0]
    assert.equal(task.phase, 'review', task.error)
    assert.equal(task.scheduleMode, 'plan')
    assert.equal(task.testRun, undefined)
    return task
  }
  const first = await run()
  assert.equal(first.model, '6.3 Astra')
  assert.ok(first.messages.some(m => m.role === 'system' && m.text.includes('missing-model')))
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
