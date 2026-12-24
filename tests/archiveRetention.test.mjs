import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Engine } from '../build/engine.js'
import { archiveExpiry, archivedBranches } from '../build/shared.js'
import { offline } from './offline.mjs'

const day = 86400000
function fixture(ctx) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-archive-'))
  const open = () => new Engine(dir, offline(dir), process.execPath, () => {})
  let engine = open()
  function close() { engine.shutdown(); engine.db.close() }
  ctx.after(() => { close(); rmSync(dir, { recursive: true, force: true }) })
  const session = (project = 'chat') => {
    const task = engine.create(project, 'codex', '', 'test')
    task.phase = 'review'
    return task
  }
  return {
    engine, dir, session,
    restart() { close(); return engine = open() },
    set: days => engine.command('archiveRetention', { days }, true),
    change: (task, action) => engine.command('session', { action, id: task.id }),
  }
}

test('automatic deletion is opt-in, validates presets and gives existing archives a full period', async ctx => {
  const { session, set, change, restart } = fixture(ctx)
  const legacy = session()
  legacy.folded = true // Archives saved before timestamps were introduced.
  legacy.updated -= 90 * day
  const engine = restart()
  const old = engine.task(legacy.id)
  assert.equal(old.archived, true)
  assert.equal(old.folded, undefined)
  engine.expireArchives(Date.now() + day * 365)
  assert.equal(engine.task(old.id), old)
  for (const invalid of [-1, 31, 0.5, '7', null]) await assert.rejects(set(invalid))
  assert.equal(engine.state.archiveRetention, undefined)
  for (const days of [1, 7, 15, 30]) {
    await set(days)
    const policy = engine.state.archiveRetention
    assert.equal(archiveExpiry(old, policy), policy.enabledAt + days * day)
  }
  await set(0)
  engine.expireArchives(Date.now() + 31 * day)
  assert.equal(engine.task(old.id), old)
  await set(1)
  const expiry = engine.state.archiveRetention.enabledAt + day
  engine.expireArchives(expiry - 1)
  assert.equal(engine.task(old.id), old)
  await change(old, 'restore')
  engine.expireArchives(expiry)
  assert.equal(engine.task(old.id), old)
  await change(old, 'fold')
  const archivedAt = old.archivedAt
  await change(old, 'archive')
  assert.equal(old.archivedAt, archivedAt)
  await change(old, 'restore')
  assert.equal(old.archivedAt, undefined)
})

test('expiry survives restart, removes local records and keeps project files and hidden branches', async ctx => {
  const { engine, dir, session, set, change, restart } = fixture(ctx)
  engine.state.projects.push({ id: 'p', path: dir, base: 'main', name: 'Example' })
  const task = session('p')
  const chat = session()
  const live = session()
  const keep = join(dir, 'local.txt')
  writeFileSync(keep, 'keep')
  task.cwd = dir
  task.branch = 'relay/example'
  await engine.command('draft', { id: task.id, action: 'save', text: 'draft', version: '1' }, true)
  engine.db.prepare('INSERT INTO attachments VALUES (?,?,?)').run('a', task.id, Buffer.from('image'))
  await set(7)
  await change(chat, 'archive')
  await change(task, 'fold')
  const expiry = task.archivedAt + 7 * day
  const reloaded = restart()
  assert.equal(reloaded.state.archiveRetention.days, 7)
  reloaded.expireArchives(expiry - 1)
  assert.equal(reloaded.task(task.id).archivedAt, task.archivedAt)
  reloaded.expireArchives(expiry)
  assert.deepEqual(reloaded.state.tasks.map(t => t.id), [live.id])
  assert.ok(existsSync(keep))
  assert.ok(archivedBranches(reloaded.project('p'), reloaded.state.tasks).has(task.branch))
  for (const table of ['attachments', 'drafts'])
    assert.equal(reloaded.db.prepare('SELECT * FROM ' + table + ' WHERE task=?').get(task.id), undefined)
  assert.deepEqual(restart().state.tasks.map(t => t.id), [live.id])
})

test('startup drops unused daily usage and keeps only failed command output and pending plans', ctx => {
  const { engine, session, restart } = fixture(ctx)
  const task = session(), pending = session()
  task.steps = [{ brief: 'already dispatched' }]
  task.setupRun = { status: 'passed', started: 1, finished: 2, output: 'unneeded log' }
  task.testRun = { status: 'failed', started: 3, finished: 4, output: 'reason' }
  pending.phase = 'plan'
  pending.steps = [{ brief: 'awaiting confirmation' }]
  engine.db.exec("CREATE TABLE usage_daily(task TEXT); CREATE INDEX usage_task ON usage_daily(task); INSERT INTO usage_daily VALUES ('removed')")
  engine.save()
  const db = restart().db
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name IN ('usage_daily','usage_task')").get(), undefined)
  const saved = JSON.parse(db.prepare('SELECT data FROM state WHERE id=1').get().data)
  const restored = saved.tasks.find(t => t.id === task.id)
  assert.deepEqual(restored.setupRun, { status: 'passed' })
  assert.deepEqual(restored.testRun, { status: 'failed', output: 'reason' })
  assert.equal(restored.steps, undefined)
  assert.deepEqual(restored.messages, task.messages)
  assert.deepEqual(saved.tasks.find(t => t.id === pending.id).steps, pending.steps)
  assert.equal(restart().state.tasks.length, 2)
})

test('expiry retries busy and dependent sessions and leaves restored sessions alone', async ctx => {
  const { engine, set, session, change } = fixture(ctx)
  await set(1)
  const busy = session(), parent = session(), dependent = session(), running = session()
  dependent.after = parent.id
  running.phase = 'running'
  engine.jobs.add(running.id)
  for (const t of [busy, parent, running]) await change(t, 'fold')
  assert.equal(running.phase, 'paused')
  engine.busy.add(busy.id)
  const now = Date.now() + 2 * day
  engine.expireArchives(now)
  assert.equal(engine.state.tasks.length, 4)
  engine.busy.clear()
  await change(busy, 'restore')
  engine.jobs.delete(running.id)
  delete dependent.after
  engine.expireArchives(now)
  assert.deepEqual(engine.state.tasks.map(t => t.id), [dependent.id, busy.id])
})
