import { offline, removeOffline } from './offline.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../build/engine.js'

test('Codex login only requests ChatGPT when advertised and probing never logs in', async ctx => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-login-'))
  const log = join(dir, 'login.json')
  const e = new Engine(dir, offline(dir), process.execPath, () => {})
  ctx.after(() => { e.shutdown(); e.db.close(); return removeOffline(dir) })
  await assert.rejects(e.command('codexLogin'), /不支持 ChatGPT 登录/)
  e.root = offline(dir, ['--login', log])
  await e.command('probe', { id: 'codex' })
  assert.equal(existsSync(log), false)
  await e.command('codexLogin', { method: 'api-key' })
  assert.deepEqual(JSON.parse(readFileSync(log, 'utf8')), { methodId: 'chat-gpt' })
  assert.equal(e.probes.size, 0)
})

test('advertised ACP controls preserve the workspace and attribution', async (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-controls-'))
  const e = new Engine(dir, offline(dir, [], ['codex']), process.execPath, () => {})
  ctx.after(() => {
    e.shutdown()
    e.db.close()
    return removeOffline(dir)
  })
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
  assert.deepEqual(t.models.map(m => m.name), ['a', 'b'])
  assert.equal(t.controls.find(c => c.kind === 'mode').value, 'agent-full-access')
  const cwd = t.cwd
  e.release(id)
  t.controls = t.models = undefined
  const updated = t.updated
  const count = t.messages.length
  await e.command('loadControls', { id })
  assert.equal(t.updated, updated)
  assert.deepEqual(t.models.map(m => m.id), ['a', 'b'])
  assert.equal(t.messages.length, count)
  assert.deepEqual(t.controls.map((c) => c.kind), ['reasoning', 'mode'])
  await assert.rejects(e.command('config', { id, key: 'effort', value: 'unknown' }))
  await e.command('model', { id, model: 'b' })
  await e.command('config', { id, key: 'effort', value: 'high' })
  await assert.rejects(e.command('config', { id, key: 'mode', value: 'agent' }), /此选项已不可用/)
  assert.equal(t.model, 'b')
  assert.deepEqual(t.controls.map((c) => c.value), ['high', 'workspace-write'])
  e.release(id)
  await e.command('send', { id, text: 'reconnect' })
  await finish()
  assert.equal(t.model, 'b')
  assert.equal(t.controls.find(c => c.kind === 'reasoning').value, 'high')
  assert.equal(t.controls.find(c => c.kind === 'mode').value, 'workspace-write')
  await assert.rejects(e.command('handoff', { id, agent: 'claude' }))
  assert.equal(t.agent, 'codex')
  assert.equal(t.cwd, cwd)
  assert.equal(t.controls.find(c => c.kind === 'mode').value, 'workspace-write')
})

test('new chats use the last selected effort per agent before the first prompt, even after restart', async ctx => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-effort-'))
  const root = offline(dir, ['--echo-effort'], ['codex', 'claude'])
  const open = () => new Engine(dir, root, process.execPath, () => {})
  let e = open()
  ctx.after(() => { e.shutdown(); e.db.close(); return removeOffline(dir) })
  const project = await e.command('add', { path: dir })
  async function firstPrompt(agent, expected, project) {
    const id = await e.command(project ? 'create' : 'chat', { project, agent, text: 'hello' })
    const t = e.task(id)
    for (let n = 0; n < 200 && e.jobs.size; n++) await new Promise(resolve => setTimeout(resolve, 25))
    assert.equal(t.phase, 'review', t.error)
    assert.equal(t.messages.at(-1).text, expected)
    assert.equal(t.controls.find(c => c.kind === 'reasoning').value, expected)
    return id
  }
  const id = await firstPrompt('codex', 'low')
  await e.command('config', { id, key: 'effort', value: 'high' })
  e.shutdown()
  e.db.close()
  e = open()
  await firstPrompt('claude', 'low')
  const next = await firstPrompt('codex', 'high', project)
  await e.command('config', { id: next, key: 'effort', value: 'low' })
  await firstPrompt('codex', 'low')
  assert.equal(e.task(id).controls.find(c => c.kind === 'reasoning').value, 'high')
})

