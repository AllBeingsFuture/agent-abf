import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { once } from 'node:events'
import { access, mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { verifyBuild } from '../build/magpie/probe.js'
import { MagpieWeb } from '../build/magpie/web.js'

const revision = 'a'.repeat(40)
const codexPath = '/v1/codex/models?client_version=0.166.0'

// Replace just the launchers. Requests still reach two independent HTTP servers,
// so this also checks that the management cookie never reaches the gateway.
async function probe(t, scenario, expected) {
  const dir = await mkdtemp(join(tmpdir(), 'abf-magpie-fixture-'))
  const file = join(dir, 'magpie.app', 'Contents', 'MacOS', 'magpie')
  const abort = new AbortController()
  const key = 'x'.repeat(32)
  const calls = []
  let versionEnv
  let pid = scenario === 'external service' ? undefined : process.pid
  const gateway = createServer((req, res) => {
    calls.push(req.url)
    assert.equal(req.headers.cookie, undefined)
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/') return res.end(JSON.stringify({
      name: scenario === 'wrong gateway' ? 'other' : 'magpie', serves: 'web',
      version: scenario === 'wrong version' ? 'old' : 'abf-' + revision,
      pid: scenario === 'wrong process' ? process.pid + 1 : process.pid,
    }))
    if (req.url === '/v1/models') return res.end(JSON.stringify({
      object: 'list', data: scenario === 'invalid model' ? [{}] : [],
    }))
    assert.equal(req.url, codexPath)
    if (scenario === 'cancel') return abort.abort()
    if (scenario === 'exited') pid = undefined
    if (scenario === 'missing catalog') return res.writeHead(404).end(key)
    if (scenario === 'invalid catalog') return res.end(JSON.stringify({ models: null }))
    if (scenario === 'invalid slug') return res.end(JSON.stringify({ models: [{ slug: ' ' }] }))
    res.end(JSON.stringify({ models: scenario === 'populated' ? [{ slug: 'group/example' }] : [] }))
  })
  const page = createServer((req, res) => {
    assert.equal(req.url, '/')
    const signed = req.headers.cookie === 'magpie_web_' + page.address().port + '=' + key
    calls.push(signed ? 'signed' : 'anonymous')
    if (!signed && scenario !== 'no auth') return res.writeHead(401).end()
    if (scenario === 'redirect') return res.writeHead(302, {
      Location: 'http://127.0.0.1:' + gateway.address().port + '/',
    }).end()
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(scenario === 'invalid page' ? key : '<html><title>magpie</title></html>')
  })
  t.after(async () => {
    for (const server of [page, gateway]) {
      server.closeAllConnections()
      server.close()
    }
    await rm(dir, { recursive: true, force: true })
  })
  t.mock.method(childProcess, 'execFile', (binary, args, { cwd, env }, callback) => {
    assert.equal(binary, file)
    assert.deepEqual(args, ['--version'])
    assert.equal(dirname(env.HOME), tmpdir())
    assert.equal(cwd, env.HOME)
    assert.equal(env.TMPDIR, env.HOME)
    assert.equal(env.XDG_CONFIG_HOME, join(env.HOME, '.config'))
    assert.equal(env.MAGPIE_TEST_SANDBOX, env.HOME)
    for (const field of ['DO_NOT_TRACK', 'MAGPIE_NO_ACCOUNTS', 'MAGPIE_NO_KEYCHAIN']) assert.equal(env[field], '1')
    assert.match(env.MAGPIE_ADDR, /^127\.0\.0\.1:\d+$/)
    assert.notEqual(env.MAGPIE_ADDR, '127.0.0.1:3425')
    versionEnv = env
    if (scenario === 'cli error') return callback(Error(key))
    callback(null, scenario === 'wrong cli version' ? 'magpie old' : 'magpie abf-' + revision + '\n')
  })
  t.mock.method(MagpieWeb.prototype, 'start', async function (app, env) {
    assert.equal(env, versionEnv)
    assert.equal(app.config, join(env.HOME, '.config', 'magpie'))
    const listen = () => gateway.listen(Number(env.MAGPIE_ADDR.split(':')[1]), '127.0.0.1')
    if (scenario === 'slow gateway') {
      const timer = setTimeout(listen, 120)
      t.after(() => clearTimeout(timer))
    } else await once(listen(), 'listening')
    await once(page.listen(0, '127.0.0.1'), 'listening')
    Object.defineProperties(this, {
      url: { value: 'http://127.0.0.1:' + page.address().port + '/?k=' + key },
      pid: { get: () => pid },
    })
  })
  const stop = t.mock.method(MagpieWeb.prototype, 'stop')
  const check = verifyBuild(file, revision, abort.signal)
  if (expected) await assert.rejects(check, error => expected.test(error.message) && !error.message.includes(key))
  else await check
  assert.equal(stop.mock.callCount(), 1)
  await assert.rejects(access(versionEnv.HOME), { code: 'ENOENT' })
  assert.deepEqual(await readdir(dir), [])
  return calls
}

test('Magpie verifies isolated login, revision and empty model catalogs', async t => {
  assert.deepEqual(await probe(t, 'valid'), ['anonymous', 'signed', '/', '/v1/models', codexPath])
})
test('Magpie accepts Codex model entries with a non-empty slug', async t => {
  await probe(t, 'populated')
})
test('Magpie tolerates a late gateway listener', async t => {
  assert.deepEqual(await probe(t, 'slow gateway'), ['anonymous', 'signed', '/', '/v1/models', codexPath])
})
test('Magpie rejects a wrong gateway version on the first response', async t => {
  assert.deepEqual(await probe(t, 'wrong version', /网关身份和版本/), ['anonymous', 'signed', '/'])
})
test('Magpie rejects a wrong CLI version before starting its web server', async t => {
  assert.deepEqual(await probe(t, 'wrong cli version', /命令行版本/), [])
})
test('Magpie rejects a pre-existing service before making requests', async t => {
  assert.deepEqual(await probe(t, 'external service', /启动/), [])
})
test('Magpie never follows a management page redirect to a separate port', async t => {
  assert.deepEqual(await probe(t, 'redirect', /管理页认证/), ['anonymous', 'signed'])
})
for (const [scenario, reason] of [
  ['no auth', /管理页认证/], ['invalid page', /管理页认证/],
  ['wrong gateway', /网关身份和版本/], ['invalid model', /模型列表/], ['cli error', /命令行版本/],
  ['missing catalog', /Codex 模型目录/], ['invalid catalog', /Codex 模型目录/], ['invalid slug', /Codex 模型目录/],
  ['exited', /Codex 模型目录/], ['cancel', /aborted/i],
  ...(process.platform === 'win32' ? [] : [['wrong process', /网关身份和版本/]]),
]) test('Magpie cleans up after ' + scenario, async t => { await probe(t, scenario, reason) })
