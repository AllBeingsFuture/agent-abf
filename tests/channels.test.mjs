import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { finishHeld, mcp, until } from './agentFixture.mjs'
import { Engine } from '../build/engine.js'
import { configureChannel } from '../build/channels.js'
import { tickSchedules } from '../build/schedules.js'
import { offline, removeOffline } from './offline.mjs'

const channel = name => ({ name, baseUrl: 'https://example.invalid/' + name, apiKey: 'fixture-key-' + name })

function setup(ctx) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-channels-'))
  const root = offline(dir)
  const open = () => new Engine(dir, root, process.execPath, () => {})
  let engine = open()
  function close() { engine.shutdown(); engine.db.close() }
  ctx.after(() => { close(); return removeOffline(dir) })
  return {
    dir, root, engine,
    reopen() { close(); return engine = open() },
    manage: (data, action = 'save') => engine.command('codexChannels', { ...data, action }, true),
  }
}

async function waitFor(e, task, phase) {
  for (let i = 0; i < 300 && (task.phase !== phase || e.jobs.has(task.id)); i++) {
    if (task.phase === 'failed') break
    await delay(15)
  }
  assert.equal(task.phase, phase, task.error)
}

test('channel credentials stay outside snapshots and cannot be redirected when reusing a saved key', async ctx => {
  const { engine, manage, reopen } = setup(ctx)
  const a = channel('A')
  const id = await manage(a)
  await assert.rejects(engine.command('codexChannels', { action: 'delete', id }))
  await assert.rejects(manage(a), /名称已存在/)
  await assert.rejects(manage({ ...a, id, apiKey: '', baseUrl: 'https://elsewhere.invalid/v1' }), /重新填写/)
  for (const baseUrl of ['http://example.invalid', 'https://x:y@example.invalid', 'https://example.invalid/?token=k',
    'https://example.invalid/v1/responses']) await assert.rejects(manage({ ...a, id, baseUrl }))
  await manage({ ...a, id, name: 'renamed', apiKey: '', baseUrl: a.baseUrl + '/' })
  const next = reopen()
  assert.deepEqual(structuredClone(next.state.codexChannels), [{ id, name: 'renamed', baseUrl: a.baseUrl }])
  assert.ok(!JSON.stringify(next.state).includes(a.apiKey))
  assert.ok(!next.db.prepare('SELECT data FROM state').get().data.includes(a.apiKey))
  await manage({ id }, 'delete')
  assert.deepEqual(next.state.codexChannels, [])
  await assert.rejects(next.command('chat', { agent: 'codex', text: 'hello', channel: id }), /渠道已不可用/)
  assert.equal(next.state.tasks.length, 0)
})

