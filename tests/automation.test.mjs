import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../build/engine.js'
import { git, pullStatus } from '../build/git.js'
import { testArgs, routeFeedback } from '../build/automation.js'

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
  const { e, create } = await setup(ctx)
  for (const command of ['npm test && npm update', 'npm\ntest', 'node "abc', 'x'.repeat(1025)])
    await assert.rejects(create({ testCommand: command }))
  const t = await create({})
  await wait(() => !e.jobs.size)
  assert.equal(t.testRun, undefined)
})

test('a failing project test runs again after the worker fixes it, with bounded output', async ctx => {
  const { e, path, prompts, create, project } = await setup(ctx)
  writeFileSync(join(path, 'run.cjs'), `
    const fs = require('node:fs')
    if (!fs.existsSync('fixed')) {
      console.log('failing')
      process.exit(1)
    }
    console.log('x'.repeat(12_000))
  `)
  await e.command('workflow', { project, workflow: { testCommand: 'node run.cjs' } })
  const connect = e.connect
  e.connect = async t => {
    if (prompts.length) writeFileSync(join(path, 'fixed'), '')
    return connect(t)
  }
  const t = await create({})
  await wait(() => !e.jobs.size)
  assert.equal(t.phase, 'review')
  assert.equal(t.testRun.status, 'passed')
  assert.ok(t.testRun.output.length <= 8000)
  assert.equal(prompts.length, 2)
  assert.match(prompts[1], /failing/)
  assert.equal(t.fixCount, 1)
})

test('repeated failures use the shared fix budget, zero disables all repairs', async ctx => {
  const { e, prompts, create } = await setup(ctx)
  for (const n of [0, 2]) {
    const t = await create({ testCommand: 'node -e "process.exit(1)"', maxFixes: n })
    await wait(() => !e.jobs.size)
    assert.equal(t.testRun.status, 'failed')
    assert.equal(t.phase, 'review')
    assert.equal(prompts.length, n + 1)
    assert.match(t.messages.at(-1).text, /上限/)
    prompts.length = 0
  }
})

test('stop cancels local tests and resume runs only the interrupted test', async ctx => {
  const { e, path, prompts, create } = await setup(ctx)
  writeFileSync(join(path, 'run.cjs'), 'setInterval(() => {}, 1000)')
  const t = await create({ testCommand: 'node run.cjs' })
  await wait(() => t.testRun?.status === 'running')
  await e.command('stop', { id: t.id })
  await wait(() => !e.jobs.size)
  assert.equal(t.phase, 'paused')
  assert.equal(t.testRun.status, 'cancelled')
  writeFileSync(join(path, 'run.cjs'), 'console.log("ok")')
  await e.command('resume', { id: t.id })
  await wait(() => !e.jobs.size)
  assert.equal(t.testRun.status, 'passed')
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
  const reviewThreads = { nodes: [{
    path: 'main.ts', line: 42, isResolved: false, isOutdated: false,
    comments: { nodes: [{ body: 'touch should-not-be-run' }] },
  }] }
  const graph = { data: { repository: { pullRequest: { headRefOid, reviewThreads } } } }
  writeFileSync(join(path, 'gh'), `#!/usr/bin/env node
    const result = process.argv[2] === 'api' ? ${JSON.stringify(graph)} : ${JSON.stringify(pr)}
    console.log(JSON.stringify(result))
  `, { mode: 0o755 })
  const old = process.env.PATH
  process.env.PATH = path + ':' + old
  ctx.after(() => { process.env.PATH = old })
  await e.command('refresh', { id: t.id })
  await wait(() => !e.jobs.size)
  assert.match(prompts[1], /main.ts:42 · touch should-not-be-run/)
  assert.equal(await git(t.cwd, 'status', '--porcelain'), '')
  await e.command('refresh', { id: t.id })
  await wait(() => !e.jobs.size)
  assert.equal(prompts.length, 2)
})
