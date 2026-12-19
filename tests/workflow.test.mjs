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

function delegate(prompt, tasks, work) {
  const token = prompt.match(/ABF_AUTO_[0-9a-f-]+/)?.[0]
  return 'Independent tasks\n' + token + ' ' + JSON.stringify({ tasks, work })
}

test('Auto directly executes simple requests with normal worker settings, even with confirmation enabled', async ctx => {
  const { e, project, prompts } = await setup(ctx)
  const id = await e.command('create', {
    project, auto: true, manual: true, agent: 'claude', text: '改一下按钮颜色',
    workflow: { planner: 'codex', plannerModel: 'main-model', executor: 'claude', codexMode: 'workspace-write',
      plannerRules: '规划要求', workerRules: '执行要求', setupCommand: 'node --version', testCommand: 'node --version' },
  })
  await settle(e)
  const t = e.task(id)
  assert.equal(t.phase, 'review')
  assert.equal(t.model, 'main-model')
  assert.equal(t.agent, 'codex')
  assert.equal(t.workflow.codexMode, 'workspace-write')
  assert.equal(t.setupRun.status, 'passed')
  assert.equal(t.testRun.status, 'passed')
  assert.match(await e.command('diff', { id }), /output.txt/)
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].instructions, /规划要求[\s\S]+执行要求[\s\S]+isolated Git worktree/)
  assert.match(prompts[0].text, /By default answer or complete the work yourself/)
  assert.ok(prompts[0].text.endsWith('改一下按钮颜色'))
  assert.equal(e.state.tasks.length, 1)
  assert.equal(t.teamLog, undefined)
  await e.command('send', { id, text: '说明改了什么' })
  await settle(e)
  assert.equal(prompts.length, 2)
  assert.equal(t.phase, 'review')
})

test('Auto waits for approval only at dispatch, pins the original commit and verifies worker diffs after rework', async ctx => {
  const { e, project } = await setup(ctx)
  const calls = []
  let checks = 0
  e.connect = async t => ({ send: async (text, images) => {
    calls.push({ task: t, text, images })
    let reply
    if (t.parent) {
      writeFileSync(join(t.cwd, 'worker.txt'), t.pending.includes('correct') ? 'fixed' : 'initial')
      reply = 'Worker report'
    } else if (t.auto.verifying) {
      checks++
      const token = text.match(/ABF-[0-9a-f-]+/)?.[0]
      reply = checks === 1 ? token + ' {"to":2,"text":"correct the result"}' : 'Verified'
    } else reply = delegate(text, [{ title: 'UI', agent: 'claude', brief: 'Build UI' }])
    t.messages.push({ role: 'agent', text: reply })
  } })
  const images = [{ preview: 'data:image/jpeg;base64,/9j/AA==', data: '/9j/AA==' }]
  const id = await e.command('create', { project, auto: true, manual: true, agent: 'codex', text: 'build UI', images,
    workflow: { executor: 'claude', model: 'child-model' } })
  await settle(e)
  const lead = e.task(id)
  assert.equal(lead.phase, 'plan')
  assert.equal(e.state.tasks.length, 1)
  assert.equal(lead.messages.at(-1).text, 'Independent tasks')
  await git(e.project(project).path, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-m', 'advance')
  await e.command('launch', { id, steps: [{ ...lead.steps[0], brief: 'Adjusted UI' }] })
  await settle(e)
  const child = e.state.tasks.find(t => t.parent === id)
  assert.equal(child.start, lead.start)
  assert.notEqual(child.cwd, lead.cwd)
  assert.equal(child.model, 'child-model')
  assert.equal(child.auto, undefined)
  assert.equal(child.messages[0].text, 'Adjusted UI')
  assert.equal(lead.phase, 'review')
  assert.equal(lead.summary, true)
  assert.equal(checks, 2)
  assert.equal(calls.length, 5)
  assert.deepEqual(calls[1].images, [images[0].data])
  assert.deepEqual(calls[2].images, [])
  assert.match(calls[2].text, /worker.txt/)
  assert.match(calls[4].text, /fixed/)
  assert.equal(lead.teamLog[0].status, 'sent')
  assert.equal(lead.messages.at(-1).text, 'Verified')
})

test('Auto can work alongside children, delegate again and verify failed assignments without looping', async ctx => {
  const { e, project } = await setup(ctx)
  let release
  const blocked = new Promise(resolve => { release = resolve })
  const calls = []
  e.connect = async t => ({ send: async text => {
    calls.push(text)
    let reply = 'verified with one failure'
    if (t.title === 'A') {
      await blocked
      reply = 'A finished'
    } else if (t.title === 'B') throw Error('B failed')
    else if (text.endsWith('root')) reply = delegate(text, [{ title: 'A', brief: 'a', agent: 'codex' }], 'Build core')
    else if (text.endsWith('Build core')) {
      writeFileSync(join(t.cwd, 'core.txt'), 'core')
      reply = delegate(text, [{ title: 'B', brief: 'b', agent: 'codex' }])
    }
    t.messages.push({ role: 'agent', text: reply })
  } })
  const id = await e.command('create', { project, agent: 'codex', auto: true, text: 'root' })
  const lead = e.task(id)
  for (let n = 0; n < 500 && calls.length < 4; n++) await new Promise(r => setTimeout(r, 10))
  release()
  await settle(e)
  assert.equal(lead.phase, 'review')
  assert.match(await e.command('diff', { id }), /core.txt/)
  assert.equal(calls.length, 5)
  assert.match(calls.at(-1), /Verify the team results/)
  assert.match(calls.at(-1), /A finished/)
  assert.match(calls.at(-1), /B failed/)
})

test('Auto review stays independent of orchestration on a direct answer', async ctx => {
  const { e, project, prompts } = await setup(ctx)
  const id = await e.command('create', { project, agent: 'codex', auto: true, text: 'fix it',
    workflow: { autoReview: true, maxFixes: 1 } })
  await settle(e)
  assert.equal(e.task(id).phase, 'review')
  assert.deepEqual(prompts.map(p => p.role), ['worker', 'reviewer', 'worker', 'reviewer'])
  assert.doesNotMatch(prompts[2].text, /ABF_AUTO_/)
})
