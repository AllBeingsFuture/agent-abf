import test from 'node:test'
import assert from 'node:assert/strict'
import { createConnection } from 'node:net'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { endpoint, openHost } from '../build/host.js'

async function until(fn) {
  for (let i = 0; i < 250; i++) {
    const result = await fn()
    if (result) return result
    await delay(25)
  }
  assert.fail('timed out')
}
async function setup(ctx) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-host-'))
  const options = { dir, root: process.cwd(), kind: 'desktop' }
  const path = endpoint(dir)
  let current = await openHost(options)
  const pid = current.pid
  const log = join(dir, 'sent.ndjson')
  const connect = async () => { current = await openHost(options); return current }
  ctx.after(async () => {
    if (current.pid) await current.call('shutdown').catch(() => {})
    else { try { process.kill(pid) } catch {} }
    await until(() => { try { process.kill(pid, 0) } catch { return true } })
    rmSync(path.folder, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  })
  const call = (op, d) => current.call(op, d)
  const task = async () => (await call('state')).tasks[0]
  await call('adapter', { name: 'offline', exe: process.execPath,
    args: [resolve('tests/fake.mjs'), '--record', log, '--history'] })
  const chat = text => call('state').then(s => call('chat', { text, agent: s.agents.at(-1).id }))
  const trace = () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line).method)
  return { path, pid, options, connect, task, call, chat, trace, client: () => current }
}

test('desktop reconnect keeps a pending approval on the same adapter and consumes it exactly once', async ctx => {
  const { connect, call, pid, task, chat, trace } = await setup(ctx)
  const id = await chat('permission-test')
  await until(async () => (await task()).phase === 'waiting')
  const approval = (await task()).approvals[0]
  await call('detach', { keep: true })
  assert.equal((await connect()).pid, pid)
  assert.deepEqual((await task()).approvals, [approval])
  await call('permission', { id, key: approval.id, choice: 'yes' })
  await assert.rejects(call('permission', { id, key: approval.id, choice: 'yes' }), /过期/)
  await until(async () => (await task()).phase === 'review')
  assert.equal((await task()).messages.at(-1).text, 'yes')
  assert.deepEqual(trace(), ['session/new', 'session/prompt'])
})

test('a disconnected desktop can reattach mid-turn, steer it, and finish the previously queued prompt once', async ctx => {
  const { connect, call, client, pid, task, chat, trace } = await setup(ctx)
  const id = await chat('steer-test')
  const turn = await until(async () => (await task()).steerTurn)
  await call('send', { id, text: 'next' })
  client().close()
  await delay(50)
  assert.equal((await connect()).pid, pid)
  assert.equal((await task()).steerTurn, turn)
  assert.equal(await call('steer', { id, turn, text: 'adjust' }), true)
  await until(async () => (await task()).phase === 'review')
  assert.deepEqual(trace(), ['session/new', 'session/prompt', 'session/prompt'])
  assert.deepEqual((await task()).messages.filter(m => m.role === 'user').map(m => m.text),
    ['steer-test', 'adjust', 'next'])
})

test('a private, authenticated host allows a single controller and listens only on the local socket', async ctx => {
  const { path, call, options } = await setup(ctx)
  assert.equal(statSync(path.folder).mode & 0o777, 0o700)
  assert.equal(statSync(path.key).mode & 0o777, 0o600)
  assert.ok(statSync(path.socket).isSocket())
  await assert.rejects(openHost(options), /已有窗口/)
  await new Promise((resolve, reject) => {
    const c = createConnection(path.socket)
    c.on('error', reject).on('close', resolve).on('data', () => reject(Error('unexpected data')))
    c.write(JSON.stringify({ kind: 'desktop', version: 1, secret: 'a'.repeat(64) }) + '\n')
    c.write('{"op":"shutdown","key":1}\n')
  })
  assert.equal((await call('state')).tasks.length, 0)
})

