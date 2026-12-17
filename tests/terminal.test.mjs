import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { terminal, closeTerminals } from '../build/terminal.js'

test('task terminals isolate interactive shells, resize, and reject stale input', {
  skip: process.platform !== 'darwin' || !existsSync('/usr/bin/ruby'),
}, async (context) => {
  const cwd = mkdtempSync(join(tmpdir(), 'abf-terminal-'))
  const before = process.env.ZDOTDIR
  process.env.ZDOTDIR = cwd
  context.after(() => {
    if (before === undefined) delete process.env.ZDOTDIR
    else process.env.ZDOTDIR = before
    closeTerminals()
    rmSync(cwd, { recursive: true, force: true })
  })
  const call = (id, cmd, data = {}) => terminal('terminal', { id, cwd }, { cmd, ...data })
  assert.equal(call('a', 'read').running, false)
  const { key } = call('a', 'start', { rows: 16, cols: 60 })
  assert.equal(call('b', 'read').running, false)
  assert.throws(() => call('a', 'input', { key: 'old', input: 'pwd\r' }))
  call('a', 'resize', { key, rows: 19, cols: 65 })
  call('a', 'input', { key, input: 'stty size; pwd; echo $((100+23))\r' })
  for (let i = 0; i < 100 && !call('a', 'read').text.includes('123\r\n'); i++) await wait(50)
  const output = call('a', 'read')
  assert.match(output.text, /19 65\r\n/)
  assert.ok(output.text.includes(cwd))
  assert.match(output.text, /123\r\n/)
  assert.ok(!call('a', 'read', { key, offset: output.offset }).text.includes('19 65'))
  call('a', 'stop', { key })
  assert.equal(call('a', 'read').running, false)
})