test('connection check uses the selected credential, handles zero models and refuses redirects', async ctx => {
  const { manage } = setup(ctx)
  const hits = []
  const server = createServer((req, res) => {
    hits.push([req.url, req.headers.authorization])
    if (req.url === '/redirect/models') res.writeHead(302, { Location: '/v1/models' })
    res.end(JSON.stringify({ data: [] }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  ctx.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  const a = { ...channel('test'), baseUrl: origin + '/v1/' }
  const id = await manage(a)
  assert.equal(await manage({ ...a, id, apiKey: '' }, 'test'), 0)
  await assert.rejects(manage({ ...a, baseUrl: origin + '/redirect' }, 'test'), /重定向/)
  assert.deepEqual(hits, ['/v1/models', '/redirect/models'].map(path => [path, 'Bearer ' + a.apiKey]))
})

test('provider override keeps existing settings and uses only the per-process key', () => {
  const config = { model_providers: { other: {} }, hooks: { Stop: [] }, model: 'example-model' }
  const env = { CODEX_CONFIG: JSON.stringify(config), MODEL_PROVIDER: 'other', OPENAI_API_KEY: 'old',
    CODEX_API_KEY: 'old', DEFAULT_AUTH_REQUEST: 'login', OPENAI_BASE_URL: 'https://old.invalid' }
  const a = channel('a')
  configureChannel(env, a)
  const { model_provider, model_providers, hooks, model } = JSON.parse(env.CODEX_CONFIG)
  assert.equal(model_provider, env.MODEL_PROVIDER)
  assert.equal(model_providers[model_provider].base_url, a.baseUrl)
  assert.equal(env[model_providers[model_provider].env_key], a.apiKey)
  assert.equal(model_providers[model_provider].wire_api, 'responses')
  assert.deepEqual(model_providers.other, {})
  assert.deepEqual(hooks, config.hooks)
  assert.equal(model, config.model)
  assert.ok(!env.CODEX_CONFIG.includes(a.apiKey))
  assert.ok(!env.OPENAI_API_KEY && !env.CODEX_API_KEY && !env.DEFAULT_AUTH_REQUEST && !env.OPENAI_BASE_URL)
  assert.throws(() => configureChannel({ CODEX_CONFIG: 'broken' }, a), /CODEX_CONFIG/)
})

test('auto lead, delegated members and resumed sessions receive the correct channel in the adapter', async ctx => {
  const { dir, root, engine: e, manage } = setup(ctx)
  const log = join(dir, 'routes')
  const entry = join(root, 'node_modules/@agentclientprotocol/codex-acp/dist/index.js')
  writeFileSync(entry, [
    'const env = process.env',
    'const config = JSON.parse(env.CODEX_CONFIG || "{}")',
    'const route = config.model_providers?.abf_relay',
    'const name = route?.base_url.split("/").pop()',
    'if (name && env[route.env_key] !== "fixture-key-" + name) throw Error("mismatched key")',
    'require("node:fs").appendFileSync(' + JSON.stringify(log) + ', (name || "default") + "\\n")',
    readFileSync(entry, 'utf8'),
  ].join('\n'))
  const a = await manage(channel('a')), b = await manage(channel('b'))
  const project = await e.command('add', { path: dir })
  const workflow = { planner: 'codex', executor: 'codex', channel: a, workerChannel: b }
  const id = await e.command('create', { project, agent: 'codex', auto: true, workflow, text: 'hold-test' })
  const task = e.task(id)
  await assert.rejects(e.command('switchChannel', { id, channel: b }, true), /正在执行/)
  await until(() => e.links.get(id)?.currentPrompt)
  const call = mcp(ctx, e.links.get(id).team.spec())
  await call('spawn_agent', { task_name: 'review', message: 'review', fork_turns: 'none' })
  await call('wait_agent')
  finishHeld(e, task)
  await waitFor(e, task, 'review')
  assert.equal(task.workflow.channel, a)
  assert.equal(e.state.tasks.find(t => t.parent === id).workflow.channel, b)
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['a', 'b'])
  const side = action => e.command('sidechat', { id, agent: 'codex', action, text: 'hello' }, true)
  await side('models')
  await side('send')
  for (let i = 0; i < 150 && (await side('state')).running; i++) await delay(20)
  assert.equal((await side('state')).turns.at(-1).error, undefined)
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').slice(-2), ['a', 'a'])
  assert.ok(!JSON.stringify(e.state).includes('fixture-key-'))
  const session = task.session
  await e.command('switchChannel', { id, channel: b }, true)
  assert.equal(e.hasLiveSession(task), false)
  assert.equal(task.session, session)
  await e.command('send', { id, text: 'verify-load' })
  await waitFor(e, task, 'review')
  assert.equal(readFileSync(log, 'utf8').trim().split('\n').at(-1), 'b')
  await e.command('switchChannel', { id, channel: '' }, true)
  assert.equal(task.session, undefined)
  assert.match(task.forkContext, /verify-load/)
  assert.equal(e.project(project).workflow, undefined)
})

test('standalone chat uses only the selected main channel', async ctx => {
  const { engine: e, manage } = setup(ctx)
  const channelId = await manage(channel('chat'))
  e.pump = () => {}
  const chat = await e.command('chat', { agent: 'codex', text: 'chat', channel: channelId })
  assert.equal(e.task(chat).workflow.channel, channelId)
  assert.equal(e.task(chat).workflow.workerChannel, undefined)
})

test('Magpie is opt-in per agent, stays pinned offline and starts a fresh Claude session on a route change', async ctx => {
  const { engine: e, manage, reopen } = setup(ctx)
  e.pump = () => {}
  const request = { agent: 'claude', text: 'hello', claudeChannel: 'magpie' }
  await assert.rejects(e.command('chat', request, true), /未连接/)
  const endpoint = { id: 'magpie', name: 'Magpie', baseUrl: 'http://127.0.0.1:1/v1', apiKey: crypto.randomUUID() }
  const custom = await manage(channel('Magpie'))
  e.setMagpieChannel(endpoint)
  await assert.rejects(e.command('chat', request), /Claude 渠道/)
  await assert.rejects(e.command('chat', { ...request, claudeChannel: custom }, true), /Claude 渠道/)
  assert.deepEqual(e.state.codexChannels.map(c => c.name), ['Magpie（本机）', 'Magpie'])
  const id = await e.command('chat', request, true)
  const t = e.task(id)
  assert.equal(e.taskChannel(t), endpoint)
  assert.equal(e.taskChannel(t, 'codex'), undefined)
  assert.equal(e.magpieInUse(), true)
  t.phase = 'review'
  t.session = 'isolated-session'
  t.model = 'group/example'
  t.messages.push({ role: 'agent', text: 'reply' })
  const fork = agent => e.command('fork', { id, chat: true, index: 1, agent, text: 'branch' }, true)
  assert.equal(e.taskChannel(e.task(await fork('claude'))), endpoint)
  assert.equal(e.taskChannel(e.task(await fork('codex'))), undefined)
  assert.ok(!JSON.stringify(e.state).includes(endpoint.apiKey))
  const next = reopen()
  next.pump = () => {}
  const task = next.task(id)
  assert.throws(() => next.taskChannel(task), /未连接/)
  await assert.rejects(next.command('sidechat', { id, agent: 'claude', action: 'models' }, true), /未连接/)
  assert.equal(task.session, 'isolated-session')
  await next.command('switchChannel', { id, channel: '' }, true)
  assert.equal(task.model, undefined)
  assert.equal(task.session, undefined)
  assert.equal(next.taskChannel(task), undefined)
  assert.match(task.forkContext, /reply/)
})

test('Magpie worker routing follows the selected provider through nested team members', async ctx => {
  const { dir, engine: e } = setup(ctx)
  e.pump = () => {}
  const project = await e.command('add', { path: dir })
  const workflow = { planner: 'codex', executor: 'claude', claudeChannel: 'magpie' }
  const create = () => e.command('create', { project, agent: 'codex', auto: true, text: 'plan', workflow }, true)
  await assert.rejects(create(), /未连接/)
  const route = { id: 'magpie', name: 'Magpie', baseUrl: 'http://127.0.0.1:1/v1', apiKey: crypto.randomUUID() }
  e.setMagpieChannel(route)
  const root = e.task(await create())
  assert.equal(e.taskChannel(root), undefined)
  assert.equal(e.taskChannel(root, 'claude'), undefined)
  const nested = { ...root, workflow: e.memberWorkflow(root, 'codex') }
  const worker = { ...root, agent: 'claude', workflow: e.memberWorkflow(nested, 'claude') }
  assert.equal(e.taskChannel(nested), undefined)
  assert.equal(e.taskChannel(worker), route)
  e.setMagpieChannel(undefined)
  assert.throws(() => e.memberWorkflow(nested, 'claude'), /未连接/)
  assert.equal(e.memberWorkflow(nested, 'codex').channel, undefined)
})

test('existing schedules retain their channel and new schedules ignore old project defaults', async ctx => {
  const { dir, engine, manage, reopen } = setup(ctx)
  const a = await manage(channel('a'))
  const project = await engine.command('add', { path: dir })
  const schedule = { action: 'save', project, title: 'Daily', text: 'Review', agent: 'codex',
    time: '09:00', day: -1, continueLast: true }
  const id = await engine.command('schedule', schedule)
  engine.project(project).workflow = { channel: a }
  delete engine.state.schedules[0].channel
  engine.save()
  const e = reopen()
  const item = e.state.schedules.find(s => s.id === id)
  const toggle = () => e.command('schedule', { action: 'toggle', id })
  const run = async () => {
    await tickSchedules(e, item.next)
    const t = e.task(item.lastTask)
    await waitFor(e, t, 'review')
    return t
  }
  const first = await run()
  assert.equal(first.workflow.channel, a)
  assert.equal((await run()).id, first.id)
  assert.equal(item.history[0].continued, true)
  await assert.rejects(manage({ id: a }, 'delete'), /定时任务/)
  await toggle()
  await manage({ id: a }, 'delete')
  await assert.rejects(toggle(), /渠道/)
  assert.equal(item.enabled, false)
  const next = await e.command('schedule', schedule)
  assert.equal(e.state.schedules.find(s => s.id === next).channel, '')
})

test('rotating and deleting a channel invalidate only its own idle connections and never reroute silently', async ctx => {
  const { engine: e, manage } = setup(ctx)
  const a = await manage(channel('a')), b = await manage(channel('b'))
  const tasks = await Promise.all([a, b].map(async channel => {
    const id = await e.command('chat', { agent: 'codex', channel, text: 'hello' })
    const task = e.task(id)
    await waitFor(e, task, 'review')
    return task
  }))
  const [first, second] = tasks
  assert.ok(tasks.every(t => e.hasLiveSession(t)))
  await manage({ ...channel('a'), id: a, apiKey: 'replacement-key' })
  assert.ok(!e.hasLiveSession(first) && e.hasLiveSession(second))
  await e.command('send', { id: first.id, text: 'verify-load' })
  await waitFor(e, first, 'review')
  assert.ok(e.hasLiveSession(first))
  await manage({ id: a }, 'delete')
  assert.ok(!e.hasLiveSession(first) && e.hasLiveSession(second))
  await assert.rejects(e.connect(first, true), /渠道已不可用/)
  assert.equal(first.workflow.channel, a)
  await e.command('switchChannel', { id: first.id, channel: b }, true)
  assert.equal(first.workflow.channel, b)
})
