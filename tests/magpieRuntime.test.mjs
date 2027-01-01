import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import test from 'node:test'
import { macPath } from '../build/discovery.js'
import { MagpieRuntime } from '../build/magpie/runtime.js'
import { removeOffline } from './offline.mjs'

// The fixtures are POSIX executables, not Windows job binaries.
const posix = process.platform === 'win32' ? test.skip : test
const current = 'a'.repeat(40), previous = 'b'.repeat(40)
const pageKey = 'p'.repeat(32), localKey = 'local-' + 'x'.repeat(32)
const json = path => JSON.parse(readFileSync(path, 'utf8'))

async function fixture(t, options = {}) {
  const { external = false, wrongServiceAt, wrongProof, port, key = localKey, holdGit = false } = options
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'abf-magpie-runtime-')))
  const dir = join(home, 'integration'), file = join(dir, 'integration.json')
  const config = join(home, '.config', 'magpie')
  const runtimes = [], channels = [], calls = []
  const secret = randomBytes(32), foreign = randomBytes(32), challenges = new Set()
  const state = { inUse: false, editing: false, requests: 0, closed: 0, wrongProof }
  const gateway = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1')
    calls.push(pathname)
    if (req.url === '/git') {
      if (!holdGit) res.end(previous + ' refs/heads/main')
      return // Otherwise leave the fake ls-remote open until cancellation.
    }
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/magpie/concurrency') {
      assert.equal(req.headers.authorization, 'Bearer ' + localKey)
      return res.end(JSON.stringify({ object: 'concurrency', requests: state.requests, waiting: 0, tools: 0 }))
    }
    assert.equal(pathname, '/')
    assert.equal(req.method, 'GET')
    assert.deepEqual([...searchParams.keys()], ['self'])
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers['x-api-key'], undefined)
    assert.equal(req.headers.cookie, undefined)
    const nonce = searchParams.get('self')
    assert.ok(nonce && nonce.length <= 128)
    assert.equal(challenges.has(nonce), false)
    // Like Magpie's selfproof.go, create the profile secret on the first challenge.
    if (!challenges.size)
      writeFileSync(join(config, 'self-secret'), secret.toString('hex') + '\n', { mode: 0o600 })
    challenges.add(nonce)
    const info = json(join(home, 'gateway.json'))
    info.self = createHmac('sha256', state.wrongProof ? foreign : secret).update(nonce).digest('hex')
    if (info.version === 'abf-' + wrongServiceAt) info.name = 'other'
    res.end(JSON.stringify(info))
  })
  t.after(async () => {
    for (const runtime of runtimes) runtime.shutdown()
    gateway.closeAllConnections()
    gateway.close()
    await removeOffline(home)
  })
  const environment = {
    HOME: home, XDG_CONFIG_HOME: join(home, '.config'), PATH: home,
    NVM_DIR: join(home, '.nvm'), FNM_DIR: join(home, '.fnm'), VOLTA_HOME: join(home, '.volta'),
  }
  for (const [name, value] of Object.entries(environment)) {
    const old = process.env[name]
    process.env[name] = value
    t.after(() => {
      if (old === undefined) delete process.env[name]
      else process.env[name] = old
    })
  }
  assert.equal(homedir(), home)
  assert.equal(macPath().split(delimiter)[0], home)
  await once(gateway.listen(0, '127.0.0.1'), 'listening')
  const origin = 'http://127.0.0.1:' + gateway.address().port
  mkdirSync(config, { recursive: true })
  writeFileSync(join(config, 'settings.json'), JSON.stringify({
    port: port ?? gateway.address().port, localKey: key !== null,
  }))
  if (key) writeFileSync(join(config, 'local-key'), key + '\n')
  symlinkSync(process.execPath, join(home, 'node'))
  writeFileSync(join(home, 'git'), `#!/usr/bin/env node
if (process.argv[2] !== 'ls-remote') process.exit(1)
require('node:http').get('${origin}/git', response => response.pipe(process.stdout))
`, { mode: 0o700 })
  for (const revision of [current, previous]) {
    const version = join(dir, 'versions', revision)
    mkdirSync(version, { recursive: true })
    writeFileSync(join(version, 'magpie'), `#!/usr/bin/env node
const version = 'abf-${revision}'
if (process.argv[2] === '--version') console.log('magpie ' + version)
else if (process.argv.slice(2).join(' ') === 'web --no-open --addr 127.0.0.1:0') {
  require('node:fs').writeFileSync(process.env.HOME + '/gateway.json', JSON.stringify({
    name: 'magpie', version, pid: process.pid, serves: 'web',
  }))
  if (${external}) console.log('the magpie service serves this page: ${origin}/?k=${pageKey}')
  else {
    const web = require('node:http').createServer()
    web.listen(0, '127.0.0.1', () => {
      console.log('magpie web on http://127.0.0.1:' + web.address().port + '/?k=${pageKey}')
    })
    setTimeout(() => process.exit(1), 30000).unref()
  }
} else process.exit(1)
`, { mode: 0o700 })
  }
  writeFileSync(file, JSON.stringify({ revision: current, previous }))
  function create() {
    const runtime = new MagpieRuntime(dir, {
      channel: value => channels.push(value), closeView: () => state.closed++,
      inUse: () => state.inUse, editing: () => state.editing,
    })
    runtimes.push(runtime)
    assert.equal(runtime.status().source, 'managed')
    assert.equal(runtime.folder, config)
    return runtime
  }
  return { runtime: create(), create, state, calls, channels, gateway, origin, file }
}

