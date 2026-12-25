import { ghPath, writeCli } from './cli-fixture.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../build/engine.js'
import { git, pullStatus } from '../build/git.js'
import { testArgs, routeFeedback, WorkspaceCommands } from '../build/automation.js'

async function setup(ctx, gitProject = false) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-automation-'))
  const path = join(dir, 'project')
  mkdirSync(path)
  if (gitProject) {
    await git(path, 'init', '-b', 'main')
    await git(path, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'initial')
  }
  const e = new Engine(dir, process.cwd(), process.execPath, () => {})
  ctx.after(async () => {
    e.shutdown()
    await wait(() => !e.jobs.size)
    e.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const project = await e.command('add', { path })
  const prompts = []
  e.connect = async (t) => ({
    async send(text) {
      prompts.push(text)
      t.messages.push({ role: 'agent', text: 'completed' })
    },
  })
  async function create(workflow) {
    return e.task(await e.command('create', { project, text: 'Build', workflow, agent: 'codex' }))
  }
  return { e, path, prompts, create, project }
}

async function wait(check) {
  for (let i = 0; i < 500 && !check(); i++) await delay(20)
  assert.ok(check())
}

test('test command is opt-in, preserves quoted parameters and never invokes a shell', async ctx => {
  assert.deepEqual(testArgs('npm test -- "my file"'), ['npm', 'test', '--', 'my file'])
  assert.deepEqual(testArgs('node check.mjs "" "a\\"b" tail \'\''), ['node', 'check.mjs', '', 'a"b', 'tail', ''])
  assert.deepEqual(testArgs('node "C:\\My Files\\run.js"'), ['node', 'C:\\My Files\\run.js'])
  const { e, create } = await setup(ctx)
  for (const command of ['npm test && npm update', 'npm\ntest', 'node "abc', 'x'.repeat(1025)])
    await assert.rejects(create({ testCommand: command }))
  const t = await create({})
  await wait(() => !e.jobs.size)
  assert.equal(t.testRun, undefined)
})

if (process.platform === 'win32') test('Windows prefers the first global npm even when node.exe lives elsewhere', async ctx => {
  const cwd = mkdtempSync(join(tmpdir(), 'abf npm-'))
  const old = process.env.PATH
  ctx.after(() => { process.env.PATH = old; rmSync(cwd, { recursive: true, force: true }) })
  const prefix = join(cwd, 'global npm')
  for (const dir of [cwd, prefix]) {
    const bin = join(dir, 'node_modules/npm/bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(dir, 'npm.cmd'), '@exit /b 42')
    writeFileSync(join(bin, 'npm-cli.js'), dir === cwd ? 'process.exit(43)' :
      `require('node:fs').writeFileSync('args', JSON.stringify(process.argv.slice(2)))`)
  }
  process.env.PATH = [cwd, prefix, dirname(process.execPath)].join(';')
  const t = { id: 'npm', cwd, phase: 'running', messages: [], workflow: { testCommand: 'npm.cmd test -- "a & b"' } }
  assert.equal(await new WorkspaceCommands().run(t, () => {}), true, t.testRun.output)
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'args'))), ['test', '--', 'a & b'])
})