test('a question survives detach, rejects permission shortcuts and invalid fields, and accepts one typed answer', async ctx => {
  const { call, chat, connect, task, trace } = await setup(ctx)
  const id = await chat('question-test')
  const q = await until(async () => (await task()).approvals[0])
  assert.equal(q.fields.length, 5)
  assert.equal((await call('state')).notices[0].label, '等待回答')
  await call('detach', { keep: true, onlyIfActive: true })
  await connect()
  assert.deepEqual((await task()).approvals, [q])
  await assert.rejects(call('permission', { id, key: q.id, choice: '' }), /过期/)
  const content = { approach: 'list', platforms: ['Android'], count: 12, enabled: false }
  const answer = { id, key: q.id, action: 'accept', content }
  for (const patch of [{ unknown: 'a' }, { approach: 'bad' }, { count: 0 }, { count: 9.5 }, { enabled: 'false' },
    { platforms: ['Android', 'Android'] }, { platforms: [] }, { note: 'x'.repeat(81) }])
    await assert.rejects(call('answer', { ...answer, content: { ...content, ...patch } }))
  assert.equal((await task()).approvals[0].id, q.id)
  await call('answer', answer)
  await assert.rejects(call('answer', answer), /过期/)
  await until(async () => (await task()).phase === 'review')
  assert.deepEqual(JSON.parse((await task()).messages.at(-1).text.slice('form-response '.length)),
    { action: 'accept', content })
  assert.deepEqual(trace(), ['session/new', 'session/prompt'])
})

test('sensitive and foreign forms never prompt, stop and refusal both settle a pending question', async ctx => {
  const { call, chat, task } = await setup(ctx)
  await chat('question-test secret-field')
  await until(async () => (await task()).phase === 'review')
  assert.match((await task()).messages.at(-1).text, /decline/)
  await chat('question-test wrong-session')
  await until(async () => (await task()).phase === 'review')
  assert.match((await task()).messages.at(-1).text, /cancel/)
  const id = await chat('question-test')
  const q = await until(async () => (await task()).approvals[0])
  await call('answer', { id, key: q.id, action: 'decline' })
  await until(async () => (await task()).phase === 'review')
  assert.match((await task()).messages.at(-1).text, /decline/)
  const next = await chat('question-test')
  const expired = await until(async () => (await task()).approvals[0])
  await call('stop', { id: next })
  assert.deepEqual((await task()).approvals, [])
  await assert.rejects(call('answer', { id: next, key: expired.id, action: 'cancel' }), /过期/)
})

test('a real host failure pauses the turn with no automatic replay, stale sockets are recovered', async ctx => {
  const { connect, call, client, pid, task, chat, trace } = await setup(ctx)
  await chat('permission-test')
  await until(async () => (await task()).phase === 'waiting')
  process.kill(pid, 'SIGKILL')
  await until(() => !client().pid)
  assert.notEqual((await connect()).pid, pid)
  assert.equal((await task()).phase, 'paused')
  assert.deepEqual((await task()).approvals, [])
  assert.deepEqual(trace(), ['session/new', 'session/prompt'])
  await call('shutdown')
})

test('a rapid restart waits for a retiring database writer, then an idle retained exit stops the new host', async ctx => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-host-lock-'))
  const path = endpoint(dir)
  const lock = new DatabaseSync(join(dir, 'worker.lock.db'))
  lock.exec('BEGIN IMMEDIATE')
  const release = setTimeout(() => lock.exec('COMMIT'), 2200)
  let client
  ctx.after(async () => {
    clearTimeout(release)
    lock.close()
    if (client?.pid) await client.call('shutdown').catch(() => {})
    rmSync(path.folder, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  })
  client = await openHost({ dir, root: process.cwd(), kind: 'desktop' })
  const pid = client.pid
  assert.equal((await client.call('state')).tasks.length, 0)
  assert.equal(await client.call('detach', { keep: true, onlyIfActive: true }), true)
  await until(() => { try { process.kill(pid, 0) } catch { return true } })
})
