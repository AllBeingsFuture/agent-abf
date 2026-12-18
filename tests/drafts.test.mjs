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

test('sidebar archive blocks new messages and holds queued follow-ups until restore', async ctx => {
  const { e } = setup(ctx)
  const t = e.create('chat', 'codex', 'test', 'ask')
  const command = (op, data) => e.command(op, { id: t.id, ...data }, true)
  t.phase = 'waiting'
  await command('send', { text: 'queued' })
  await command('session', { action: 'fold' })
  await assert.rejects(command('send', { text: 'blocked' }), /归档/)
  t.phase = 'review'
  e.run = async () => {}
  e.pump()
  assert.deepEqual(t.followups.map(item => item.text), ['queued'])
  await command('session', { action: 'restore' })
  assert.equal(t.followups.length, 0)
  assert.equal(t.messages.at(-1).text, 'queued')
})

test('accepted sends clear only their draft version, queue edits preserve attachments and reject stale moves', async ctx => {
  const { e } = setup(ctx)
  const t = e.create('chat', 'codex', 'test', 'ask')
  t.phase = 'waiting'
  const command = (op, data) => e.command(op, { id: t.id, ...data }, true)
  await command('draft', { action: 'save', text: 'kept', version: 'v2' })
  await command('send', { text: 'old', images: [image], draftVersion: 'v1' })
  assert.equal((await command('draft', { action: 'load' })).text, 'kept')
  await command('send', { text: 'kept', draftVersion: 'v2' })
  assert.equal((await command('draft', { action: 'load' })).text, '')
  const [first, second] = t.followups
  const key = first.id
  await command('editQueue', { action: 'edit', key, text: 'new' })
  assert.equal(t.followups[0].images.length, 1)
  assert.equal(t.followups[0].text, 'new')
  await assert.rejects(command('editQueue', { action: 'down', key, neighbor: 'wrong' }))
  await command('editQueue', { action: 'down', key, neighbor: second.id })
  assert.deepEqual(t.followups, [second, first])
  second.sender = 2
  await assert.rejects(command('editQueue', { action: 'up', key, neighbor: second.id }))
  await assert.rejects(command('editQueue', { action: 'edit', key: second.id, text: 'wrong' }))
  await command('unqueue', { key })
  await assert.rejects(command('editQueue', { action: 'edit', key, text: 'wrong' }))
})
