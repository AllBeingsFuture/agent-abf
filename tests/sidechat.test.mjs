import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../build/engine.js'
import { git } from '../build/git.js'
import { sidechat, closeSidechats } from '../build/sidechat.js'

function setup(ctx) {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-side-test-'))
  const start = () => new Engine(dir, process.cwd(), process.execPath, () => {})
  let e = start()
  const end = () => {
    closeSidechats(e)
    e.shutdown()
    e.db.close()
  }
  ctx.after(() => { end(); rmSync(dir, { recursive: true, force: true }) })
  const [codex, claude] = e.state.agents
  Object.assign(codex, { exe: process.execPath, args: [resolve('tests/controls-agent.mjs')] })
  Object.assign(claude, { exe: process.execPath, args: [resolve('tests/fake.mjs')] })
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

test('side chat supports optional context, fresh git patch, explicit model and persists separately', async ctx => {
  const { t, dir, e, call, wait, restart } = setup(ctx)
  await git(dir, 'init', '-b', 'main')
  await git(dir, 'config', 'user.name', 'test')
  await git(dir, 'config', 'user.email', 'test@example.invalid')
  await git(dir, 'config', 'commit.gpgSign', 'false')
  writeFileSync(resolve(dir, 'app.txt'), 'one')
  await git(dir, 'add', 'app.txt')
  await git(dir, 'commit', '-m', 'init')
  t.branch = 'main'
  t.start = await git(dir, 'rev-parse', 'HEAD')
  writeFileSync(resolve(dir, 'app.txt'), 'two')
  e.save()
  const original = structuredClone(t)
  assert.deepEqual((await call('models')).models.map(m => m.id), ['a', 'b'])
  assert.equal((await call('send', { text: 'private question', model: 'b' })).running, true)
  const response = await wait()
  assert.equal(response.model, 'b')
  assert.doesNotMatch(response.reply, /task original|app.txt/)
  await call('send', { text: 'follow-up', context: true, patch: true })
  const reply = (await wait()).reply
  assert.match(reply, /task original/)
  assert.match(reply, /private question/)
  assert.match(reply, /\+two/)
  assert.deepEqual(t, original)
  assert.equal(e.state.tasks.length, 1)
  restart()
  assert.equal((await call('state')).turns.length, 2)
  assert.equal((await call('clear')).turns.length, 0)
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
  assert.deepEqual(t.approvals, [])
  await call('send', { agent: 'claude', text: 'hold-test' })
  await assert.rejects(call('send', { text: 'again' }), /正在进行/)
  await assert.rejects(call('clear'), /正在进行/)
  const result = await call('stop')
  assert.equal(result.running, false)
  assert.match(result.turns.at(-1).error, /已停止/)
  assert.equal(e.links.get(t.id), worker)
  assert.equal(t.phase, 'running')
  assert.equal(t.messages.length, 1)
  await e.command('stop', { id: t.id })
  await work
})

test('rejects untrusted agent, invalid inputs, unadvertised models and archived tasks', async ctx => {
  const { call, wait, t } = setup(ctx)
  await assert.rejects(call('send', { text: 'question', agent: 'missing' }), /未找到/)
  await assert.rejects(call('send', { text: '  ' }), /请输入/)
  await assert.rejects(call('send', { text: 'question', patch: true }), /Git/)
  await call('send', { text: 'question', model: 'missing' })
  assert.match((await wait()).error, /不可用/)
  t.folded = true
  await assert.rejects(call('send', { text: 'folded' }), /不可用/)
  t.folded = false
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
