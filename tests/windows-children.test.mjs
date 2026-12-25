import assert from 'node:assert/strict'
import { ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Link } from '../build/acp.js'
import { WorkspaceCommands } from '../build/automation.js'
import { pendingStops, stopGroup } from '../build/children.js'
import { closeDevServers, devserver } from '../build/devserver.js'
import { discover } from '../build/discovery.js'
import { removeOffline } from './offline.mjs'

async function until(check) {
  for (let n = 0; n < 150; n++) {
    if (await check()) return
    await delay(40)
  }
  assert.fail('Timed out: ' + check)
}

function alive(pid) {
  try { process.kill(pid, 0); return true } catch { return false }
}

// After both launchers exit a PID snapshot cannot reconstruct the chain.
// Test detached servers with and without open pipes, not just a mock kill.
if (process.platform === 'win32') for (const kind of ['workspace', 'workspace with pipes', 'preview', 'ACP'])
  test(`Windows ${kind} owns detached workers after two launchers exit`, async ctx => {
    const cwd = mkdtempSync(join(tmpdir(), 'abf job-'))
    const file = name => join(cwd, name)
    const entry = file(kind === 'preview' ? 'node_modules/vite/bin/vite.js'
      : kind === 'ACP' ? 'node_modules/@agentclientprotocol/codex-acp/dist/index.js' : 'launch.cjs')
    mkdirSync(dirname(entry), { recursive: true })
    const task = { id: cwd, cwd, phase: 'running', messages: [], workflow: { testCommand: 'node launch.cjs' } }
    const commands = new WorkspaceCommands()
    let link, worker, result
    ctx.after(async () => {
      commands.stop(task)
      closeDevServers()
      link?.close()
      if (worker && alive(worker)) process.kill(worker)
      await removeOffline(cwd)
    })
    writeFileSync(file('package.json'), JSON.stringify({ scripts: { dev: 'vite' } }))
    const stdio = kind === 'workspace with pipes' ? ['ignore', 'inherit', 'inherit'] : 'ignore'
    writeFileSync(entry, `
      const fs = require('node:fs')
      const port = process.argv.includes('--port') ? process.argv.at(-1) : '0'
      const middle = require('node:child_process').spawn(process.execPath, ['middle.cjs', port],
        { detached: true, windowsHide: true, stdio: ${JSON.stringify(stdio)} })
      middle.unref()
      fs.writeFileSync('pids', JSON.stringify([process.pid, middle.pid]))
      setInterval(() => { if (fs.existsSync('release')) process.exit(0) }, 20)`)
    writeFileSync(file('middle.cjs'), `
      require('node:child_process').spawn(process.execPath, ['worker.cjs', process.argv[2]],
        { detached: true, windowsHide: true, stdio: ${JSON.stringify(stdio)} }).unref()`)
    writeFileSync(file('worker.cjs'), `
      const server = require('node:http').createServer((req, res) => res.end('worker'))
      server.listen(+process.argv[2], '127.0.0.1', () => {
        require('node:fs').writeFileSync('ready', JSON.stringify([process.pid, server.address().port]))
      })
      setTimeout(() => process.exit(), 30000)`)
    if (kind === 'ACP') link = new Link({ id: 'codex' }, cwd, cwd, process.execPath, { update() {} })
    else if (kind === 'preview') devserver(task, { action: 'start', script: 'dev', command: 'vite' })
    else result = commands.run(task, () => {})
    await until(() => existsSync(file('ready')) && readFileSync(file('ready'), 'utf8').endsWith(']'))
    const [pid, port] = JSON.parse(readFileSync(file('ready')))
    worker = pid
    const [root, middle] = JSON.parse(readFileSync(file('pids')))
    const url = 'http://127.0.0.1:' + port
    const request = () => fetch(url, { headers: { Connection: 'close' } }).then(r => r.text())
    assert.equal(await request(), 'worker')
    if (kind === 'preview') await until(() => devserver(task, { action: 'state' }).url === url)
    writeFileSync(file('release'), '')
    await until(() => !alive(root) && !alive(middle))
    if (kind === 'preview') closeDevServers()
    else if (link) link.close()
    else {
      if (kind === 'workspace with pipes') {
        assert.equal(task.testRun.status, 'running')
        assert.equal(await request(), 'worker')
        commands.stop(task)
        assert.equal(await result, false)
        assert.equal(task.testRun.status, 'cancelled')
      } else assert.equal(await result, true)
    }
    await until(() => !alive(worker))
    await assert.rejects(request())
  })

if (process.platform === 'win32') test('workspace jobs keep batch files out of the no-shell command path', async ctx => {
  const cwd = mkdtempSync(join(tmpdir(), 'abf command-'))
  ctx.after(() => removeOffline(cwd))
  for (const file of ['test.cmd', 'test.BAT']) {
    writeFileSync(join(cwd, file), '@echo ran > marker')
    const task = { id: cwd, cwd, phase: 'running', messages: [], workflow: { testCommand: file } }
    assert.equal(await new WorkspaceCommands().run(task, () => {}), false)
    assert.match(task.testRun.output, /EINVAL/)
    assert.equal(existsSync(join(cwd, 'marker')), false)
  }
})

