import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { Engine } from '../build/engine.js'

test('independent chats have distinct folders and safe session management', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-chats-'))
  const engine = new Engine(dir, process.cwd(), process.execPath, () => {})
  ctx.after(() => {
    engine.shutdown()
    engine.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const agent = engine.state.agents[0]
  agent.exe = process.execPath
  agent.args = [resolve('tests/fake.mjs')]
  const chat = async text => engine.task(await engine.command('chat', { agent: agent.id, text }))
  const a = await chat('first')
  const b = await chat('second')
  const change = (action, extra = {}) => engine.command('session', { id: b.id, action, ...extra })
  await assert.rejects(change('archive'), /先停止/)
  assert.equal(engine.state.projects.length, 0)
  assert.notEqual(a.cwd, b.cwd)
  assert.equal(b.cwd, resolve(dir, 'chats', b.id))
  for (let i = 0; i < 160 && engine.jobs.size; i++)
    await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(b.messages.at(-1).text, 'local result')
  await change('rename', { title: '  renamed  ' })
  assert.equal(b.title, 'renamed')
  await assert.rejects(change('rename', { title: ' ' }))
  await change('pin')
  assert.equal(b.pinned, true)
  await change('fold')
  assert.equal(b.folded, true)
  assert.equal(b.pinned, false)
  await change('pin')
  assert.equal(b.folded, false)
  assert.equal(b.pinned, true)
  await assert.rejects(change('delete', { confirm: b.id }))
  await change('archive')
  assert.equal(b.archived, true)
  await assert.rejects(engine.command('send', { id: b.id, text: 'next' }))
  await change('restore')
  assert.equal(b.archived, false)
  await change('archive')
  await assert.rejects(change('delete'))
  await change('delete', { confirm: b.id })
  assert.throws(() => engine.task(b.id))
  assert.ok(existsSync(b.cwd))
  assert.equal(engine.task(a.id), a)
  assert.equal(engine.state.lastSeq, b.seq)
})
