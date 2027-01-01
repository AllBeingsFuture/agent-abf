import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { MagpieClaude, magpieClaudeCatalogSignature } from '../build/magpie/claude.js'

const script = fileURLToPath(import.meta.url), root = dirname(dirname(script))
const model = 'ComplexHub/DeepSeek.V4:free', group = 'group/日常-编码'
const native = 'fixture/claude-sonnet-4-5', variant = 'Fixture/Claude-Sonnet-4-5'

function answer(res, body) {
  const message = { id: 'msg_' + randomUUID(), model: body.model, role: 'assistant', type: 'message',
    content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 8, output_tokens: 0 } }
  if (!body.stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
    ...message, content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn',
  }))
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const event = (type, data = {}) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
  event('message_start', { message })
  event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'OK' } })
  event('content_block_stop', { index: 0 })
  event('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } })
  event('message_stop')
  res.end()
}

async function fixture(key = 'local-' + randomUUID()) {
  const state = { ids: [model, group], sent: [], validations: 0, requests: 0, unexpected: false }
  const server = createServer(async (req, res) => {
    if (++state.requests > state.validations || req.headers.authorization !== 'Bearer ' + key ||
        req.headers['x-api-key'] || req.headers['x-abf-magpie']) {
      state.unexpected = true
      return res.writeHead(403).end()
    }
    if (state.redirect) return res.writeHead(307, { location: '/refused' }).end(key)
    if (req.url === '/v1/models') {
      assert.equal(req.headers['anthropic-version'], undefined)
      return res.end(JSON.stringify({ data: state.ids.map(id => ({ id, display_name: key })) }))
    }
    if (!req.url.startsWith('/v1/messages')) return res.writeHead(404).end()
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    state.sent.push(body.model)
    if (req.url.startsWith('/v1/messages/count_tokens')) return res.end('{"input_tokens":8}')
    if (state.fail) return res.writeHead(401).end(key)
    if (state.echo) {
      res.write(key.slice(0, 6))
      setImmediate(() => res.end(key.slice(6)))
      return
    }
    answer(res, body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const channel = { id: 'magpie', name: 'Magpie', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    apiKey: key, async validate() { if (state.offline) throw Error(key); state.validations++ } }
  return { channel, state, close() { server.close(); server.closeAllConnections() } }
}

function isolatedDirectory(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'abf-magpie-claude-')))
  t.after(() => rm(dir, { force: true, recursive: true, maxRetries: 4 }))
  return dir
}

async function controls(t) {
  const { channel, state, close } = await fixture()
  t.after(close)
  const dir = isolatedDirectory(t), signal = new AbortController().signal
  const env = { CLAUDE_CODE_EXECUTABLE: '/ignored', CLAUDE_CODE_USE_VERTEX: '1', ANTHROPIC_API_KEY: channel.apiKey,
    CLAUDE_CODE_OAUTH_TOKEN: 'ignored', ANTHROPIC_CUSTOM_HEADERS: 'ignored', HTTPS_PROXY: 'ignored' }
  const route = new MagpieClaude(channel, dir, env)
  t.after(() => route.close())
  assert.equal(env.CLAUDE_CONFIG_DIR, dir)
  assert.equal(env.HOME, dir)
  assert.ok(!JSON.stringify(env).includes('ignored'))
  assert.throws(() => new MagpieClaude(channel, undefined, {}), /会话目录/)
  const signature = () => magpieClaudeCatalogSignature(channel, signal)
  const before = await signature()
  state.ids = [group, model, '', 'default', model, 'abc/' + channel.apiKey, 'invalid\nheader', null]
  assert.equal(await signature(), before)
  state.ids = [model]
  assert.notEqual(await signature(), before)
  await assert.rejects(route.prepare(signal, group), /已不可用/)
  await route.prepare(signal, group, true)
  assert.equal(route.model, model)
  const options = route.options({ hooks: { PostToolUse: [] } })
  assert.deepEqual(options.settings.hooks, { PostToolUse: [] })
  assert.deepEqual(options.settings.availableModels, [model])
  assert.deepEqual(options.settingSources, [])
  assert.ok(!JSON.stringify([env, route.auth, options]).includes(channel.apiKey))
  state.redirect = true
  await assert.rejects(signature(), /无法读取/)
  state.redirect = false
  state.offline = true
  await assert.rejects(signature(), e => !e.message.includes(channel.apiKey))
  assert.equal(state.unexpected, false)
}

