import { offline, removeOffline } from './offline.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../build/engine.js'
import { sidechat, closeSidechats } from '../build/sidechat.js'

function setup(ctx) {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-side-test-'))
  const start = () => new Engine(dir, offline(dir, [], ['codex']), process.execPath, () => {})
  let e = start()
  const end = () => {
    closeSidechats(e)
    e.shutdown()
    e.db.close()
  }
  ctx.after(() => { end(); return removeOffline(dir) })
  const t = e.create('chat', 'codex', 'Main', 'task original')
  t.phase = 'review'
  t.cwd = dir
  e.save()
  const call = (action, more) => sidechat(e, { id: t.id, action, agent: 'codex', ...more })
  const wait = async () => {
    for (let i = 0; i < 150; i++) {
      const result = await call('state')
      if (!result.running) return result.turns.at(-1)
      await delay(40)
    }
    assert.fail('Side chat timeout')
  }
  return { dir, t, e, call, wait, restart: () => { end(); e = start() } }
}

test('side drafts survive switching, stay independent, and retain quoted context for follow-ups', async ctx => {
  const { e, t, call, wait } = setup(ctx)
  const draft = data => e.command('draft', { id: t.id, ...data }, true)
  await draft({ action: 'save', text: 'main', version: 'one' })
  const quotes = ['const net = gross - tax']
  await draft({ action: 'save', text: 'question', version: 'two', side: true, quotes })
  const saved = await draft({ action: 'load', includeSide: true })
  assert.deepEqual(saved.side.quotes, quotes)
  assert.equal(saved.side.text, 'question')
  await e.command('sidechat', { id: t.id, agent: 'codex', action: 'send', text: 'question', quotes, draftVersion: 'two' }, true)
  await wait()
  const next = await draft({ action: 'load', includeSide: true })
  assert.equal(next.side.text, '')
  assert.equal(next.text, 'main')
  e.db.prepare('UPDATE sidechat SET data=? WHERE task=?').run(JSON.stringify({
    agent: 'codex', name: 'Codex', question: 'question', quotes, reply: 'net amount',
  }), t.id)
  await call('send', { text: 'change the operator?' })
  assert.match((await wait()).reply, /gross - tax/)
})

test('side chat supports optional context, explicit model and persists separately', async ctx => {
  const { t, e, call, wait, restart } = setup(ctx)
  e.save()
  const original = structuredClone(t)
  assert.deepEqual((await call('models')).models.map(m => m.id), ['a', 'b'])
  assert.equal((await call('send', { text: 'private question', model: 'b' })).running, true)
  const response = await wait()
  assert.equal(response.model, 'b')
  assert.doesNotMatch(response.reply, /task original|app.txt/)
  await call('send', { text: 'follow-up', context: true })
  const reply = (await wait()).reply
  assert.match(reply, /task original/)
  assert.match(reply, /private question/)
  assert.deepEqual(t, original)
  assert.equal(e.state.tasks.length, 1)
  restart()
  assert.equal((await call('state')).turns.length, 2)
  assert.equal((await call('clear')).turns.length, 0)
})

test('side chat separates saved Codex completions and keeps them out of follow-up context', async ctx => {
  const { e, t, call, wait } = setup(ctx)
  const marker = '::browser-complete{title="Checked playback"}'
  t.messages.push({ role: 'agent', agent: 'codex', text: marker + 'Main answer' })
  await call('state')
  const saved = { agent: 'codex', name: 'Codex', model: 'a', question: 'Status?', reply: marker + 'Side answer' }
  e.db.prepare('INSERT INTO sidechat(task,data) VALUES (?,?)').run(t.id, JSON.stringify(saved))
  const first = (await call('state')).turns[0]
  assert.equal(first.reply, 'Side answer')
  assert.deepEqual(first.completions, ['Checked playback'])
  await call('send', { text: 'Continue', context: true })
  const { reply } = await wait()
  assert.match(reply, /Main answer/)
  assert.match(reply, /Side answer/)
  assert.doesNotMatch(reply, /browser-complete|Checked playback/)
})

