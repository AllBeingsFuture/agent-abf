import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../build/engine.js'
import { git } from '../build/git.js'
import { forkHistory } from '../build/forks.js'

test('fork context stops at the selected reply and excludes attachments, tools and later instructions', () => {
  const t = { phase: 'review', agent: 'codex', messages: [
    { role: 'user', text: 'x'.repeat(20000), images: ['private'] },
    { role: 'tool', text: 'private' },
    { role: 'agent', text: 'earlier reply' },
    { role: 'system', text: 'private' },
    { role: 'user', text: 'later' },
  ] }
  const history = forkHistory(t, 2)
  assert.equal(history.length, 2)
  assert.equal(history.map(m => m.text).join('').length, 16000)
  assert.doesNotMatch(JSON.stringify(history), /private|later/)
  assert.throws(() => forkHistory(t, 4))
  assert.throws(() => forkHistory({ ...t, phase: 'running' }, 2))
})

test('fork rechecks the source branch, starts from its exact commit, and preserves the original worktree', async ctx => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-fork-'))
  const path = mkdtempSync(join(tmpdir(), 'abf-source-'))
  const e = new Engine(dir, process.cwd(), process.execPath, () => {})
  ctx.after(() => {
    e.shutdown()
    e.db.close()
    for (const folder of [dir, path]) rmSync(folder, { recursive: true, force: true })
  })
  const commit = (cwd, name) => git(cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', name)
  await git(path, 'init', '-b', 'main')
  await commit(path, 'first')
  const project = await e.command('add', { path })
  const prompts = []
  e.connect = async t => ({ send: async text => {
    prompts.push(text)
    t.messages.push({ role: 'agent', text: 'reply' })
  } })
  const finish = async () => {
    for (let i = 0; e.jobs.size && i < 300; i++) await new Promise(r => setTimeout(r, 15))
    assert.equal(e.jobs.size, 0)
  }
  const id = await e.command('create', { project, text: 'first', agent: 'codex' })
  await finish()
  const source = e.task(id)
  const options = await e.command('forkOptions', { id, index: 1 }, true)
  const command = { id, index: 1, chat: false, text: 'alternative', agent: 'claude', head: options.head }
  await commit(source.cwd, 'second')
  await assert.rejects(e.command('fork', command, true), /已变化/)
  writeFileSync(join(source.cwd, 'a.txt'), 'uncommitted')
  const next = await e.command('forkOptions', { id, index: 1 }, true)
  assert.ok(next.dirty)
  const fork = e.task(await e.command('fork', { ...command, head: next.head }, true))
  await finish()
  assert.equal(fork.phase, 'review')
  assert.equal(fork.forkOf.id, source.id)
  assert.equal(fork.start, next.head)
  assert.notEqual(fork.branch, source.branch)
  assert.notEqual(fork.cwd, source.cwd)
  assert.equal(await git(fork.cwd, 'status', '--porcelain'), '')
  assert.equal(readFileSync(join(source.cwd, 'a.txt'), 'utf8'), 'uncommitted')
  assert.equal(source.messages.length, 2)
  assert.match(prompts[1], /first.*reply.*alternative/s)
  assert.ok(!fork.workflow.testCommand && !fork.workflow.autoCI)
  source.github = { sha: next.head }
  await assert.rejects(e.command('fork', { ...command, head: next.head }, true))
  const chat = e.task(await e.command('fork', { ...command, chat: true }, true))
  await finish()
  assert.equal(chat.project, 'chat')
  assert.equal(chat.branch, '')
  assert.equal(chat.cwd, '')
  assert.equal(existsSync(join(dir, 'chats')), false)
  assert.equal(chat.workflow.codexMode, 'agent')
  assert.match(e.sessionInstructions(chat), /standalone chat/)
  assert.match(e.sessionInstructions(fork), /isolated Git worktree/)
})