if (process.platform === 'win32') for (const reason of ['stop', 'timeout']) test(`Windows ${reason} releases inherited pipes after the launcher exits`, async ctx => {
  const cwd = mkdtempSync(join(tmpdir(), 'abf pipes-'))
  const alive = pid => {
    try { process.kill(pid, 0); return true } catch { return false }
  }
  let worker, timeout
  ctx.after(() => {
    if (worker && alive(worker)) process.kill(worker)
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5 })
  })
  // Keep the real OS handles and timers; trigger only the command's five-minute deadline early.
  const schedule = globalThis.setTimeout
  ctx.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (ms === 300_000) timeout = fn
    return schedule(fn, ms, ...args)
  })
  writeFileSync(join(cwd, 'launch.cjs'), `
    const worker = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'],
      { detached: true, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] })
    worker.unref()
    require('node:fs').writeFileSync('pids', JSON.stringify([process.pid, worker.pid]))`)
  const commands = new WorkspaceCommands()
  const task = { id: 'pipes', cwd, phase: 'running', messages: [], workflow: { testCommand: 'node launch.cjs' } }
  const result = commands.run(task, () => {})
  await wait(() => existsSync(join(cwd, 'pids')) && readFileSync(join(cwd, 'pids'), 'utf8').endsWith(']'))
  const [launcher, pid] = JSON.parse(readFileSync(join(cwd, 'pids')))
  worker = pid
  await wait(() => !alive(launcher))
  assert.ok(alive(worker))
  assert.equal(task.testRun.status, 'running')
  if (reason === 'stop') commands.stop(task)
  else timeout()
  const deadline = AbortSignal.timeout(8000)
  assert.equal(await Promise.race([result, new Promise(resolve => deadline.onabort = () => resolve('hung'))]), false)
  assert.equal(task.testRun.status, reason === 'stop' ? 'cancelled' : 'failed')
  if (reason === 'timeout') assert.match(task.testRun.output, /超过 5 分钟/)
  await wait(() => !alive(worker))
  worker = undefined
})

test('local failures are reported once without spending the remote fix budget', async ctx => {
  const { e, prompts, create } = await setup(ctx)
  for (const maxFixes of [0, 2]) {
    const t = await create({ testCommand: 'node -e "console.log(123);process.exit(1)"', maxFixes, autoCI: true })
    await wait(() => !e.jobs.size)
    assert.equal(t.phase, 'review')
    assert.equal(t.testRun.status, 'failed')
    assert.match(t.testRun.output, /123/)
    assert.equal(prompts.length, 1)
    assert.equal(t.fixCount || 0, 0)
    prompts.length = 0
  }
})

for (const action of ['shutdown', 'archive']) test(action + ' cancels local tests without retrying', async ctx => {
  const { e, path, prompts, create } = await setup(ctx)
  writeFileSync(join(path, 'run.cjs'), 'setInterval(() => {}, 1000)')
  const t = await create({ testCommand: 'node run.cjs' })
  await wait(() => t.testRun?.status === 'running')
  if (action === 'shutdown') e.shutdown()
  else await e.command('session', { id: t.id, action })
  await wait(() => !e.jobs.size)
  assert.equal(t.phase, 'paused')
  assert.equal(t.testRun.status, 'cancelled')
  assert.equal(prompts.length, 1)
})

test('PR status excludes resolved and obsolete comments and distinguishes incomplete checks', () => {
  assert.equal(pullStatus({}).ci, 'none')
  assert.equal(pullStatus({ statusCheckRollup: [{ state: 'PENDING' }] }).ci, 'pending')
  assert.equal(pullStatus({ statusCheckRollup: [{ conclusion: 'SUCCESS' }] }).ci, 'passed')
  const thread = {
    path: 'index.ts', line: 12, comments: { nodes: [{ body: 'Needs test' }] },
    isResolved: false, isOutdated: false,
  }
  const pr = pullStatus({
    statusCheckRollup: [{ name: 'test', conclusion: 'FAILURE' }, { context: 'lint', state: 'SUCCESS' }],
    latestReviews: [{ state: 'CHANGES_REQUESTED', body: 'Fix' }, { state: 'APPROVED', body: 'done' }],
    mergeable: 'CONFLICTING',
  }, [thread, { ...thread, isResolved: true }, { ...thread, isOutdated: true }])
  assert.equal(pr.ci, 'failed')
  assert.equal(pr.failures, 'test · FAILURE')
  assert.equal(pr.feedback, 'Fix\nindex.ts:12 · Needs test')
  assert.equal(pr.mergeable, 'CONFLICTING')
})

