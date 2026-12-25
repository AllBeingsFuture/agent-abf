import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Engine } from '../build/engine.js'
import { MemPalace } from '../build/memPalace.js'
import { offline } from './offline.mjs'

const note = (content, wing = 'alpha') => ({ wing, room: 'notes', kind: 'note', content })
const task = { project: 'alpha', role: 'worker', title: 'demo' }

function memory(t, model = '') {
  const db = new DatabaseSync(':memory:')
  const settings = { enabled: true, autoSave: false }
  const m = new MemPalace(db, model, () => settings)
  t.after(() => { m.close(); db.close() })
  return { m, settings }
}

test('project + shared recall, Chinese text, expiry, privacy and no model fallback', async t => {
  const { m, settings } = memory(t)
  const { id } = await m.save(note('支付方式默认微信支付。'))
  assert.equal((await m.save(note('支付方式默认微信支付。'))).duplicate, true)
  await m.save(note('支付方式不允许跨项目显示。', 'beta'))
  await m.save(note('支付方式需要用户确认。', 'global'))
  const query = '支付方式'
  const prompt = await m.recall(task, query)
  assert.match(prompt, /微信支付/)
  assert.match(prompt, /用户确认/)
  assert.doesNotMatch(prompt, /跨项目/)
  assert.ok(prompt.endsWith(query))
  assert.equal(await m.recall(task, '/status ' + query), '/status ' + query)
  assert.equal(await m.recall({ ...task, github: {} }, query), query)
  m.expire(id)
  assert.doesNotMatch(await m.recall(task, query), /微信支付/)
  assert.equal((await m.list({ query })).matches, 3)
  settings.enabled = false
  assert.equal(await m.recall(task, query), query)
})

test('editing, related drawers, deletion transaction and opt-in checkpoints', async t => {
  const { m, settings } = memory(t)
  await m.checkpoint(task, 'question', 'response')
  assert.equal((await m.list({})).total, 0)
  settings.autoSave = true
  await m.checkpoint(task, 'question', 'response')
  await m.checkpoint({ ...task, parent: 'agent' }, 'hidden', 'hidden')
  const page = await m.list({})
  assert.equal(page.total, 1)
  const a = page.rows[0].id
  const { id: b } = await m.save(note('a decision'))
  m.link(a, b, 'supports')
  await m.save({ ...note('new text'), id: b })
  assert.equal(m.related(a)[0].content, 'new text')
  assert.throws(() => m.remove([a, 'missing']))
  assert.equal(m.related(b)[0].id, a)
  m.remove([b])
  assert.equal(m.related(a).length, 0)
})

test('abf injects selected memory without MCP, persists settings and keeps original chat history', async t => {
  const dir = mkdtempSync(resolve('build/memory test-'))
  const log = join(dir, 'requests')
  const root = offline(dir, ['--record', log, 'modern'])
  const open = () => new Engine(dir, root, process.execPath, () => {})
  let engine = open()
  function close() { engine.shutdown(); engine.db.close() }
  t.after(() => { close(); rmSync(dir, { recursive: true, force: true }) })
  const settings = { action: 'settings', enabled: true, autoSave: false }
  await assert.rejects(engine.command('memPalace', settings))
  await engine.command('memPalace', settings, true)
  await engine.command('memPalace', { action: 'save', ...note('apple cider', 'chat') }, true)
  close()
  engine = open()
  for (const agent of ['codex', 'claude']) {
    const chat = engine.create('chat', agent, 'test', 'apple')
    await engine.run(chat)
    assert.equal(chat.messages[0].text, 'apple')
  }
  const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(calls.filter(c => c.method === 'session/new').map(c => c.params.mcpServers), [[], []])
  assert.deepEqual(calls.filter(c => c.method === 'session/prompt').map(c => c.params.prompt[0].text.includes('apple cider')), [true, true])
  assert.ok(!JSON.stringify(engine.state.memPalace).includes('cider'))
})

const model = resolve('build/memory-model')
test('packaged MiniLM computes local embeddings and permits semantic search', {
  skip: !existsSync(join(model, 'model_quantized.onnx')),
}, async t => {
  const { m } = memory(t, model)
  await m.save(note('The kitten is sleeping on the blue pillow.'))
  await m.save(note('The car is in a parking garage.'))
  const result = await m.list({ query: 'A cat sleeps on a cushion' })
  assert.equal(result.indexed, 2)
  assert.equal(result.semantic, true)
  assert.match(result.rows[0].content, /kitten/)
})

test('explicit saves and versioned facts preserve history and never follow links outside the project', async t => {
  const { m } = memory(t)
  const pending = '记住：支付方式默认使用微信'
  const record = await m.prepare({ ...task, pending, messages: [{ role: 'user', text: pending }] }, pending, pending)
  assert.match(record, /has saved/)
  assert.match(await m.recall(task, '这个项目用什么支付方式？'), /默认使用微信/)
  const { id } = await m.save({ ...note('support email v1'), kind: 'fact' })
  const next = await m.save({ ...note('support email v2'), kind: 'fact', id })
  assert.notEqual(id, next.id)
  assert.ok(m.related(next.id)[0].ended)
  const privateNote = await m.save(note('other private detail', 'beta'))
  m.link(next.id, privateNote.id, 'alias')
  const recall = await m.recall(task, 'support email')
  assert.match(recall, /email v2/)
  assert.doesNotMatch(recall, /email v1|private detail/)
})
