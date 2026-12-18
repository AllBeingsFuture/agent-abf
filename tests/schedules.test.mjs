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
  assert.deepEqual(item.history[0],{at:monday,task:'1'})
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
  const start = () => new Engine(dir, process.cwd(), process.execPath, () => {})
  let engine = start()
  t.after(() => {
    engine.shutdown()
    engine.db.close()
    rmSync(dir, { recursive:true, force:true })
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
