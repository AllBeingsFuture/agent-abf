import { offline } from './offline.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Engine } from '../build/engine.js'
import { Timeline } from '../build/rewind.js'

async function fixture(ctx, withFolder = false) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-rewind-'))
  const log = join(dir, 'trace.ndjson')
  const e = new Engine(dir, offline(dir, ['--record', log]), process.execPath, () => {})
  ctx.after(async () => {
    e.shutdown()
    for (let i = 0; i < 100 && e.jobs.size; i++) await wait(30)
    e.db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
  })
  const project = withFolder ? await e.command('add', { path: dir }) : undefined
  const id = await e.command(project ? 'create' : 'chat', { project, agent: e.state.agents.at(-1).id, text: 'rewind-test 1' })
  const t = e.task(id)
  const call = (op, d) => e.command(op, { id, ...d }, true)
  async function send(text) {
    if (text) await call('send', { text })
    for (let i = 0; i < 200 && (e.jobs.size || t.phase !== 'review'); i++) await wait(25)
    assert.equal(t.phase, 'review', t.error)
  }
  await send()
  const trace = () => readFileSync(log, 'utf8').trim().split('\n').map(s => JSON.parse(s))
  return { e, id, t, call, send, trace }
}

test('rewind uses the provider cursor, preserves files and history, never replays a prompt or crosses task IDs', async ctx => {
  const { e, t, id, call, send, trace } = await fixture(ctx, true)
  await send('rewind-test 2')
  const stale = { ...t.rewindPoints[0], updated: t.updated }
  await send('rewind-test 3')
  const point = { ...t.rewindPoints.find(p => p.index === 2), updated: t.updated }
  await assert.rejects(call('rewind', stale))
  await assert.rejects(call('rewind', { ...point, index: 4 }))
  await assert.rejects(e.command('rewind', { id, ...point }))
  const sample = join(t.cwd, 'untouched')
  writeFileSync(sample, 'current version')
  const session = t.session, initial = t.messages.slice(2)
  assert.ok(await call('rewind', { ...point, updated: t.updated }))
  assert.equal(t.session, session)
  assert.equal(t.rewindPoints, undefined)
  assert.equal(t.messages[1].text, 'answered-1')
  const { key, count } = t.messages.at(-1).rewound
  assert.equal(count, 4)
  assert.equal(readFileSync(sample, 'utf8'), 'current version')
  assert.equal(t.phase, 'review')
  const copy = await call('rewindHistory', { key })
  assert.deepEqual(copy.messages, JSON.parse(JSON.stringify(initial)))
  const other = e.create('chat', t.agent, '', 'unrelated')
  other.phase = 'paused'
  await assert.rejects(call('rewindHistory', { id: other.id, key }))
  await assert.rejects(call('rewind', point))
  assert.equal(trace().filter(m => m.method === 'session/prompt').length, 3)
  assert.deepEqual(trace().filter(m => m.method === 'session/rewind').map(m => m.params.cursorId), ['cut-2'])
  await call('session', { action: 'archive' })
  await call('session', { action: 'delete', confirm: t.id })
  assert.equal(e.db.prepare('SELECT * FROM rewind_history WHERE task=?').get(id), undefined)
})

test('no rewind is offered for withdrawn capabilities or after the live connection closes', async ctx => {
  const { e, t, call, send, trace } = await fixture(ctx)
  await send('rewind-test withdrawn')
  assert.equal(t.rewindPoints, undefined)
  await send('rewind-test 3')
  const point = { ...t.rewindPoints[0], updated: t.updated }
  e.release(t.id)
  assert.equal(t.rewindPoints, undefined)
  await assert.rejects(call('rewind', point))
  assert.ok(!trace().some(m => m.method === 'session/rewind'))
})

test('a missing rewind notification keeps the original transcript and disconnects the uncertain session', async ctx => {
  const { e, t, call, send, trace } = await fixture(ctx)
  await send('rewind-test silent')
  await assert.rejects(call('rewind', { ...t.rewindPoints[0], updated: t.updated }), /确认/)
  assert.equal(t.messages[3].text, 'answered-2')
  assert.match(t.messages.at(-1).text, /无法核实/)
  assert.equal(t.session, undefined)
  assert.equal(e.hasLiveSession(t), false)
  assert.equal(trace().filter(m => m.method === 'session/prompt').length, 2)
})

test('an explicit provider rejection keeps both the session and the local transcript', async ctx => {
  const { e, t, call, send } = await fixture(ctx)
  await send('rewind-test refuse')
  await assert.rejects(call('rewind', { ...t.rewindPoints[0], updated: t.updated }), /expired/)
  assert.equal(t.messages.at(-1).text, 'answered-2')
  assert.ok(e.hasLiveSession(t))
  assert.equal(t.rewindPending, undefined)
})