async function protect(t) {
  for (const key of ['magpie-abf', 'local-' + randomUUID()]) {
    const { channel, state, close } = await fixture(key)
    t.after(close)
    const route = new MagpieClaude(channel, isolatedDirectory(t), {})
    t.after(() => route.close())
    const selected = key === 'magpie-abf' ? native + '[1m]' : model
    state.ids.push(native, native + '[1m]')
    await route.prepare(new AbortController().signal, selected)
    const { baseUrl, headers } = route.auth._meta.gateway
    const post = (path, id = selected, auth = headers) => fetch(baseUrl + path, {
      method: 'POST', headers: { ...auth, 'x-api-key': 'ignored', authorization: 'ignored' },
      body: JSON.stringify({ model: id, text: 'magpie-abf' }),
    })
    assert.equal((await post('/v1/messages', model, {})).status, 403)
    assert.equal((await post('/admin')).status, 403)
    assert.equal((await post('/v1/messages?key=unexpected')).status, 403)
    assert.equal((await post('/v1/messages', group)).status, 400)
    assert.equal((await post('/v1/messages', 'opus')).status, 400)
    // The SDK may drop [1m]. Even a listed base ID must not replace it.
    assert.equal((await post('/v1/messages', native)).status, 400)
    assert.equal(state.sent.length, 0)
    assert.equal((await post('/v1/messages/count_tokens')).status, 200)
    assert.deepEqual(state.sent, [selected])
    state.fail = true
    const failure = await post('/v1/messages')
    assert.equal(failure.status, 401)
    assert.equal(await failure.text(), '')
    state.fail = false
    state.redirect = true
    assert.equal((await post('/v1/messages')).status, 502)
    state.redirect = false
    state.echo = true
    const read = async () => (await post('/v1/messages')).text()
    if (key === 'magpie-abf') assert.equal(await read(), key)
    else await assert.rejects(read())
    state.offline = true
    assert.equal((await post('/v1/messages')).status, 502)
    assert.equal(state.unexpected, false)
  }
}

async function exercise() {
  const { Link } = await import('../build/acp.js')
  const { Engine } = await import('../build/engine.js')
  const { pendingStops } = await import('../build/children.js')
  const { channel, state, close } = await fixture()
  const engine = new Engine(process.cwd(), root, process.execPath, () => {})
  engine.pump = () => {}
  engine.state.memPalace.enabled = false
  try {
    state.ids = [model, native, variant, native + '[1m]', group]
    engine.setMagpieChannel(channel)
    const id = await engine.command('chat', { agent: 'claude', claudeChannel: 'magpie', text: 'Reply OK.' }, true)
    const task = engine.task(id)
    assert.equal(task.workflow.claudeChannel, 'magpie')
    await engine.refreshMagpie()
    await engine.run(task)
    assert.ok(task.session, task.error)
    const session = task.session
    const link = engine.links.get(id)
    assert.ok(!link.child.spawnargs.join(' ').includes(channel.apiKey))
    assert.deepEqual(task.models.map(m => m.id), state.ids)
    assert.equal(task.model, model)
    // Setting the existing abf title suppresses the extra title-generation request.
    assert.deepEqual(state.sent, [model])
    assert.equal(task.messages.at(-1).text, 'OK')
    await engine.command('model', { id, model: variant }, true)
    engine.release(id)
    await pendingStops()
    await engine.command('send', { id, text: 'Reply OK with this exact model.' }, true)
    await engine.run(task)
    assert.equal(task.session, session, task.error)
    assert.equal(task.model, variant, task.error)
    assert.equal(state.sent.at(-1), variant, task.error)
    assert.equal(task.messages.at(-1).text, 'OK')
    await engine.command('model', { id, model: group }, true)
    assert.equal(task.model, group)
    assert.equal(engine.state.chatModelDefaults?.claude, undefined)
    engine.release(id)
    await pendingStops()
    await engine.command('send', { id, text: 'Reply OK again.' }, true)
    await engine.run(task)
    assert.equal(task.session, session, task.error)
    assert.equal(task.model, group, task.error)
    assert.equal(state.sent.at(-1), group, task.error)
    assert.equal(task.messages.at(-1).text, 'OK')
    state.ids = [model]
    const count = state.sent.length
    await assert.rejects(engine.links.get(id).send('Do not send.'), /已不可用/)
    await engine.refreshMagpie()
    assert.equal(task.models, undefined)
    await assert.rejects(engine.connect(task, true), /已不可用/)
    assert.equal(state.sent.length, count)
    await engine.command('loadControls', { id }, true)
    assert.equal(task.model, model)
    assert.equal(task.session, session)
    assert.equal(state.unexpected, false)
    assert.ok(!JSON.stringify(engine.state).includes(channel.apiKey))
    assert.ok(!link.diagnostic.includes(channel.apiKey))

    const project = join(process.cwd(), 'workspace')
    mkdirSync(join(project, '.claude'), { recursive: true })
    const settings = JSON.stringify({ model: 'wrong/model', env: {
      ANTHROPIC_MODEL: 'wrong/model', ANTHROPIC_API_KEY: 'ignored', CLAUDE_CODE_USE_BEDROCK: '1',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
    } })
    const file = join(project, '.claude/settings.json')
    writeFileSync(file, settings)
    // Without an exact ACP allowlist a single native-looking ID can collapse
    // to the built-in picker, making the whole directory unavailable.
    state.ids = [native]
    const team = new Link({ id: 'claude', name: 'Claude Code' }, project, root, process.execPath, {
      magpieHome: join(process.cwd(), 'magpie/claude'),
      team: async () => { throw Error('No team action expected') }, update() {},
    }, 'workspace-write', { enabled: true, preset: 'latest' }, channel, randomUUID())
    try {
      // Keep this test's private bridge inside the sandbox, away from real team endpoints.
      team.team.endpoint = join(process.env.TMPDIR, 'team.sock')
      await team.init()
      const dispatch = team.conn.agent.request.bind(team.conn.agent)
      team.conn.agent.request = (method, params) => {
        if (method === 'session/new') {
          const options = params._meta.claudeCode.options
          assert.deepEqual(params.mcpServers.map(server => server.name), ['live_compact', 'abf_team'])
          assert.ok(options.disallowedTools.includes('Agent'))
          assert.ok(options.allowedTools.includes('mcp__abf_team__*'))
          assert.ok(options.settings.hooks.PostToolUse.length)
        }
        return dispatch(method, params)
      }
      const info = await team.start(project)
      assert.equal(info.model, native)
      assert.deepEqual(info.models.map(m => m.id), [native])
      const permission = info.controls.find(c => c.kind === 'mode')
      assert.ok(permission.options.some(o => o.id === 'plan'))
      await team.setControl(permission, 'plan')
      const sent = state.sent.length
      await team.send('Reply OK.')
      assert.deepEqual(state.sent.slice(sent), [native])
      assert.equal(readFileSync(file, 'utf8'), settings)
    } finally { team.close() }
  } finally {
    engine.shutdown()
    engine.db.close()
    close()
    await pendingStops()
  }
}