posix('Magpie connects once, keeps credentials out of status, then detaches the channel and view', async t => {
  const { runtime, channels, calls, origin, state } = await fixture(t)
  assert.equal(runtime.status().connected, false)
  const status = await runtime.command('start')
  assert.equal(status.connected, true)
  assert.equal(status.gateway, origin)
  assert.equal(status.external, false)
  assert.equal(status.version, current.slice(0, 8))
  assert.equal(status.gatewayVersion, status.version)
  assert.ok(runtime.link.endsWith('/?k=' + pageKey))
  assert.deepEqual(await runtime.command('status'), status)
  for (const secret of [pageKey, localKey]) assert.ok(!JSON.stringify(status).includes(secret))
  await runtime.command('start')
  assert.deepEqual(calls, ['/'])
  assert.equal(channels.length, 1)
  const { validate, ...channel } = channels[0]
  assert.deepEqual(channel, { id: 'magpie', name: 'Magpie', baseUrl: origin + '/v1', apiKey: localKey })
  await validate()
  const closed = state.closed
  const stopped = await runtime.command('stop')
  assert.equal(stopped.connected, false)
  assert.equal(stopped.gateway, undefined)
  assert.equal(runtime.link, undefined)
  assert.ok(state.closed > closed)
  assert.equal(channels.length, 2)
  assert.equal(channels.at(-1), undefined)
  await assert.rejects(validate())
})

posix('Magpie waits for a new profile to create its required local key before registering the channel', async t => {
  const { runtime, gateway, channels, origin } = await fixture(t, { key: '' })
  gateway.once('request', () => {
    const timer = setTimeout(() => writeFileSync(join(runtime.folder, 'local-key'), localKey), 150)
    t.after(() => clearTimeout(timer))
  })
  const status = await runtime.command('start')
  assert.equal(status.gateway, origin)
  assert.deepEqual(channels.map(c => c.apiKey), [localKey])
})

posix('Magpie revalidates the gateway profile before the channel is used', async t => {
  const { runtime, channels, state, calls } = await fixture(t)
  await runtime.command('start')
  state.wrongProof = true
  await assert.rejects(channels[0].validate())
  assert.deepEqual(calls, ['/', '/'])
})

posix('Magpie honors the saved auto-start preference across restarts', async t => {
  const { runtime, create, channels, file } = await fixture(t)
  await runtime.startup()
  assert.equal(channels.length, 0)
  await runtime.command('autoStart', true)
  runtime.shutdown()
  const next = create()
  await next.startup()
  assert.equal(next.status().connected, true)
  assert.equal(channels.at(-1).apiKey, localKey)
  await next.command('autoStart', false)
  assert.equal(json(file).autoStart, false)
  for (const secret of [pageKey, localKey]) assert.ok(!readFileSync(file, 'utf8').includes(secret))
})

posix('Magpie detaches from an existing service without stopping it', async t => {
  const { runtime, origin, channels, gateway } = await fixture(t, { external: true, key: null })
  const connected = await runtime.command('start')
  assert.equal(connected.external, true)
  assert.equal(connected.gateway, origin)
  assert.equal(channels.length, 1)
  assert.equal(channels[0].apiKey, 'magpie-abf')
  await runtime.command('stop')
  assert.equal(channels.at(-1), undefined)
  assert.equal(gateway.listening, true)
  assert.equal((await runtime.command('start')).external, true)
})

for (const [reason, options] of [
  ['a different service on the configured port', { wrongServiceAt: current }],
  ['a Magpie instance with the wrong profile proof', { wrongProof: true }],
  ['an invalid port', { port: 65536 }],
  ['a missing required local key', { key: '' }],
]) posix('Magpie keeps the management view but withholds the channel for ' + reason, async t => {
  const { runtime, channels, calls } = await fixture(t, options)
  const status = await runtime.command('start')
  assert.equal(status.connected, true)
  assert.ok(status.gatewayError)
  assert.equal(status.gateway, undefined)
  assert.deepEqual(channels, [])
  assert.deepEqual(calls, options.port ? [] : ['/'])
})