test('a mismatched acknowledgement cannot erase a different valid position', async ctx => {
  const { e, t, call, send, trace } = await fixture(ctx)
  await send('rewind-test 2')
  await send('rewind-test mismatch')
  const original = structuredClone(t.messages)
  const point = t.rewindPoints.find(p => p.index === 4)
  await assert.rejects(call('rewind', { ...point, updated: t.updated }))
  assert.deepEqual(t.messages.slice(0, original.length), original)
  assert.match(t.messages.at(-1).text, /无法核实/)
  assert.equal(t.session, undefined)
  assert.equal(t.rewindPending, undefined)
  assert.equal(t.rewindPoints, undefined)
  assert.equal(e.hasLiveSession(t), false)
  assert.equal(e.db.prepare('SELECT count(*) AS n FROM rewind_history WHERE task=?').get(t.id).n, 0)
  assert.deepEqual(trace().filter(m => m.method === 'session/rewind').map(m => m.params.cursorId), ['cut-3'])
})

test('multiple rewinds and a replacement turn keep earlier transcripts independently readable', async ctx => {
  const { t, call, send, trace } = await fixture(ctx)
  await send('rewind-test 2')
  await send('rewind-test 3')
  async function back(index) {
    const point = t.rewindPoints.find(p => p.index === index)
    assert.ok(point)
    assert.ok(await call('rewind', { ...point, updated: t.updated }))
    return t.messages.at(-1).rewound.key
  }
  const third = await back(4)
  const second = await back(2)
  assert.equal((await call('rewindHistory', { key: second })).messages.at(-1).rewound.key, third)
  assert.equal((await call('rewindHistory', { key: third })).messages.at(-1).text, 'answered-3')
  await send('rewind-test new version')
  const replacement = await back(3)
  assert.equal((await call('rewindHistory', { key: replacement })).messages[0].text, 'rewind-test new version')
  assert.equal(t.messages[2].rewound.key, second)
  assert.deepEqual(t.messages.filter(m => m.role === 'user').map(m => m.text), ['rewind-test 1'])
  assert.deepEqual(trace().filter(m => m.method === 'session/rewind').map(m => m.params.cursorId), ['cut-3', 'cut-2', 'cut-4'])
  assert.equal(trace().filter(m => m.method === 'session/prompt').length, 4)
})

test('a cursor created at the end of a reply is usable after the next turn, never while busy', async ctx => {
  const { e, t, call, send, trace } = await fixture(ctx)
  await send('rewind-test early-cursor')
  await send('rewind-test no-cursor')
  const point = t.rewindPoints.find(p => p.index === 4)
  assert.ok(point)
  await call('send', { text: 'question-test' })
  for (let i = 0; i < 200 && t.phase !== 'waiting'; i++) await wait(25)
  assert.equal(t.phase, 'waiting')
  await assert.rejects(call('rewind', { ...point, updated: t.updated }), /正在执行/)
  await call('answer', { key: t.questions[0].id, action: 'cancel' })
  await send()
  assert.ok(await call('rewind', { ...point, updated: t.updated }))
  assert.ok(e.hasLiveSession(t))
  assert.deepEqual(trace().filter(m => m.method === 'session/rewind').map(m => m.params.cursorId), ['early-2'])
})

test('a stopped or replaced adapter cannot keep advertising its rewind positions', async ctx => {
  const { e, t, call, send, trace } = await fixture(ctx)
  await send('rewind-test 2')
  const point = t.rewindPoints[0]
  e.links.get(t.id).child.kill('SIGTERM')
  for (let i = 0; i < 200 && t.rewindPoints; i++) await wait(25)
  assert.equal(t.rewindPoints, undefined)
  await send('rewind-test new connection')
  await assert.rejects(call('rewind', { ...point, updated: t.updated }))
  assert.ok(!trace().some(m => m.method === 'session/rewind'))
})

test('an acknowledged before-user anchor has to be a real user turn', () => {
  const task = { messages: [{ role: 'agent' }, { role: 'system' }, { role: 'user' }] }
  const book = new Timeline(task)
  for (const index of [1, 2]) {
    book.entity('user_message', String(index), task.messages[index])
    book.cursor({ sessionUpdate: 'cursor_update', cursorId: String(index), capabilities: { rewind: {} },
      anchor: { type: 'user_message', messageId: String(index), position: 'before' } })
  }
  assert.deepEqual(task.rewindPoints.map(p => p.index), [2])
  assert.equal(book.target(2, task.rewindPoints[0].token), '2')
})
