import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pendingStops } from '../build/children.js'
import { runScheduleCheck } from '../build/scheduleCheck.js'

function fixture(t, source = '') {
  const cwd = mkdtempSync(join(tmpdir(), 'abf schedule-'))
  const controller = new AbortController()
  t.after(() => {
    controller.abort()
    rmSync(cwd, { recursive: true, force: true })
  })
  writeFileSync(join(cwd, 'check.cjs'), source)
  const command = '"' + process.execPath + '" check.cjs'
  const run = (cmd = command, timeout = 5000) => runScheduleCheck(cmd, cwd, controller.signal, timeout)
  return { cwd, controller, command, run }
}

test('schedule check runs a shell in the task directory with no input or app environment', async t => {
  const keys = ['ABF_TEAM_TEST_ONLY', 'RELAY_TEST_ONLY', 'ELECTRON_TEST_ONLY', 'MCP_TEST_ONLY']
  for (const key of keys) process.env[key] = 'sentinel'
  t.after(() => { for (const key of keys) delete process.env[key] })
  const { run, command } = fixture(t, `
    if (${JSON.stringify(keys)}.some(key => key in process.env)) process.exit(1)
    if (require('node:fs').readFileSync(0).length) process.exit(2)`)
  assert.deepEqual(await run(command + ' && exit 0'), { code: 0 })
})

test('schedule check only returns the exit code, including 126 and 127', async t => {
  const { run, command } = fixture(t, 'console.log("out"); console.error("err"); process.exitCode = +process.argv[2]')
  for (const code of [5, 126, 127]) assert.deepEqual(await run(command + ' ' + code), { code })
})

test('schedule check reports synchronous and asynchronous startup errors', async t => {
  const { cwd, controller, run } = fixture(t)
  for (const result of [await run('echo \0'), await runScheduleCheck('exit 0', join(cwd, 'missing'), controller.signal)]) {
    assert.equal(result.code, null)
    assert.match(result.error, /启动失败/)
  }
})

test('schedule check reports abnormal termination', { skip: process.platform === 'win32' }, async t => {
  const result = await fixture(t).run('kill -TERM $$')
  assert.equal(result.code, null)
  assert.match(result.error, /中止/)
})

test('pre-cancelled schedule check never starts', async t => {
  const { cwd, controller, run } = fixture(t)
  controller.abort()
  const result = await run('echo started > started')
  assert.equal(result.code, null)
  assert.match(result.error, /取消/)
  assert.equal(existsSync(join(cwd, 'started')), false)
})

test('schedule check times out', async t => {
  const { run, command } = fixture(t, 'setTimeout(() => {}, 10000)')
  const result = await run(command, 100)
  assert.equal(result.code, null)
  assert.match(result.error, /超时/)
})

const tree = `
  const fs = require('node:fs')
  if (process.argv[2] === 'worker') {
    process.on('SIGTERM', () => {})
    fs.writeFileSync('ready', '')
    setTimeout(() => {}, 10000)
  } else {
    const child = require('node:child_process').spawn(process.execPath, [__filename, 'worker'], { stdio: 'ignore' })
    fs.writeFileSync('pid', String(child.pid))
    if (process.argv[2] === 'background') child.unref()
  }`

async function until(check) {
  for (let n = 0; n < 150; n++) {
    if (check()) return
    await delay(20)
  }
  assert.fail('Timed out waiting for the check worker')
}

for (const mode of ['cancel', 'background']) test('schedule check cleans up descendants on ' + mode, async t => {
  const { cwd, controller, command, run } = fixture(t, tree)
  const pending = run(command + ' ' + mode)
  if (mode === 'cancel') {
    await until(() => existsSync(join(cwd, 'ready')))
    controller.abort()
    assert.ok(pendingStops())
    const result = await pending
    assert.equal(result.code, null)
    assert.match(result.error, /取消/)
  } else assert.deepEqual(await pending, { code: 0 })
  const pid = Number(readFileSync(join(cwd, 'pid')))
  assert.ok(pid > 0)
  await until(() => {
    try { process.kill(pid, 0); return false } catch { return true }
  })
})
