import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../build/engine.js'
import { git } from '../build/git.js'
import { offline, removeOffline } from './offline.mjs'

export async function until(check) {
  for (let i = 0; i < 500; i++) {
    if (check()) return
    await delay(10)
  }
  assert.fail(String(check))
}

export function mcp(ctx, spec) {
  const child = spawn(spec.command, spec.args, { env: {
    ...process.env, ...Object.fromEntries(spec.env.map(v => [v.name, v.value])),
  } })
  const replies = new Map()
  let id = 0
  ctx.after(() => child.stdin.end())
  createInterface({ input: child.stdout }).on('line', line => {
    const reply = JSON.parse(line)
    replies.get(reply.id)?.(reply.result)
    replies.delete(reply.id)
  })
  return async (name, args = {}, { raw = false } = {}) => {
    const { promise, resolve } = Promise.withResolvers()
    replies.set(++id, resolve)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n')
    const result = await promise
    const text = result.content[0].text
    if (result.isError) throw Error(text)
    if (raw) return result
    const value = text ? JSON.parse(text) : ''
    if (name === 'wait_agent' && result.content.length > 1)
      value.messages = result.content.slice(1).map(block => block.text)
    return value
  }
}

export async function fixture(ctx, options = {}, init) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-v2-'))
  const log = join(dir, 'requests')
  const root = offline(dir, ['--record', log, 'modern', ...(options.text === 'steer-test' ? ['--steering'] : [])])
  const path = join(dir, 'repo')
  mkdirSync(path)
  await git(path, 'init', '-b', 'main')
  await git(path, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'start')
  const open = () => new Engine(dir, root, process.execPath, () => {})
  let e = open()
  e.maxWorkers = 4
  const close = async () => {
    e.shutdown()
    await until(() => !e.jobs.size)
    e.db.close()
  }
  async function restart() {
    await close()
    e = open()
    return e
  }
  ctx.after(async () => {
    await close()
    await removeOffline(dir)
  })
  const project = await e.command('add', { path })
  await init?.({ e, dir, root, options })
  const id = await e.command('create', { project, agent: 'codex', auto: true, text: 'hold-test', ...options })
  const lead = e.task(id)
  if (options.manual) {
    await until(() => !e.jobs.has(id) && lead.phase !== 'queued')
    return { e, lead, log }
  }
  // Wait for the prompt itself. The running phase also includes checkout setup.
  await until(() => e.links.get(id)?.currentPrompt)
  const call = mcp(ctx, e.links.get(id).team.spec())
  return { e, lead, call, log, restart, find: name => e.state.tasks.find(t => t.agentPath === '/root/' + name) }
}

export function finishHeld(e, task) {
  e.links.get(task.id).child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: '_fixture/end' }) + '\n')
}
