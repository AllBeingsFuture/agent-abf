import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../build/engine.js'

const image = { preview: 'data:image/jpeg;base64,/9j/AA==', data: 'iVBORw0KGgoAAA==' }
function setup(ctx) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-draft-'))
  const start = () => new Engine(dir, process.cwd(), process.execPath, () => {})
  let e = start()
  const close = () => { e.shutdown(); e.db.close() }
  ctx.after(() => { close(); rmSync(dir, { recursive: true, force: true }) })
  return { e, restart: () => { close(); e = start(); return e } }
}

test('drafts survive restart, never enter state, preserve images across typing and delete with the task', async ctx => {
  const f = setup(ctx)
  let e = f.e
  const t = e.create('chat', 'codex', 'title', 'task')
  t.phase = 'review'
  e.save()
  const draft = data => e.command('draft', { id: t.id, ...data }, true)
  await draft({ action: 'save', text: 'draft', images: [image], version: 'a' })
  await draft({ action: 'save', text: 'private data', version: 'b' })
  await assert.rejects(draft({ action: 'save', text: 'invalid', images: [{}], version: 'c' }))
  await assert.rejects(e.command('draft', { id: t.id, action: 'load' }))
  await assert.rejects(e.command('send', { id: t.id, text: '', draftVersion: 'b' }, true))
  assert.doesNotMatch(JSON.stringify(e.state), /private data|iVBORw0/)
  e = f.restart()
  assert.deepEqual(await draft({ action: 'load' }), { text: 'private data', version: 'b', images: [image] })
  assert.deepEqual((await e.command('draft', { id: 'new-chat', action: 'load' }, true)).images, [])
  await e.command('session', { action: 'archive', id: t.id })
  await e.command('session', { action: 'delete', id: t.id, confirm: t.id })
  for (const table of ['drafts', 'draft_images']) assert.equal(e.db.prepare('SELECT * FROM ' + table).get(), undefined)
})

test('accepted sends clear only their draft version and busy sends preserve the draft', async ctx => {
  const { e } = setup(ctx)
  const t = e.create('chat', 'codex', 'test', 'ask')
  t.phase = 'waiting'
  const command = (op, data) => e.command(op, { id: t.id, ...data }, true)
  await command('draft', { action: 'save', text: 'kept', version: 'v2' })
  await assert.rejects(command('send', { text: 'kept', draftVersion: 'v2' }))
  e.pump = () => {}
  t.phase = 'review'
  await command('send', { text: 'old', images: [image], draftVersion: 'v1' })
  assert.equal((await command('draft', { action: 'load' })).text, 'kept')
  t.phase = 'review'
  await command('send', { text: 'kept', draftVersion: 'v2' })
  assert.equal((await command('draft', { action: 'load' })).text, '')
})

test('reply quotes survive a restart without draft text and can be removed independently', async ctx => {
  const f = setup(ctx)
  let e = f.e
  const task = e.create('chat', 'codex', 'quote', 'question')
  task.phase = 'review'
  e.save()
  const draft = data => e.command('draft', { id: task.id, ...data }, true)
  const quotes = ['第一段\n下一行', 'Second excerpt']
  await draft({ action: 'save', text: '', quotes, version: 'a' })
  e = f.restart()
  assert.deepEqual((await draft({ action: 'load' })).quotes, quotes)
  await draft({ action: 'save', text: 'ask', version: 'b' })
  await assert.rejects(draft({ action: 'save', text: '', quotes: [' '], version: 'c' }))
  assert.deepEqual((await draft({ action: 'load' })).quotes, quotes)
  await draft({ action: 'save', text: 'ask', quotes: [], version: 'd' })
  assert.deepEqual(await draft({ action: 'load' }), { text: 'ask', images: [], version: 'd' })
})
