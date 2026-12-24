import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { Engine } from '../build/engine.js'

function fixture(ctx) {
  const dir = mkdtempSync(resolve('.notifications-'))
  const alerts = []
  function open() {
    const engine = new Engine(dir, dir, process.execPath, () => {}, undefined,
      (task, sound) => alerts.push([task.title, sound]))
    engine.connect = async () => ({ send: async () => {} })
    return engine
  }
  let engine = open()
  function close() { engine.shutdown(); engine.db.close() }
  ctx.after(() => { close(); rmSync(dir, { recursive: true, force: true }) })
  return {
    engine, alerts,
    restart() { close(); return engine = open() },
    set: (key, value) => engine.command('notifications', { key, value }, true),
    task: title => engine.create('chat', 'codex', title, 'hello'),
  }
}

test('completion sound defaults on and both preferences persist without replaying old alerts', async ctx => {
  const { engine, alerts, restart, set, task } = fixture(ctx)
  await engine.run(task('first'))
  await set('sound', false)
  await engine.run(task('silent'))
  await set('enabled', false)
  const reopened = restart()
  await reopened.run(task('disabled'))
  await set('enabled', true)
  await reopened.run(task('still silent'))
  assert.deepEqual(alerts, [['first', true], ['silent', false], ['still silent', false]])
  await assert.rejects(set('sound', 'false'))
})

test('only the final team summary alerts, failed turns stay quiet', async ctx => {
  const { engine, alerts, task } = fixture(ctx)
  const leader = task('summary')
  Object.assign(leader, { role: 'lead', phase: 'review', summary: true })
  const child = task('worker')
  child.parent = leader.id
  await engine.run(child)
  await engine.run(leader)
  engine.connect = async () => { throw Error('offline') }
  const failed = task('failed')
  await engine.run(failed)
  assert.equal(failed.phase, 'failed')
  assert.deepEqual(alerts, [['summary', true]])
})

test('a late reply after archive and immediate restore stays stopped and silent', async ctx => {
  const { engine, alerts, task } = fixture(ctx)
  const t = task('late')
  const started = Promise.withResolvers()
  const reply = Promise.withResolvers()
  engine.connect = async () => ({ send() { started.resolve(); return reply.promise } })
  const run = engine.run(t)
  await started.promise
  const change = action => engine.command('session', { action, id: t.id, confirm: t.id })
  await change('archive')
  await assert.rejects(change('delete'), /等待当前任务/)
  await change('restore')
  reply.resolve()
  await run
  assert.equal(t.phase, 'paused')
  assert.equal(engine.jobs.size, 0)
  assert.deepEqual(alerts, [])
})
