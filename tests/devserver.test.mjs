import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { closeDevServer, closeDevServers, devserver } from '../build/devserver.js'

function fixture(ctx, scripts) {
  const cwd = mkdtempSync(join(tmpdir(), 'abf-dev-'))
  mkdirSync(join(cwd, 'node_modules/.bin'), { recursive: true })
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts }))
  ctx.after(() => {
    closeDevServers()
    rmSync(cwd, { recursive: true, force: true })
  })
  return { id: cwd, cwd }
}

const state = task => devserver(task, { action: 'state' })
const start = task => devserver(task, { action: 'start', ...state(task).script })
async function until(check) {
  for (let i = 0; i < 160; i++) {
    if (await check()) return
    await delay(50)
  }
  assert.fail('Timed out waiting for server')
}

test('detects only supported scripts and refuses stale, overridden, or archived launches', ctx => {
  const t = fixture(ctx, { dev: 'vite --host 0.0.0.0', start: 'next dev --turbo' })
  const script = state(t).script
  assert.deepEqual(script, { script: 'start', command: 'next dev --turbo' })
  assert.throws(() => devserver(t, { action: 'start', ...script, command: 'vite' }))
  writeFileSync(join(t.cwd, 'package.json'), JSON.stringify({ scripts: { start: 'next dev && echo hello' } }))
  assert.equal(state(t).script, undefined)
  assert.throws(() => devserver(t, { action: 'start', ...script }))
  assert.throws(() => state({ ...t, archived: true }))
  assert.throws(() => devserver(t, { action: 'bogus' }))
})

test('two real Vite workspaces run separately and release their ports on stop and cleanup', async ctx => {
  const a = fixture(ctx, { dev: 'vite', predev: 'touch unsafe' })
  const b = fixture(ctx, { start: 'vite serve' })
  for (const [t, label] of [[a, 'first'], [b, 'second']]) {
    if (process.platform === 'win32') symlinkSync(resolve('node_modules/vite'), join(t.cwd, 'node_modules/vite'), 'junction')
    else symlinkSync(resolve('node_modules/.bin/vite'), join(t.cwd, 'node_modules/.bin/vite'))
    writeFileSync(join(t.cwd, 'index.html'), '<p>' + label + '</p>')
    assert.equal(state(t).starting, undefined)
    assert.equal(start(t).starting, true)
    assert.throws(() => start(t))
  }
  await until(() => !state(a).starting && !state(b).starting)
  const urls = [a, b].map(t => {
    const status = state(t)
    assert.equal(status.error, undefined)
    assert.match(status.url, /^http:\/\/127\.0\.0\.1:\d+$/)
    return status.url
  })
  assert.notEqual(...urls)
  assert.match(await (await fetch(urls[0])).text(), /first/)
  assert.equal(existsSync(join(a.cwd, 'unsafe')), false)
  assert.equal(devserver(a, { action: 'stop' }).url, undefined)
  assert.match(await (await fetch(urls[1])).text(), /second/)
  closeDevServers()
  for (const url of urls) await until(() => fetch(url).then(() => false, () => true))
})

test('cleanup during allocation cancels the launch, missing dependencies can be retried', async ctx => {
  const t = fixture(ctx, { dev: 'vite' })
  start(t)
  closeDevServer(t.id)
  await delay(100)
  assert.equal(state(t).error, undefined)
  assert.equal(state(t).starting, undefined)
  start(t)
  await until(() => !!state(t).error)
  assert.match(state(t).error, /依赖/)
  assert.equal(start(t).starting, true)
})

test('Next CLI receives explicit loopback hostname and port without a shell', async ctx => {
  const task = fixture(ctx, { dev: 'next dev --turbopack' })
  const bin = join(task.cwd, 'node_modules', process.platform === 'win32' ? 'next/dist/bin' : '.bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'next'), `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args.slice(0, 5).join(' ') !== 'dev --turbopack --hostname 127.0.0.1 --port') process.exit(1)
require('node:http').createServer((req, res) => res.end('ok')).listen(Number(args[5]), args[3])
`, { mode: 0o755 })
  start(task)
  await until(() => !state(task).starting)
  const { url, error } = state(task)
  assert.equal(error, undefined)
  assert.equal(await (await fetch(url)).text(), 'ok')
  closeDevServer(task.id)
  await until(() => fetch(url).then(() => false, () => true))
})
