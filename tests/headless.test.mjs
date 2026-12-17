import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

test('standalone worker locks its data, keeps schedules, and protects mobile output', {timeout: 15000}, async t => {
  const home = mkdtempSync(resolve(tmpdir(), 'abf-worker-'))
  const path = resolve(home, 'project')
  mkdirSync(path)
  const args = ['scripts/headless.mjs', '--home', home]
  const child = spawn(process.execPath, args)
  t.after(() => {
    if (child.exitCode === null) child.kill()
    rmSync(home, {recursive: true, force: true})
  })
  const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]()
  async function reply(data) {
    if (data) child.stdin.write(JSON.stringify(data) + '\n')
    return JSON.parse((await lines.next()).value)
  }
  assert.equal((await reply()).ready, true)
  const another = spawnSync(process.execPath, args, {input: '', encoding: 'utf8', timeout: 3000})
  assert.equal(another.status, 1)
  assert.match(another.stderr, /无法锁定/)
  assert.match((await reply({op:'mobile', action:'start'})).error, /交互式终端/)
  const {result: project} = await reply({op:'add', path})
  assert.ok(project)
  const {result: id} = await reply({
    op:'schedule', project, action:'save', agent:'claude', day:-1,
    time:'09:00', text:'example', title:'standalone',
  })
  assert.ok(id)
  await reply({op:'schedule', action:'toggle', id})
  const exit = once(child, 'exit')
  child.stdin.end('{"op":"quit"}\n')
  assert.equal((await exit)[0], 0)
  const restart = spawnSync(process.execPath, args, {input:'{"op":"list"}\n', encoding:'utf8', timeout:3000})
  assert.equal(restart.status, 0, restart.stderr)
  const result = JSON.parse(restart.stdout.trim().split('\n')[1]).result
  assert.equal(result.projects[0].id,project)
  assert.equal(result.schedules[0].id,id)
  assert.equal(result.schedules[0].enabled,false)
})

test('standalone --stay survives stdin close and stops on SIGTERM', {timeout: 10000}, async t => {
  const home = mkdtempSync(resolve(tmpdir(), 'abf-daemon-'))
  const child = spawn(process.execPath, ['scripts/headless.mjs', '--home', home, '--stay'])
  t.after(() => {
    if (child.exitCode === null) child.kill()
    rmSync(home, {recursive: true, force: true})
  })
  child.stdin.end()
  const exit = once(child, 'exit')
  const [data] = await once(child.stdout, 'data')
  assert.ok(JSON.parse(data).ready)
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(child.exitCode, null)
  child.kill('SIGTERM')
  assert.equal((await exit)[0], 0)
})