test('PR feedback is opt-in, tied to the clean PR head, coalesced and deduplicated', async ctx => {
  const { e, create } = await setup(ctx, true)
  const t = await create({})
  await wait(() => !e.jobs.size)
  const head = await git(t.cwd, 'rev-parse', 'HEAD')
  const handle = () => routeFeedback(t, () => false)
  t.pr = {
    url: 'https://github.com/org/repo/pull/4', state: 'OPEN', ci: 'failed', failures: 'test',
    feedback: 'review', mergeable: 'CONFLICTING', headRefOid: head,
  }
  await handle()
  assert.equal(t.phase, 'review')
  t.workflow = { autoCI: true, autoFeedback: true, autoConflict: true, maxFixes: 2 }
  t.pr.headRefOid = 'a'.repeat(40)
  await handle()
  assert.equal(t.phase, 'review')
  t.pr.headRefOid = head
  const path = join(t.cwd, 'local.txt')
  writeFileSync(path, 'local edits')
  await handle()
  assert.equal(t.phase, 'review')
  rmSync(path)
  const pending = handle()
  await e.command('session', { id: t.id, action: 'fold' })
  await pending
  await handle()
  assert.equal(t.phase, 'review')
  assert.equal(t.fixCount, undefined)
  assert.equal(t.handledFeedback, undefined)
  await e.command('session', { id: t.id, action: 'restore' })
  await handle()
  assert.equal(t.phase, 'queued')
  assert.equal(t.fixCount, 1)
  assert.match(t.pending, /CI failure, PR review feedback, PR merge conflict/)
  t.phase = 'review'
  await handle()
  assert.equal(t.phase, 'review')
  t.pr.feedback = 'another comment'
  await handle()
  assert.equal(t.phase, 'queued')
  assert.equal(t.fixCount, 2)
  assert.doesNotMatch(t.pending, /CI failure/)
  t.phase = 'review'
})

test('refresh sends a single prompt for a matching PR and never runs remote text', async ctx => {
  const { e, prompts, create, path } = await setup(ctx, true)
  const t = await create({ autoCI: true, autoFeedback: true })
  await wait(() => !e.jobs.size)
  const headRefOid = await git(t.cwd, 'rev-parse', 'HEAD')
  const pr = {
    url: 'https://github.com/org/repo/pull/4', state: 'OPEN', headRefOid,
    statusCheckRollup: [{ name: 'test', conclusion: 'FAILURE' }],
  }
  t.pr = { ...pr, number: 4 }
  const reviewThreads = { nodes: [{
    path: 'main.ts', line: 42, isResolved: false, isOutdated: false,
    comments: { nodes: [{ body: 'touch should-not-be-run' }] },
  }] }
  const graph = { data: { repository: { pullRequest: { headRefOid, reviewThreads } } } }
  writeCli(join(path, 'gh'), `#!/usr/bin/env node
    const result = process.argv[2] === 'api' ? ${JSON.stringify(graph)} : ${JSON.stringify(pr)}
    console.log(JSON.stringify(result))
  `, { mode: 0o755 })
  const old = process.env.PATH
  process.env.PATH = ghPath(path)
  ctx.after(() => { process.env.PATH = old })
  await e.command('session', { id: t.id, action: 'fold' })
  await e.command('refresh', { id: t.id })
  assert.equal(prompts.length, 1)
  assert.equal(t.phase, 'review')
  assert.equal(t.handledFeedback, undefined)
  await e.command('session', { id: t.id, action: 'restore' })
  await e.command('refresh', { id: t.id })
  await wait(() => !e.jobs.size)
  assert.match(prompts[1], /main.ts:42 · touch should-not-be-run/)
  assert.equal(await git(t.cwd, 'status', '--porcelain'), '')
  await e.command('refresh', { id: t.id })
  await wait(() => !e.jobs.size)
  assert.equal(prompts.length, 2)
})