function mockWindows(ctx) {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'win32' })
  ctx.after(() => Object.defineProperty(process, 'platform', original))
}

for (const sent of [true, false])
  test(`Windows job cleanup reports and bounds a ${sent ? 'timeout' : 'failed termination'}`, async ctx => {
    mockWindows(ctx)
    const warn = ctx.mock.method(console, 'warn', () => {})
    const kill = ctx.mock.fn(() => sent)
    const child = Object.assign(new EventEmitter(), { pid: 123, signalCode: null, exitCode: null, kill })
    ctx.mock.timers.enable({ apis: ['setTimeout'] })
    const stop = stopGroup(child)
    assert.ok(pendingStops())
    for (let i = 0; i < 2; i++) {
      ctx.mock.timers.tick(2000)
      await Promise.resolve()
    }
    assert.equal(await stop, false)
    assert.equal(pendingStops(), undefined)
    assert.equal(child.listenerCount('exit'), 0)
    assert.equal(kill.mock.callCount(), 2)
    assert.match(warn.mock.calls[0].arguments[0], sent ? /timed out; retrying/ : /failed; retrying/)
    assert.match(warn.mock.calls[1].arguments[0], /cleanup not confirmed/)
  })

for (const reason of ['stop', 'timeout']) test('unconfirmed workspace ' + reason + ' is visible and retryable', async ctx => {
  mockWindows(ctx)
  ctx.mock.method(console, 'warn', () => {})
  ctx.mock.timers.enable({ apis: ['setTimeout'] })
  let attempts = 0
  ctx.mock.method(ChildProcess.prototype, 'spawn', function () {
    this.pid = 123
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.kill = () => {
      if (++attempts <= 4) return false
      this.signalCode = 'SIGKILL'
      this.emit('exit', null, this.signalCode)
      return true
    }
    return 0
  })
  const commands = new WorkspaceCommands()
  const task = { id: 'demo', phase: 'running', cwd: process.cwd(), messages: [],
    workflow: { setupCommand: 'node setup.js', testCommand: 'node test.js' } }
  const result = commands.run(task, () => {}, reason === 'stop' ? 'setup' : 'test')
  if (reason === 'stop') {
    commands.stop(task)
    task.phase = 'paused'
  } else ctx.mock.timers.tick(300000)
  for (let i = 0; i < 2; i++) {
    ctx.mock.timers.tick(2000)
    await Promise.resolve()
  }
  assert.equal(await result, false)
  assert.equal(attempts, 2)
  const run = task.setupRun ?? task.testRun
  assert.equal(run.status, 'failed')
  assert.equal(task.phase, reason === 'stop' ? 'paused' : 'failed')
  assert.match(run.output, /未能确认进程退出/)
  assert.doesNotMatch(run.output, /已停止/)
  assert.equal(task.messages.at(-1).text, run.output)
  const blocked = assert.rejects(commands.retryCleanup(task.id), /仍未确认退出/)
  for (let i = 0; i < 2; i++) {
    ctx.mock.timers.tick(2000)
    await Promise.resolve()
  }
  await blocked
  await commands.retryCleanup(task.id)
  await commands.retryCleanup(task.id)
  assert.equal(attempts, 5)
})

if (process.platform === 'win32') test('real Codex ACP starts the probed npm CLI through Electron without a PATH node.exe', async ctx => {
  const { default: electron } = await import('electron')
  const cwd = mkdtempSync(join(tmpdir(), 'abf npm 中文-'))
  const entry = join(cwd, 'node_modules/@openai/codex/bin/codex.js')
  const saved = process.env
  let link
  ctx.after(async () => {
    process.env = saved
    link?.close()
    await removeOffline(cwd)
  })
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(join(cwd, 'codex.cmd'), '@exit /b 43')
  writeFileSync(entry, `#!/usr/bin/env node
    if (process.argv[2] === '--version') console.log('codex-cli 1.2.3')
    else if (process.argv[2] === 'login') console.log('Logged in')
    else if (process.argv.includes('app-server')) {
      if (Object.keys(process.env).some(k => k.startsWith('RELAY_'))) process.exit(2)
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method } = JSON.parse(line)
        if (method === 'initialize') require('node:fs').writeFileSync('initialized', process.execPath)
        if (id != null) console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { data: [] } }))
      })
    }`)
  process.env = { SystemRoot: saved.SystemRoot, PATH: cwd, USERPROFILE: cwd, CODEX_HOME: cwd, TEMP: cwd, TMP: cwd }
  const [codex] = await discover(cwd, cwd, {})
  assert.equal(codex.version, '1.2.3')
  assert.equal(codex.auth, 'in')
  link = new Link({ id: 'codex' }, cwd, process.cwd(), electron, { update() {} })
  const info = await link.init()
  assert.ok(info.version)
  assert.equal(readFileSync(join(cwd, 'initialized'), 'utf8'), electron)
})