// Only the bundled CLI and Node may execute. No Keychain service, external
// network, user files or configured proxy. The mock and per-task gateways
// bind ephemeral loopback ports. Never run the real SDK outside sandbox-exec.
async function isolatedACP(t) {
  const dir = isolatedDirectory(t), cwd = join(dir, 'project'), home = join(dir, 'home'), temp = join(dir, 'tmp')
  const config = join(home, '.claude')
  for (const path of [cwd, config, temp]) mkdirSync(path, { recursive: true })
  const sentinel = JSON.stringify({ env: { ANTHROPIC_MODEL: 'wrong/model', CLAUDE_CODE_USE_BEDROCK: '1' } })
  writeFileSync(join(config, 'settings.json'), sentinel)
  const modules = realpathSync(join(root, 'node_modules')), host = realpathSync(process.execPath)
  const cli = join(modules, '@anthropic-ai/claude-agent-sdk-darwin-' + process.arch, 'claude')
  const parents = new Set()
  for (const file of [script, root, host, dir, modules])
    for (let p = dirname(file); p !== '/'; p = dirname(p)) parents.add(p)
  const literal = path => '(literal ' + JSON.stringify(path) + ')'
  const subtree = path => '(subpath ' + JSON.stringify(path) + ')'
  const profile = [
    '(version 1)(deny default)(import "system.sb")(deny mach-lookup)(deny mach-register)',
    '(allow sysctl-read process-fork signal)',
    '(allow process-exec ' + [host, cli].map(literal).join(' ') + ')',
    '(allow file-read-metadata ' + [...parents].map(literal).join(' ') + ')',
    '(allow file-read* file-map-executable ' + [host, script, realpathSync(join(root, 'package.json'))].map(literal).join(' ') +
      [modules, join(root, 'node_modules'), join(root, 'build'), '/private/var/empty'].map(subtree).join(' ') + ')',
    '(allow file-read* file-write* ' + subtree(dir) + ')',
    '(allow network-bind network-inbound (local unix-socket ' + subtree(dir) + '))',
    '(allow network-outbound (remote unix-socket ' + subtree(dir) + '))',
    '(allow network-bind network-inbound (local ip "localhost:*"))',
    '(allow network-outbound (remote ip "localhost:*"))(deny network-outbound (remote ip "localhost:3425"))',
  ].join('\n')
  await promisify(execFile)('/usr/bin/sandbox-exec', ['-p', profile, host, script, 'isolated', dir], {
    cwd, timeout: 60000, env: {
      HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_TMPDIR: temp, TMPDIR: temp,
      PATH: dirname(host) + ':/usr/bin:/bin', CLAUDE_CODE_EXECUTABLE: '/invalid/claude',
      ANTHROPIC_API_KEY: 'fixture', CLAUDE_CODE_USE_VERTEX: '1', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
    },
  })
  assert.equal(readFileSync(join(config, 'settings.json'), 'utf8'), sentinel)
}

if (process.argv[2] === 'isolated') {
  assert.equal(process.env.HOME, join(process.argv[3], 'home'))
  assert.equal(process.env.CLAUDE_CONFIG_DIR, join(process.env.HOME, '.claude'))
  assert.equal(process.cwd(), join(process.argv[3], 'project'))
  assert.throws(() => readFileSync('/bin/echo'), { code: 'EPERM' })
  await exercise()
} else {
  test('Claude Magpie isolates config and only recovers a missing model when refreshing controls', controls)
  test('Claude Magpie binds the key to authenticated model requests and refuses redirects', protect)
  test('Claude ACP routes exact native and group IDs, resumes and skips title requests in isolation',
    { skip: process.platform !== 'darwin' }, isolatedACP)
}