test('side chat selects older relevant turns, keeps recent replies and avoids repeating the main goal', async ctx => {
  const { e, t, call, wait } = setup(ctx)
  await call('state')
  const insert = e.db.prepare('INSERT INTO sidechat(task,data) VALUES (?,?)')
  for (const [question, reply] of [['支付方式', 'Useful older evidence'], ['语音设置', 'Unrelated old answer'],
    ['指纹', 'Recent reply'], ['登录', 'Last reply']])
    insert.run(t.id, JSON.stringify({ agent: 'codex', name: 'Codex', question, reply }))
  t.messages.push({ role: 'agent', text: 'Main reply' })
  await call('send', { text: '支付方式', context: true })
  const { reply } = await wait()
  assert.match(reply, /Useful older evidence.*Recent reply.*Last reply/s)
  assert.doesNotMatch(reply, /Unrelated old answer/)
  assert.equal(reply.split('task original').length, 2)
  assert.match(reply, /Main reply/)
})

test('large side chat histories fit a shared allowance and preserve the current question and quotes', async ctx => {
  const { e, t, call, wait } = setup(ctx)
  await call('state')
  const insert = e.db.prepare('INSERT INTO sidechat(task,data) VALUES (?,?)')
  for (let i = 0; i < 4; i++) insert.run(t.id, JSON.stringify({
    agent: 'codex', name: 'Codex', question: '支付方式 ' + i + '内容'.repeat(500),
    reply: '旧记录 ' + i + '🍊'.repeat(2500) + ' 结论' + i,
  }))
  t.messages.push({ role: 'agent', text: '最新进展' + '中'.repeat(5000) + '未解决' })
  await call('send', { text: '支付方式是否变更', quotes: ['指定引用'], context: true })
  const { reply } = await wait()
  assert.match(reply, /结论3/)
  assert.match(reply, /最新进展.*未解决/s)
  assert.doesNotMatch(reply, /\uFFFD/)
  assert.match(reply, /指定引用.*支付方式是否变更$/s)
  assert.ok(Buffer.byteLength(reply) <= 3000 * 3)
})

test('independent worker, isolated cwd, denied approvals, stop and duplicate side requests', async ctx => {
  const { e, dir, t, call, wait } = setup(ctx)
  t.agent = 'claude'
  t.pending = 'hold-test'
  const work = e.run(t)
  for (let i = 0; !t.session && i < 150; i++) await delay(40)
  assert.ok(t.session)
  const worker = e.links.get(t.id)
  assert.ok(worker)
  await call('send', { agent: 'claude', text: 'code-write' })
  assert.equal((await wait()).reply, 'local result')
  assert.equal(existsSync(resolve(dir, 'result.txt')), false)
  await call('send', { agent: 'claude', text: 'permission-test' })
  assert.equal((await wait()).reply, 'cancelled')
  assert.deepEqual(t.questions, [])
  await call('send', { agent: 'claude', text: 'hold-test' })
  await assert.rejects(call('send', { text: 'again' }), /正在进行/)
  await assert.rejects(call('clear'), /正在进行/)
  const result = await call('stop')
  assert.equal(result.running, false)
  assert.match(result.turns.at(-1).error, /已停止/)
  assert.equal(e.links.get(t.id), worker)
  assert.equal(t.phase, 'running')
  assert.equal(t.messages.length, 1)
  e.shutdown()
  await work
})

test('rejects untrusted agent, invalid inputs, unadvertised models and archived tasks', async ctx => {
  const { call, wait, t } = setup(ctx)
  await assert.rejects(call('send', { text: 'question', agent: 'missing' }), /未找到/)
  await assert.rejects(call('send', { text: '  ' }), /请输入/)
  await call('send', { text: 'question', model: 'missing' })
  assert.match((await wait()).error, /不可用/)
  t.archived = true
  await assert.rejects(call('send', { text: 'archived' }), /不可用/)
})

test('task archive stops the independent link, restore retains replies and deletion clears persisted turns', async ctx => {
  const { e, t, call, wait } = setup(ctx)
  await e.command('sidechat', { id: t.id, action: 'send', agent: 'codex', text: 'hello' })
  await wait()
  await call('send', { agent: 'claude', text: 'hold-test' })
  await e.command('session', { id: t.id, action: 'archive' })
  await e.command('session', { id: t.id, action: 'restore' })
  const restored = await call('state')
  assert.equal(restored.running, false)
  assert.match(restored.turns[0].reply, /hello/)
  assert.match(restored.turns.at(-1).error, /停止/)
  await e.command('session', { id: t.id, action: 'archive' })
  await e.command('session', { id: t.id, action: 'delete', confirm: t.id })
  assert.equal(e.db.prepare('SELECT count(*) AS n FROM sidechat WHERE task = ?').get(t.id).n, 0)
})
