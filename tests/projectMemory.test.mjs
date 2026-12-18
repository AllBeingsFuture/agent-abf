import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { projectMemory, memoryContext } from '../build/projectMemory.js'

function fixture(ctx) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-memory-'))
  const file = join(dir, 'relay.db')
  const projects = [{ id: 'first', name: 'Same' }, { id: 'second', name: 'Same' }]
  const host = { db: new DatabaseSync(file), state: { projects } }
  ctx.after(() => {
    host.db.close()
    rmSync(dir, { force: true, recursive: true })
  })
  const call = (action, fields) => projectMemory(host, { project: 'first', action, ...fields })
  const restart = () => {
    host.db.close()
    host.db = new DatabaseSync(file)
  }
  return { host, call, restart }
}

test('project notes survive restart, require opt-in and remain isolated by ID', ctx => {
  const { host, call, restart } = fixture(ctx)
  const empty = call('read')
  assert.equal(empty.enabled, false)
  assert.equal(memoryContext(host, 'first'), '')
  const text = 'Renderer uses React.\nTest with npm test.'
  call('save', { version: empty.version, text, enabled: false })
  assert.equal(memoryContext(host, 'first'), '')
  call('save', { ...call('read'), enabled: true })
  restart()
  const saved = call('read')
  assert.equal(saved.text, text)
  assert.equal(saved.enabled, true)
  assert.ok(memoryContext(host, 'first').includes(JSON.stringify(text)))
  assert.equal(call('read', { project: 'second' }).text, '')
  assert.equal(memoryContext(host, 'second'), '')
  assert.equal(memoryContext(host, 'chat'), '')
  assert.doesNotMatch(JSON.stringify(host.state), /Renderer/)
  for (const project of ['chat', 'missing']) assert.throws(() => call('read', { project }))
  host.state.projects[0].removed = true
  assert.equal(memoryContext(host, 'first'), '')
  assert.throws(() => call('read'))
  host.state.projects[0].removed = false
  host.state.projects[0].name = 'Renamed'
  call('save', { ...saved, enabled: false })
  assert.equal(memoryContext(host, 'first'), '')
  assert.equal(call('read').text, text)
})

test('project notes reject stale edits, malformed values and out-of-project deletes', ctx => {
  const { host, call, restart } = fixture(ctx)
  const { version, limit } = call('read')
  for (const text of [null, ' ', 1, [], 'a\0b', 'x'.repeat(limit + 1)])
    assert.throws(() => call('save', { version, text, enabled: true }))
  assert.throws(() => call('save', { version, text: 'x', enabled: 1 }))
  call('save', { version, text: 'x'.repeat(limit), enabled: true })
  const old = call('read')
  call('save', { ...old, text: 'new' })
  assert.throws(() => call('save', old))
  assert.throws(() => call('delete', old))
  const current = call('read')
  assert.equal(current.text, 'new')
  assert.throws(() => call('delete', { ...current, project: 'second' }))
  call('delete', { version: current.version })
  restart()
  assert.equal(call('read').text, '')
  assert.equal(memoryContext(host, 'first'), '')
  assert.throws(() => call('save', current))
})

test('a handoff receives current project notes without copying them into task history', async ctx => {
  const { Engine } = await import('../build/engine.js')
  const dir = mkdtempSync(join(tmpdir(), 'abf-memory-turn-'))
  const engine = new Engine(dir, process.cwd(), process.execPath, () => {})
  ctx.after(() => {
    engine.shutdown()
    engine.db.close()
    rmSync(dir, { force: true, recursive: true })
  })
  const prompts = []
  engine.connect = async () => ({ send: async text => { prompts.push(text) } })
  const project = await engine.command('add', { path: dir })
  const note = (action, fields) => engine.command('projectMemory', { project, action, ...fields })
  const t = engine.create(project, 'codex', 'task', 'original prompt')
  await engine.run(t)
  await note('save', { version: '', text: 'use desktop UI', enabled: true })
  await engine.command('handoff', { id: t.id, agent: 'claude' })
  t.pending = 'continue task'
  await engine.run(t)
  assert.match(prompts[1], /use desktop UI[\s\S]*original prompt[\s\S]*continue task/)
  assert.doesNotMatch(JSON.stringify(t), /use desktop UI/)
  await note('delete', { version: (await note('read')).version })
  await engine.run(t)
  assert.doesNotMatch(prompts[2], /use desktop UI/)
})
