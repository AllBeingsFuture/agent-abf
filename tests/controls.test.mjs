import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Engine } from '../build/engine.js'

test('advertised ACP controls and one-turn handoff preserve the workspace and attribution', async (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-controls-'))
  const e = new Engine(dir, process.cwd(), process.execPath, () => {})
  ctx.after(() => {
    e.shutdown()
    e.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  for (const agent of e.state.agents) {
    agent.exe = process.execPath
    agent.args = [fileURLToPath(new URL('./controls-agent.mjs', import.meta.url))]
  }
  const project = await e.command('add', { path: dir })
  const id = await e.command('create', { project, agent: 'codex', text: 'original-text' })
  const t = e.task(id)
  async function finish() {
    for (let i = 0; i < 150 && t.phase !== 'review'; i++)
      await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(t.phase, 'review', t.error)
  }
  await assert.rejects(e.command('handoff', { id, agent: 'claude' }))
  await finish()
  assert.equal(t.controls.find(c => c.kind === 'mode').value, 'agent-full-access')
  const cwd = t.cwd
  e.release(id)
  t.controls = undefined
  const updated = t.updated
  const count = t.messages.length
  await e.command('loadControls', { id })
  assert.equal(t.updated, updated)
  assert.equal(t.messages.length, count)
  assert.deepEqual(t.controls.map((c) => c.kind), ['reasoning', 'mode'])
  await assert.rejects(e.command('config', { id, key: 'effort', value: 'unknown' }))
  await e.command('model', { id, model: 'b' })
  await e.command('config', { id, key: 'effort', value: 'high' })
  await e.command('config', { id, key: 'mode', value: 'agent' })
  assert.equal(t.model, 'b')
  assert.deepEqual(t.controls.map((c) => c.value), ['high', 'agent'])
  e.release(id)
  await e.command('send', { id, text: 'reconnect' })
  await finish()
  assert.equal(t.model, 'b')
  assert.equal(t.controls.find(c => c.kind === 'reasoning').value, 'high')
  assert.equal(t.controls.find(c => c.kind === 'mode').value, 'agent')
  await e.command('config', { id, key: 'mode', value: 'read-only' })
  await e.command('handoff', { id, agent: 'claude' })
  assert.equal(t.session, undefined)
  assert.equal(t.controls, undefined)
  assert.equal(t.messages.find((m) => m.role === 'agent').agent, 'codex')
  await e.command('send', { id, text: 'continue' })
  await finish()
  assert.equal(t.cwd, cwd)
  assert.equal(t.messages.at(-1).agent, 'claude')
  assert.match(t.messages.at(-1).text, /original-text/)
  assert.equal(t.handoff, undefined)
  await e.command('send', { id, text: 'next' })
  await finish()
  assert.doesNotMatch(t.messages.at(-1).text, /original-text/)
  await e.command('handoff', { id, agent: 'codex' })
  await e.command('send', { id, text: 'back to Codex' })
  await finish()
  assert.equal(t.controls.find(c => c.kind === 'mode').value, 'read-only')
})

test('unadvertised controls stay hidden and legacy modes work independently of model groups', async () => {
  const { Link } = await import('../build/acp.js')
  const link = Object.create(Link.prototype)
  assert.deepEqual(link.configure([]).controls, [])
  link.modes = {
    currentModeId: 'read',
    availableModes: [{ id: 'read', name: 'Read' }, { id: 'write', name: 'Write' }],
  }
  link.session = 'stub'
  link.conn = { agent: { request: async (method, params) => {
    assert.equal(method, 'session/set_mode')
    assert.deepEqual(params, { sessionId: 'stub', modeId: 'write' })
    return {}
  } } }
  const { controls, models } = link.configure([{
    id: 'model', type: 'select', currentValue: 'fast',
    options: [{ group: 'group', name: 'Group', options: [{ name: 'Fast', value: 'fast' }] }],
  }])
  assert.equal(models[0].id, 'fast')
  assert.equal(controls.length, 1)
  await link.setControl(controls[0], 'write')
  assert.equal(controls[0].value, 'write')
})

test('Codex project permissions respect restricted roles and previous sessions', async () => {
  const { initialCodexMode, isCodexMode } = await import('../build/permissions.js')
  const workflow = { codexMode: 'agent-full-access' }
  for (const role of ['lead', 'reviewer'])
    assert.equal(initialCodexMode({ role, workflow }), 'read-only')
  const worker = { role: 'worker', workflow }
  assert.equal(initialCodexMode({ ...worker, session: 'legacy' }), 'workspace-write')
  assert.equal(initialCodexMode({ role: 'worker' }), 'workspace-write')
  for (const value of ['agent', 'workspace-write', 'read-only', 'agent-full-access']) {
    assert.equal(isCodexMode(value), true)
    assert.equal(initialCodexMode({ ...worker, workflow: { codexMode: value } }), value)
    assert.equal(initialCodexMode({ ...worker, controls: [{ kind: 'mode', value }] }), value)
  }
  assert.equal(isCodexMode('constructor'), false)
})
