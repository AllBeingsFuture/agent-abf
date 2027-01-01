import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const root = fileURLToPath(new URL('../', import.meta.url))
const model = 'relay/test-v4', group = 'group/daily-coding'

// The native list Magpie returns at /v1/codex/models, with custom slugs that
// aren't in Codex's bundled list. No real gateway, account or home directory.
function catalog(slugs) {
  return JSON.stringify({ models: slugs.map((slug, priority) => ({
    slug, priority, display_name: slug, description: slug + ' via magpie', base_instructions: 'Test assistant.',
    default_reasoning_level: 'medium', supported_reasoning_levels: [
      { effort: 'medium', description: 'Medium' }, { effort: 'high', description: 'High' },
    ],
    shell_type: 'unified_exec', visibility: 'list', supported_in_api: true, support_verbosity: false,
    apply_patch_tool_type: 'freeform', truncation_policy: { mode: 'tokens', limit: 10000 },
    experimental_supported_tools: [], input_modalities: ['text'], context_window: 100000, service_tiers: [],
    supports_search_tool: true, supports_parallel_tool_calls: true, supports_reasoning_summaries: true,
  })) })
}

function reply(res) {
  const item = { type: 'message', id: 'msg_test', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'ok', annotations: [] }] }
  const response = { id: 'resp_test', object: 'response', status: 'completed', output: [item],
    usage: { input_tokens: 12, output_tokens: 1, total_tokens: 13 } }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const data of [
    { type: 'response.created', response: { ...response, output: [], status: 'in_progress' } },
    { type: 'response.output_item.added', item: { ...item, content: [], status: 'in_progress' }, output_index: 0 },
    { type: 'response.output_text.delta', delta: 'ok', item_id: item.id, output_index: 0, content_index: 0 },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ]) res.write('event: ' + data.type + '\ndata: ' + JSON.stringify(data) + '\n\n')
  res.end()
}