function isolatedCodexHome(ctx) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-chat-model-'))
  const home = process.env.CODEX_HOME
  process.env.CODEX_HOME = dir
  ctx.after(() => {
    if (home === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = home
  })
  return dir
}

test('chats and project tasks share the selected model per agent across restarts', async ctx => {
  const dir = isolatedCodexHome(ctx)
  writeFileSync(join(dir, 'config.toml'), 'model = "6.3 Astra"')
  const log = join(dir, 'requests')
  const root = offline(dir, ['--record', log])
  const open = () => new Engine(dir, root, process.execPath, () => {})
  let e = open()
  ctx.after(() => { e.shutdown(); e.db.close(); return removeOffline(dir) })
  async function run(op, data = {}) {
    const id = await e.command(op, { agent: 'codex', text: 'hello', ...data })
    for (let n = 0; n < 200 && e.jobs.size; n++) await new Promise(resolve => setTimeout(resolve, 25))
    const t = e.task(data.id ?? id)
    assert.equal(t.phase, 'review', t.error)
    return t
  }
  const old = await run('chat')
  const { id } = await run('chat')
  await e.command('model', { id, model: 'Fast' })
  await e.command('config', { id, key: 'effort', value: 'high' })
  e.state.chatModelDefaults['codex:magpie'] = '6.3 Astra'
  e.save()
  e.shutdown()
  e.db.close()
  e = open()
  assert.equal((await run('chat', { agent: 'claude' })).model, '6.3 Astra')
  const project = await e.command('add', { path: dir })
  const task = await run('create', { project })
  assert.equal(task.model, 'Fast')
  // The retired workflow.model option and a different channel's saved model
  // must not override the user's Codex choice on an ordinary project task.
  const legacy = await run('create', { project, workflow: { model: '6.3 Astra' } })
  assert.equal(legacy.workflow.model, undefined)
  assert.equal(legacy.model, 'Fast')
  assert.equal(e.state.chatModelDefaults['codex:magpie'], '6.3 Astra')
  assert.equal((await run('send', { id: old.id })).model, '6.3 Astra')
  writeFileSync(log, '')
  assert.equal((await run('chat')).model, 'Fast')
  const requests = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(requests.map(({ method, params }) => params.configId ? [params.configId, params.value] : method),
    ['session/new', ['model', 'Fast'], ['effort', 'high'], 'session/prompt'])
  await e.command('model', { id: task.id, model: '6.3 Astra' })
  assert.equal((await run('chat')).model, '6.3 Astra')
  assert.equal((await run('create', { project })).model, '6.3 Astra')
  assert.equal((await run('send', { id })).model, 'Fast')
})

test('independent Codex chats fall back to the active CLI profile only for available models', async ctx => {
  const dir = isolatedCodexHome(ctx)
  const e = new Engine(dir, offline(dir, ['--legacy-models'], ['codex']), process.execPath, () => {})
  ctx.after(() => { e.shutdown(); e.db.close(); return removeOffline(dir) })
  async function chat(expected) {
    const id = await e.command('chat', { agent: 'codex', text: 'hello' })
    for (let n = 0; n < 200 && e.jobs.size; n++) await new Promise(resolve => setTimeout(resolve, 25))
    const t = e.task(id)
    assert.equal(t.phase, 'review', t.error)
    assert.equal(t.messages.at(-1).text, expected)
    return id
  }
  const config = join(dir, 'config.toml')
  writeFileSync(config, 'model = "missing"')
  await chat('a')
  const profile = 'model = "a"\nprofile = "work"\n[profiles.work]\nmodel = "b"'
  writeFileSync(config, profile)
  const id = await chat('b')
  await e.command('model', { id, model: 'a' })
  await assert.rejects(e.command('model', { id, model: 'unavailable' }), /unavailable/)
  await chat('a')
  assert.equal(readFileSync(config, 'utf8'), profile)
})

