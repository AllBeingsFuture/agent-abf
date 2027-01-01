import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { goToolchain } from '../build/magpie/toolchain.js'

const windows = process.platform === 'win32'
const os = windows ? 'windows' : process.platform
const arch = process.arch === 'x64' ? 'amd64' : process.arch
const catalog = 'https://go.dev/dl/?mode=json'
const downloads = 'https://dl.google.com/go/'
// Far-future numbers keep the machine's own Go out of download tests.
const minimum = '123.26.10'
const selected = '123.26.12'

function release(v, bytes) {
  const version = 'go' + v
  const filename = version + '.' + os + '-' + arch + (windows ? '.zip' : '.tar.gz')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const file = { filename, version, os, arch, sha256, size: bytes.length, kind: 'archive', url: 'https://untrusted.invalid' }
  return { version, stable: true, files: [file] }
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'abf-go-'))
  const cache = join(dir, 'toolchain')
  const oldPath = process.env.PATH
  process.env.PATH = [join(dir, 'system', 'bin'), dirname(process.execPath)].join(delimiter)
  t.after(async () => {
    if (oldPath === undefined) delete process.env.PATH
    else process.env.PATH = oldPath
    await rm(dir, { recursive: true, force: true })
  })
  const env = { dir, cache, calls: [], manifest: [], bytes: Buffer.from('archive fixture') }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    env.calls.push(url)
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    assert.ok(options.signal instanceof AbortSignal)
    if (url === catalog) return Response.json(env.manifest)
    assert.ok(url.startsWith(downloads))
    return new Response(env.bytes)
  })
  env.run = (required = minimum, signal = new AbortController().signal, progress = () => {}) => goToolchain(dir, required, signal, progress)
  return env
}

async function fakeCompiler(root, version) {
  const file = join(root, 'bin', 'go')
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, [
    '#!/usr/bin/env node',
    "if (process.argv[2] !== 'version' || process.env.GOTOOLCHAIN !== 'local' || process.env.GOENV !== 'off' || process.env.GOWORK !== 'off') process.exit(1)",
    "console.log('go version go" + version + " " + os + '/' + arch + "')",
  ].join('\n'), { mode: 0o700 })
  return realpath(file)
}

async function archive(dir, version) {
  await fakeCompiler(join(dir, 'go'), version)
  const path = join(dir, 'fixture.tar.gz')
  await promisify(execFile)(existsSync('/usr/bin/tar') ? '/usr/bin/tar' : '/bin/tar', ['-czf', path, '-C', dir, 'go'], {
    env: { PATH: '/usr/bin:/bin' },
  })
  return readFile(path)
}

test('Go uses a sufficient system compiler before the cache and ignores an older patch or preview', { skip: windows }, async t => {
  const env = await fixture(t)
  const system = await fakeCompiler(join(env.dir, 'system'), minimum)
  const cached = await fakeCompiler(join(env.cache, 'go' + selected), selected)
  assert.equal(await env.run(), system)
  for (const older of ['123.26.9', '123.27rc1']) {
    await fakeCompiler(join(env.dir, 'system'), older)
    assert.equal(await env.run(), cached)
  }
  assert.deepEqual(env.calls, [])
})

test('Go installs the newest compatible patch, prunes obsolete versions and reuses the verified cache', { skip: windows }, async t => {
  const env = await fixture(t)
  env.bytes = await archive(env.dir, selected)
  const chosen = release(selected, env.bytes)
  env.manifest = [release('123.27.1', env.bytes), release('123.26.11', env.bytes), chosen,
    { ...release('123.26.13', env.bytes), stable: false }]
  for (const name of ['go123.25.2', 'go123.26.3', 'unrelated']) await mkdir(join(env.cache, name), { recursive: true })
  const progress = []
  const file = await env.run(undefined, undefined, (...values) => progress.push(values))
  assert.equal(file, await realpath(join(env.cache, chosen.version, 'bin', 'go')))
  assert.deepEqual(progress.at(-1), [env.bytes.length, env.bytes.length])
  assert.equal(await env.run(), file)
  assert.deepEqual(env.calls, [catalog, downloads + chosen.files[0].filename])
  assert.deepEqual((await readdir(env.cache)).sort(), ['go123.26.12', 'go123.26.3', 'unrelated'])
})

test('Go falls back to a newer minor and refuses a different extracted compiler version', { skip: windows }, async t => {
  const env = await fixture(t)
  env.bytes = await archive(env.dir, selected)
  const candidate = release('123.27.5', env.bytes)
  env.manifest = [release('123.26.9', env.bytes), candidate]
  await assert.rejects(env.run(), /版本校验失败/)
  assert.deepEqual(env.calls, [catalog, downloads + candidate.files[0].filename])
  assert.deepEqual(await readdir(env.cache), [])
})

test('Go repairs a cached compiler pointing outside the private install without touching the target', { skip: windows }, async t => {
  const env = await fixture(t)
  const external = await fakeCompiler(join(env.dir, 'external'), selected)
  const bin = join(env.cache, 'go' + selected, 'bin')
  await mkdir(bin, { recursive: true })
  await symlink(external, join(bin, 'go'))
  env.bytes = await archive(env.dir, selected)
  env.manifest = [release(selected, env.bytes)]
  assert.equal(await env.run(), join(await realpath(bin), 'go'))
  assert.equal(env.calls.length, 2)
  assert.ok(existsSync(external))
})

test('Go rejects invalid versions, unsafe file names, excessive sizes, malformed hashes and foreign builds', async t => {
  const env = await fixture(t)
  await assert.rejects(env.run('../go'), /go.mod/)
  await assert.rejects(env.run(undefined, AbortSignal.abort()), { name: 'AbortError' })
  assert.deepEqual(env.calls, [])
  const candidate = release(selected, env.bytes)
  env.manifest = [{ ...candidate, files: [
    { filename: '../unsafe' }, { size: 900 * 1024 * 1024 }, { sha256: 'invalid' }, { arch: 'other' }, { kind: 'installer' },
  ].map(change => ({ ...candidate.files[0], ...change })) }]
  await assert.rejects(env.run(), /兼容稳定版/)
  assert.deepEqual(env.calls, [catalog])
})

test('Go discards modified, incomplete, oversized and cancelled downloads before extraction', async t => {
  const env = await fixture(t)
  const original = env.bytes
  env.manifest = [release(selected, original)]
  for (env.bytes of [Buffer.alloc(original.length), original.subarray(1), Buffer.concat([original, original])]) {
    await assert.rejects(env.run(), /校验失败|过大/)
    assert.deepEqual(await readdir(env.cache), [])
  }
  env.bytes = original
  const controller = new AbortController()
  await assert.rejects(env.run(minimum, controller.signal, () => controller.abort()), { name: 'AbortError' })
  assert.deepEqual(await readdir(env.cache), [])
})