posix('Magpie protects active tasks, then rolls back atomically and turns off automatic upgrades', async t => {
  const { runtime, state, file, channels } = await fixture(t)
  await runtime.command('start')
  await runtime.command('automatic', true)
  const link = runtime.link
  state.inUse = true
  assert.match((await runtime.command('stop')).error, /正在使用/)
  assert.match((await runtime.command('rollback')).updateError, /正在使用/)
  assert.equal(json(file).revision, current)
  assert.equal(runtime.link, link)
  assert.equal(channels.length, 1)
  state.inUse = false
  const status = await runtime.command('rollback')
  assert.equal(status.updateError, undefined)
  assert.equal(status.revision, previous)
  assert.equal(status.previous, current)
  assert.equal(status.gatewayVersion, previous.slice(0, 8))
  assert.equal(status.automatic, false)
  assert.equal(json(file).revision, previous)
  assert.equal(json(file).previous, current)
  assert.equal(json(file).automatic, false)
})

posix('Magpie restores a working gateway when the rollback candidate is unhealthy', async t => {
  const { runtime, channels, file } = await fixture(t, { wrongServiceAt: previous })
  await runtime.command('start')
  const original = json(file)
  const status = await runtime.command('rollback')
  assert.ok(status.updateError)
  assert.equal(status.connected, true)
  assert.equal(status.revision, current)
  assert.equal(status.gatewayVersion, current.slice(0, 8))
  assert.deepEqual(json(file), original)
  assert.equal(channels.at(-1).apiKey, localKey)
})

posix('Magpie keeps its deferred automatic update after a manual retry finds a busy gateway', async t => {
  const { runtime, state, calls, file, channels } = await fixture(t)
  await runtime.command('start')
  const link = runtime.link
  assert.ok(link)
  state.requests = 1
  // Advance only the scheduler. Subprocesses, HTTP and cancellation stay real.
  t.mock.timers.enable({ apis: ['setInterval'] })
  await runtime.command('automatic', true)
  await runtime.startup()
  const settled = () => t.waitFor(() => assert.equal(runtime.status().busy, undefined), { timeout: 15000 })
  await settled()
  assert.equal(runtime.status().updateError, undefined)
  assert.equal(runtime.status().deferred, true)
  const manual = await runtime.command('sync')
  assert.match(manual.updateError, /正在使用/)
  assert.equal(manual.latest, previous)
  assert.equal(manual.revision, current)
  assert.equal(manual.deferred, true)
  assert.equal(json(file).revision, current)
  assert.equal(runtime.link, link)
  assert.equal(channels.length, 1)
  assert.ok(calls.filter(path => path === '/v1/magpie/concurrency').length >= 2)
  const checks = () => calls.filter(path => path === '/git').length
  const before = checks()
  assert.ok(before > 0)
  state.requests = 0
  t.mock.timers.tick(60_000)
  await settled()
  const updated = runtime.status()
  assert.equal(updated.updateError, undefined)
  assert.equal(updated.deferred, false)
  assert.equal(checks(), before)
  assert.equal(updated.revision, previous)
  assert.equal(updated.previous, current)
  assert.equal(updated.gatewayVersion, previous.slice(0, 8))
})

posix('Magpie clears a pending update when automatic upgrades are disabled while editing', async t => {
  const { runtime, state } = await fixture(t)
  state.editing = true
  await runtime.command('automatic', true)
  await runtime.startup()
  await t.waitFor(() => assert.equal(runtime.status().busy, undefined), { timeout: 15000 })
  assert.equal(runtime.status().deferred, true)
  const disabled = await runtime.command('automatic', false)
  assert.equal(disabled.deferred, false)
  assert.equal(disabled.automatic, false)
  assert.equal(disabled.revision, current)
})

posix('Magpie cancels an in-flight update check and releases the operation lock', async t => {
  const { runtime, gateway, file } = await fixture(t, { holdGit: true })
  const ready = once(gateway, 'request', { signal: AbortSignal.timeout(15000) })
  const check = runtime.command('check')
  const [request] = await ready
  assert.equal(request.url, '/git')
  assert.equal((await runtime.command('status')).busy, 'check')
  await assert.rejects(runtime.command('start'), /其他操作/)
  await runtime.command('cancel')
  const result = await check
  assert.equal(result.busy, undefined)
  assert.equal(result.updateError, undefined)
  assert.equal(json(file).checkedAt, undefined)
  assert.equal((await runtime.command('autoStart', true)).autoStart, true)
})