test('legacy ACP models work across configuration changes, rejection and native session restore', async ctx => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-legacy-models-'))
  const e = new Engine(dir, offline(dir, [], ['codex']), process.execPath, () => {})
  ctx.after(() => { e.shutdown(); e.db.close(); return removeOffline(dir) })
  e.root = offline(dir, ['--legacy-models'], ['codex'])
  const id = await e.command('chat', { agent: 'codex', text: 'first' })
  const t = e.task(id)
  async function finished() {
    for (let n = 0; n < 200 && e.jobs.size; n++) await new Promise(resolve => setTimeout(resolve, 25))
    assert.equal(t.phase, 'review', t.error)
  }
  await finished()
  assert.deepEqual(t.models.map(m => m.name), ['Classic', 'Quick', 'unavailable'])
  assert.equal(t.model, 'a')
  await assert.rejects(e.command('model', { id, model: 'unknown' }))
  await assert.rejects(e.command('model', { id, model: 'unavailable' }), /unavailable/)
  assert.equal(t.model, 'a')
  await e.command('model', { id, model: 'b' })
  await e.command('config', { id, key: 'effort', value: 'high' })
  assert.equal(t.model, 'b')
  e.release(id)
  await e.command('send', { id, text: 'next' })
  await finished()
  assert.equal(t.model, 'b')
  assert.equal(t.messages.at(-1).text, 'b')
  assert.equal(t.controls.find(c => c.kind === 'reasoning').value, 'high')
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

test('DeepSeek-style JSON model ids and reasoning levels pass through the ACP controls unchanged', async () => {
  const { Link } = await import('../build/acp.js')
  const link = Object.create(Link.prototype)
  const route = JSON.stringify(['deepseek-official','test-flash'])
  const config = [
    { id: 'model', type: 'select', currentValue: route, options: [{ value: route, name: 'Flash' }] },
    { id: 'reasoning_effort', type: 'select', currentValue: 'off', options:
      ['off', 'low', 'high', 'max'].map(value => ({ value, name: value })) },
  ]
  link.session = 'test'
  const chosen = []
  link.conn = { agent: { request: async (method, params) => {
    assert.equal(method, 'session/set_config_option')
    chosen.push([params.configId, params.value])
    return { configOptions: config }
  } } }
  const { model, controls } = link.configure(config)
  assert.equal(model, route)
  assert.equal(controls[0].kind, 'reasoning')
  await link.setModel(route)
  await link.setControl(controls[0], 'max')
  await assert.rejects(link.setControl(controls[0], 'medium'))
  assert.deepEqual(chosen, [['model', route], ['reasoning_effort','max']])
})

test('Codex project permissions respect restricted roles and previous sessions', async () => {
  const { initialCodexMode, isCodexMode } = await import('../build/permissions.js')
  const workflow = { codexMode: 'agent-full-access' }
  assert.equal(initialCodexMode({ role: 'lead', workflow }), 'read-only')
  const worker = { role: 'worker', workflow }
  assert.equal(initialCodexMode({ ...worker, session: 'legacy' }), 'workspace-write')
  assert.equal(initialCodexMode({ ...worker, session: 'legacy', workflow: { codexMode: 'read-only' } }), 'read-only')
  for (const value of ['read', 'plan'])
    assert.equal(initialCodexMode({ ...worker, controls: [{ kind: 'mode', value }] }), 'read-only')
  assert.equal(initialCodexMode({ role: 'worker' }), 'workspace-write')
  for (const value of ['agent', 'workspace-write', 'read-only', 'agent-full-access']) {
    assert.equal(isCodexMode(value), true)
    assert.equal(initialCodexMode({ ...worker, workflow: { codexMode: value } }), value)
    assert.equal(initialCodexMode({ ...worker, controls: [{ kind: 'mode', value }] }), value)
  }
  assert.equal(isCodexMode('constructor'), false)
})