async function signatures() {
  const { magpieCatalogSignature } = await import('../build/magpie/codex.js')
  const key = randomUUID(), data = JSON.parse(catalog([model, group]))
  let reads = 0, validations = 0
  let respond = res => res.end(JSON.stringify(data))
  const server = createServer((req, res) => {
    if (++reads !== validations || req.headers.authorization !== 'Bearer ' + key ||
        req.url !== '/v1/codex/models?client_version=0.166.0') return res.writeHead(403).end()
    respond(res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const channel = { id: 'magpie', name: 'Magpie', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    apiKey: key, async validate() { validations++ } }
  const signature = (signal = new AbortController().signal) => magpieCatalogSignature(channel, signal)
  try {
    const initial = await signature()
    data.models.reverse()
    Object.assign(data.models[0], { priority: 0, nonce: randomUUID() })
    data.models.push({ slug: 'hidden', visibility: 'hide' }, { slug: 'disabled', supported_in_api: false }, { slug: model })
    assert.equal(await signature(), initial)
    data.models[0].supported_reasoning_levels.pop()
    const effort = await signature()
    assert.notEqual(effort, initial)
    data.models[0].context_window *= 2
    const context = await signature()
    assert.notEqual(context, effort)
    data.models.shift()
    const removed = await signature()
    assert.notEqual(removed, context)
    data.models = []
    const empty = await signature()
    assert.notEqual(empty, removed)
    data.models = [{ slug: model, visibility: 'hide' }]
    assert.equal(await signature(), empty)
    respond = res => res.end('{invalid')
    await assert.rejects(signature(), /目录无效/)
    respond = res => res.writeHead(200, { 'Content-Length': 1000000000 }).flushHeaders()
    await assert.rejects(signature(), /目录过大/)
    respond = res => {
      const chunk = Buffer.alloc(1024 * 1024, 32)
      for (let i = 0; i < 17; i++) res.write(chunk)
      res.end()
    }
    await assert.rejects(signature(), /目录过大/)
    const stop = new AbortController()
    respond = res => { res.write('{'); stop.abort() }
    await assert.rejects(signature(stop.signal), { name: 'AbortError' })
    await assert.rejects(magpieCatalogSignature({ ...channel, id: randomUUID() }, new AbortController().signal), /地址无效/)
    channel.validate = async () => { throw Error('实例不匹配') }
    await assert.rejects(signature(), /实例不匹配/)
    await assert.rejects(signature(AbortSignal.abort()), { name: 'AbortError' })
    assert.equal(reads, validations)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

async function exercise() {
  const { Link } = await import('../build/acp.js')
  const old = join(process.env.CODEX_HOME, 'old.json'), config = join(process.env.CODEX_HOME, 'config.toml')
  const original = 'model = "retired"\nmodel_catalog_json = ' + JSON.stringify(old) +
    '\ncheck_for_update_on_startup = false\n[analytics]\nenabled = false\n'
  writeFileSync(old, catalog(['retired']), { flag: 'wx' })
  writeFileSync(config, original, { flag: 'wx' })
  process.env.CODEX_CONFIG = JSON.stringify({ model_catalog_json: old, model: 'retired', model_reasoning_effort: 'high' })
  let slugs = [model, group], validations = 0, reads = 0
  const key = randomUUID(), requests = [], replies = []
  const server = createServer(async (req, res) => {
    if (req.url.startsWith('/v1/codex/models') && ++reads !== validations) return res.writeHead(403).end()
    if (req.headers.authorization !== 'Bearer ' + key) return res.writeHead(401).end()
    if (req.url === '/unexpected') return res.writeHead(400).end()
    if (!slugs) return res.writeHead(302, { Location: '/unexpected' }).end()
    if (req.url.startsWith('/v1/codex/models?client_version='))
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(catalog(slugs))
    if (req.url !== '/v1/responses') return res.writeHead(404).end()
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push(JSON.parse(body).model)
    reply(res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const channel = { id: 'magpie', name: 'Magpie', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    apiKey: key, async validate() { validations++ } }
  async function session(previous, expected, select, error) {
    const link = new Link({ id: 'codex', name: 'Codex' }, process.cwd(), root, process.execPath, {
      sessionTitle: previous ? 'Leave original title alone' : 'Isolated Magpie test',
      update(u) { if (u.sessionUpdate === 'agent_message_chunk') replies.push(u.content.text) },
    }, 'read-only', undefined, channel)
    const closed = once(link.child, 'close')
    try {
      assert.ok(!link.child.spawnargs.join(' ').includes(key))
      if (error) return await assert.rejects(link.init(), error)
      await link.init()
      const info = await link.start(process.cwd(), previous)
      assert.deepEqual(info.models.map(m => m.id), slugs)
      assert.equal(info.model, expected)
      if (previous) assert.equal(info.session, previous)
      if (select) assert.equal((await link.setModel(select)).model, select)
      const folder = readdirSync(tmpdir()).find(name => name.startsWith('abf-magpie-codex-'))
      assert.ok(!readFileSync(join(tmpdir(), folder, 'models.json'), 'utf8').includes(key))
      await link.send('Answer ok.')
      return info.session
    } finally {
      link.close()
      await closed
      assert.ok(!link.diagnostic.includes(key))
    }
  }
  try {
    const id = await session(undefined, model, group)
    await session(id, group)
    slugs = [model]
    await session(id, model)
    slugs = []
    await session(undefined, undefined, undefined, /可用模型/)
    slugs = [key]
    await session(undefined, undefined, undefined, /凭据/)
    slugs = null
    await session(undefined, undefined, undefined, /无法连接/)
    channel.apiKey = randomUUID()
    await session(undefined, undefined, undefined, /HTTP 401/)
    channel.validate = async () => { throw Error('实例不匹配') }
    await session(undefined, undefined, undefined, /实例不匹配/)
    assert.equal(reads, validations)
    assert.deepEqual(requests, [group, group, model])
    assert.deepEqual(replies, ['ok', 'ok', 'ok'])
    assert.equal(readFileSync(config, 'utf8'), original)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

async function refresh() {
  const { Engine } = await import('../build/engine.js')
  const { pendingStops } = await import('../build/children.js')
  const key = randomUUID(), sent = [], received = Promise.withResolvers()
  let slugs = [model, group], hold = false
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + key) return res.writeHead(401).end()
    if (req.url.startsWith('/v1/codex/models?client_version=')) {
      if (!slugs) return res.writeHead(503).end()
      return res.end(catalog(slugs))
    }
    if (req.url !== '/v1/responses') return res.writeHead(404).end()
    let body = ''
    for await (const chunk of req) body += chunk
    sent.push(JSON.parse(body).model)
    if (hold) received.resolve(res)
    else reply(res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const engine = new Engine(process.cwd(), root, process.execPath, () => {})
  engine.pump = () => {}
  engine.state.memPalace.enabled = false
  const channel = { id: 'magpie', name: 'Magpie', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', apiKey: key }
  try {
    engine.setMagpieChannel(channel)
    const id = await engine.command('chat', { agent: 'codex', channel: channel.id, text: 'Answer ok.' })
    const task = engine.task(id)
    const reasoning = () => task.controls.find(c => c.kind === 'reasoning')
    await engine.refreshMagpie()
    await engine.run(task)
    assert.ok(task.session, task.error)
    const session = task.session
    await engine.command('model', { id, model: group })
    await engine.command('config', { id, key: reasoning().key, value: 'high' })
    const link = engine.links.get(id)
    assert.equal(task.model, group)
    assert.equal(reasoning().value, 'high')
    slugs = null
    await engine.refreshMagpie()
    assert.ok(engine.links.get(id) === link)
    slugs = [group, model]
    await engine.refreshMagpie()
    assert.ok(engine.links.get(id) === link)
    slugs = [model, group, 'relay/addition']
    await engine.refreshMagpie()
    assert.equal(task.session, session)
    assert.equal(task.models, undefined)
    assert.equal(reasoning().value, 'high')
    await engine.command('loadControls', { id })
    assert.deepEqual(task.models.map(m => m.id), slugs)
    assert.equal(task.model, group)
    assert.equal(task.session, session)
    assert.equal(reasoning().value, 'high')
    // A native-window change never closes the embedded console.
    slugs = [model, group, 'relay/native']
    await engine.command('loadControls', { id, refresh: true }, true)
    assert.deepEqual(task.models.map(m => m.id), slugs)
    assert.equal(task.session, session)
    assert.equal(task.model, group)
    assert.equal(reasoning().value, 'high')
    // A selection made since the last prompt is known only to abf. A removed
    // group must not also discard the selected effort if the new model supports it.
    slugs = [model]
    await engine.refreshMagpie()
    await engine.command('loadControls', { id })
    assert.equal(task.session, session)
    assert.equal(task.model, model)
    assert.equal(reasoning().value, 'high')
    slugs = [model, group]
    await engine.refreshMagpie()
    await engine.command('loadControls', { id })
    await engine.command('model', { id, model: group })
    const active = engine.links.get(id)
    hold = true
    await engine.command('send', { id, text: 'Answer again.' })
    const turn = engine.run(task)
    const response = await Promise.race([received.promise, turn.then(() => { throw Error(task.error ?? 'reply missing') })])
    slugs = [model]
    await engine.refreshMagpie()
    assert.ok(engine.links.get(id) === active)
    assert.ok(!active.closed)
    reply(response)
    await turn
    assert.equal(task.phase, 'review', task.error)
    assert.equal(task.models, undefined)
    assert.equal(task.session, session)
    assert.equal(reasoning().value, 'high')
    await engine.command('loadControls', { id })
    assert.deepEqual(task.models.map(m => m.id), slugs)
    assert.equal(task.model, model)
    assert.equal(task.session, session)
    assert.equal(reasoning().value, 'high')
    assert.deepEqual(sent, [model, group])
    slugs = []
    await engine.refreshMagpie()
    await assert.rejects(engine.command('loadControls', { id }), /可用模型/)
    assert.equal(task.session, session)
    assert.equal(reasoning().value, 'high')
    assert.ok(!JSON.stringify(engine.state).includes(key))
  } finally {
    engine.shutdown()
    engine.db.close()
    server.closeAllConnections()
    server.close()
    await pendingStops()
  }
}

async function isolated(t, name) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-magpie test-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  const home = join(dir, 'home'), cwd = join(dir, 'project'), temp = join(dir, 'tmp'), codex = join(home, '.codex')
  for (const path of [codex, cwd, temp]) mkdirSync(path, { recursive: true })
  const proxy = 'http://127.0.0.1:1'
  await promisify(execFile)(process.execPath, [fileURLToPath(import.meta.url), 'isolated', name], {
    cwd, timeout: 45000, env: {
      HOME: home, USERPROFILE: home, CODEX_HOME: codex, TMPDIR: temp, TEMP: temp, TMP: temp,
      PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter), SystemRoot: process.env.SystemRoot,
      CODEX_PATH: join(root, 'node_modules/@openai/codex/bin/codex.js'),
      HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: '127.0.0.1,localhost',
    },
  })
  assert.ok(!readdirSync(temp).some(name => name.startsWith('abf-magpie-codex-')))
}

if (process.argv[2] === 'isolated') {
  assert.equal(process.env.CODEX_HOME, join(process.env.HOME, '.codex'))
  assert.equal(realpathSync(process.env.HOME), realpathSync(join(process.cwd(), '..', 'home')))
  if (process.argv[3] === 'signatures') await signatures()
  else if (process.argv[3] === 'refresh') await refresh()
  else await exercise()
} else {
  test('Magpie detects catalog changes with validated and bounded requests', t => isolated(t, 'signatures'))
  test('Magpie refresh preserves running turns, session IDs and supported effort choices', t => isolated(t, 'refresh'))
  test('Magpie overrides stale Codex catalogs, routes groups and restores only available models', t => isolated(t, 'acp'))
}
