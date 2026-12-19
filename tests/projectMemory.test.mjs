import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('existing project notes stay out of new prompts and handoffs', async ctx => {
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
  engine.db.exec('CREATE TABLE project_memory (project TEXT PRIMARY KEY, version TEXT, text TEXT, enabled INTEGER)')
  engine.db.prepare('INSERT INTO project_memory VALUES (?, ?, ?, 1)').run(project, 'v1', 'use desktop UI')
  const t = engine.create(project, 'codex', 'task', 'original prompt')
  await engine.run(t)
  assert.deepEqual(prompts, ['original prompt'])
  await engine.command('handoff', { id: t.id, agent: 'claude' })
  t.pending = 'continue task'
  await engine.run(t)
  assert.match(prompts[1], /original prompt[\s\S]*continue task/)
  assert.doesNotMatch(JSON.stringify([prompts, t]), /use desktop UI/)
})
