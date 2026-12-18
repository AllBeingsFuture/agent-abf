import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NoticeFeed, editNotices } from '../build/notices.js'
import { Engine } from '../build/engine.js'

test('notification transitions ignore repeated saves, hidden tasks and start-up state', () => {
  const t = { id: 'a', project: 'p', phase: 'waiting', approvals: [{ id: 'q' }] }
  const state = { tasks: [t], projects: [{ id: 'p' }] }
  const feed = new NoticeFeed(state)
  assert.equal(feed.observe(state), false)
  t.approvals = [{ id: 'r' }]
  assert.equal(feed.observe(state), true)
  assert.equal(feed.observe(state), false)
  t.phase = 'running'
  t.lastActivity = 100
  assert.equal(feed.observe(state, 299999), false)
  assert.equal(feed.observe(state, 300100), true)
  assert.equal(feed.observe(state, 600000), false)
  t.phase = 'review'
  t.pr = { number: 12, state: 'OPEN', ci: 'failed' }
  assert.equal(feed.observe(state), true)
  t.pr.checkedAt = Date.now()
  assert.equal(feed.observe(state), false)
  t.pr.state = 'MERGED'
  t.phase = 'done'
  assert.equal(feed.observe(state), true)
  assert.deepEqual(state.notices.map(n => n.label), ['PR 已合并', 'CI 失败', '疑似卡住', '需要授权'])
  t.folded = true
  t.phase = 'plan'
  assert.equal(feed.observe(state), false)
  t.folded = false
  assert.equal(feed.observe(state), false)
  state.projects[0].removed = true
  t.phase = 'failed'
  assert.equal(feed.observe(state), false)
  state.tasks.pop()
  assert.equal(feed.observe(state), true)
  assert.deepEqual(state.notices, [])
})

test('merge alerts require recent clean matching local data and are deduplicated per PR head', () => {
  const now = Date.now()
  const t = { id: 'a', phase: 'review', approvals: [], pr: {
    number: 1, state: 'OPEN', ci: 'passed', review: 'APPROVED', isDraft: false,
    mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', checkedAt: now, headRefOid: 'abc',
  } }
  const state = { tasks: [t], projects: [] }
  const stats = { a: { cleanHead: 'wrong', measured: now } }
  const feed = new NoticeFeed(state)
  assert.equal(feed.ready(state, stats, now), false)
  stats.a.cleanHead = 'abc'
  assert.equal(feed.ready(state, stats, now + 31000), false)
  assert.equal(feed.ready(state, stats, now), true)
  assert.equal(new NoticeFeed(state).ready(state, stats, now), false)
  const id = state.notices[0].id
  t.pr.headRefOid = stats.a.cleanHead = 'next'
  assert.equal(feed.ready(state, stats, now), true)
  editNotices(state, { action: 'read', ids: [id] })
  assert.equal(state.notices[1].read, true)
  assert.ok(!state.notices[0].read)
  editNotices(state, { action: 'dismiss', ids: [id] })
  assert.equal(state.notices.length, 1)
  assert.equal(state.notices[0].label, '可合并')
  assert.throws(() => editNotices(state, { action: 'read' }))
})

test('local notice history survives a restart without leaking messages and is cleaned on deletion', async ctx => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-news-'))
  const create = () => new Engine(dir, process.cwd(), process.execPath, () => {})
  let engine = create()
  ctx.after(() => { engine.shutdown(); engine.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const t = engine.create('chat', 'codex', 'test', 'secret-prompt')
  t.phase = 'review'
  engine.save()
  assert.equal(engine.state.notices.length, 1)
  assert.doesNotMatch(JSON.stringify(engine.state.notices), /secret-prompt/)
  await engine.command('notices', { action: 'read', ids: [engine.state.notices[0].id] })
  engine.shutdown()
  engine.db.close()
  engine = create()
  assert.equal(engine.state.notices.length, 1)
  assert.equal(engine.state.notices[0].read, true)
  await engine.command('session', { id: t.id, action: 'archive' })
  await engine.command('session', { id: t.id, action: 'delete', confirm: t.id })
  assert.deepEqual(engine.state.notices, [])
})
