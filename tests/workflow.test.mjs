import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Engine } from '../build/engine.js'
import { git } from '../build/git.js'

async function setup(ctx) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-workflow-'))
  const path = join(dir, 'repo')
  mkdirSync(path)
  await git(path, 'init', '-b', 'main')
  await git(path, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'start')
  const e = new Engine(dir, process.cwd(), process.execPath, () => {})
  ctx.after(() => {
    e.shutdown()
    e.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const project = await e.command('add', { path })
  const prompts = []
  e.connect = async (t) => ({
    async send(text) {
      prompts.push({ text, instructions: e.sessionInstructions(t), agent: t.agent, role: t.role })
      let reply = 'ok'
      if (t.role === 'lead' && !t.summary)
        reply = JSON.stringify({ tasks: [{ title: 'A', agent: 'claude', brief: 'build' }] })
      if (t.role === 'worker') writeFileSync(join(t.cwd, 'output.txt'), 'result')
      if (t.role === 'reviewer') reply = JSON.stringify({ issues: ['test failure'] })
      t.messages.push({ role: 'agent', text: reply })
    },
  })
  return { e, project, prompts }
}

async function settle(e) {
  for (let i = 0; i < 500 && e.jobs.size; i++) await new Promise((r) => setTimeout(r, 20))
  assert.equal(e.jobs.size, 0)
}

test('auto-review skips truncated diffs and still accepts complete diffs', async (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-review-'))
  const path = join(dir, 'repo')
  mkdirSync(path)
  const e = new Engine(dir, process.cwd(), process.execPath, () => {})
  ctx.after(() => {
    e.shutdown()
    e.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await git(path, 'init', '-b', 'main')
  const start = await git(path, 'write-tree')
  e.state.projects.push({ id: 'p', path, name: 'test', base: '' })
  const worker = e.create('p', 'codex', 'check', 'check', 'worker', { autoReview: true })
  Object.assign(worker, { cwd: path, branch: 'main', start })
  let reviews = 0
  let addDuringReview = false
  e.connect = async t => ({ send: async () => {
    if (t.role === 'reviewer') {
      reviews++
      if (addDuringReview) writeFileSync(join(path, '50.txt'), 'added during review')
    }
    t.messages.push({ role: 'agent', text: t.role === 'reviewer' ? '{"issues":[]}' : 'ok' })
  } })
  writeFileSync(join(path, '0.txt'), 'first')
  e.pump()
  await settle(e)
  assert.equal(reviews, 1)
  assert.match(worker.messages.at(-1).text, /未发现问题/)
  for (let i = 1; i < 50; i++) writeFileSync(join(path, i + '.txt'), 'new')
  addDuringReview = true
  await e.command('send', { id: worker.id, text: 'exactly 50 files' })
  await settle(e)
  assert.equal(reviews, 2)
  assert.match(worker.messages.at(-1).text, /自动审查未完成/)
  assert.match(await e.command('diff', { id: worker.id }), /已截断/)
  await e.command('send', { id: worker.id, text: 'more files' })
  await settle(e)
  assert.equal(worker.phase, 'review')
  assert.equal(reviews, 2)
  assert.match(worker.messages.at(-1).text, /手动检查/)
})

test('independent planner, executor, bounded review and language-neutral summary', async (ctx) => {
  const { e, project, prompts } = await setup(ctx)
  const workflow = {
    planner: 'codex', executor: 'codex', reviewer: 'claude',
    rules: 'Prefer ESM', autoReview: true, maxFixes: 1,
  }
  await e.command('workflow', { project, workflow })
  const id = await e.command('create', {
    project, agent: 'codex', text: 'Build', team: true, manual: true,
    workflow: { planner: 'claude' },
  })
  await settle(e)
  assert.equal(e.task(id).agent, 'claude')
  assert.equal(e.task(id).steps[0].agent, 'codex')
  assert.equal(e.project(project).workflow.planner, 'codex')
  await e.command('workflow', { project, workflow: {} })
  await e.command('launch', { id })
  await settle(e)
  assert.deepEqual(prompts.map((p) => p.agent), ['claude', 'codex', 'claude', 'codex', 'claude', 'claude'])
  assert.ok(prompts.every(p => p.instructions.includes('Prefer ESM') && !p.text.includes('Prefer ESM')))
  assert.match(prompts[3].text, /rerun relevant tests/)
  assert.match(prompts.at(-1).text, /in the user’s language/)
  assert.equal(e.task(id).phase, 'done')
  const worker = e.state.tasks.find((t) => t.parent === id)
  assert.equal(worker.fixCount, 1)
  assert.equal(worker.phase, 'review')
  assert.match(worker.messages.at(-1).text, /上限/)
})

test('invalid workflow values rejected before any tasks or changes', async (ctx) => {
  const { e, project } = await setup(ctx)
  for (const workflow of [{ maxFixes: -1 }, { maxFixes: 4 }, { planner: 'missing' }])
    await assert.rejects(e.command('workflow', { project, workflow }))
  assert.equal(e.project(project).workflow, undefined)
  assert.equal(e.state.tasks.length, 0)
})

test('review never dispatches fixes against a changed workspace', async (ctx) => {
  const { e, project, prompts } = await setup(ctx)
  const connect = e.connect
  e.connect = async (t) => {
    if (t.role === 'reviewer') writeFileSync(join(e.task(t.origin).cwd, 'output.txt'), 'new work')
    return connect(t)
  }
  const id = await e.command('create', {
    project, agent: 'codex', text: 'Build', workflow: { autoReview: true, reviewer: 'claude' },
  })
  await settle(e)
  assert.equal(e.task(id).phase, 'review')
  assert.equal(e.task(id).autoReviewId, undefined)
  assert.deepEqual(prompts.map((p) => p.role), ['worker', 'reviewer'])
  assert.match(e.state.tasks.find((t) => t.origin === id).error, /工作区已变更/)
})
