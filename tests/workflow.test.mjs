import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  e.maxWorkers = 6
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
      t.messages.push({ role: 'agent', text: reply })
    },
  })
  return { e, project, prompts }
}

async function settle(e) {
  for (let i = 0; i < 500 && e.jobs.size; i++) await new Promise((r) => setTimeout(r, 20))
  assert.equal(e.jobs.size, 0)
}

test('planner and executor keep their own defaults through dispatch and summary', async (ctx) => {
  const { e, project, prompts } = await setup(ctx)
  const workflow = {
    planner: 'codex', executor: 'codex',
    rules: 'Prefer ESM', maxFixes: 1,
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
  assert.deepEqual(prompts.map((p) => p.agent), ['claude', 'codex', 'claude'])
  assert.ok(prompts.every(p => p.instructions.includes('Prefer ESM') && !p.text.includes('Prefer ESM')))
  assert.match(prompts.at(-1).instructions, /in the user’s language/)
  assert.doesNotMatch(prompts.at(-1).text, /in the user’s language/)
  assert.equal(e.task(id).phase, 'done')
  const worker = e.state.tasks.find((t) => t.parent === id)
  assert.ok(!worker.fixCount)
  assert.equal(worker.phase, 'review')
  assert.equal(e.task(id).steps, undefined)
})

test('invalid workflow values rejected before any tasks or changes', async (ctx) => {
  const { e, project } = await setup(ctx)
  for (const workflow of [{ maxFixes: -1 }, { maxFixes: 4 }, { planner: 'missing' }])
    await assert.rejects(e.command('workflow', { project, workflow }))
  assert.equal(e.project(project).workflow, undefined)
  assert.equal(e.state.tasks.length, 0)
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
  assert.deepEqual(t.setupRun, { status: 'passed' })
  assert.deepEqual(t.testRun, { status: 'passed' })
  assert.ok(existsSync(join(t.cwd, 'output.txt')))
  assert.equal(prompts.length, 1)
  assert.match(prompts[0].instructions, /规划要求[\s\S]+执行要求[\s\S]+isolated Git worktree/)
  assert.match(prompts[0].text, /Proactive multi-agent delegation is active/)
  assert.ok(prompts[0].text.endsWith('改一下按钮颜色'))
  assert.equal(e.state.tasks.length, 1)
  assert.equal(t.teamLog, undefined)
  await e.command('send', { id, text: '说明改了什么' })
  await settle(e)
  assert.equal(prompts.length, 2)
  assert.equal(t.phase, 'review')
})

test('Auto waits for approval, shares the lead checkout and verifies reports before and after rework', async ctx => {
  const { e, project } = await setup(ctx)
  const calls = []
  let checks = 0
  e.connect = async t => ({ send: async (text, images) => {
    calls.push({ task: t, text, images })
    let reply
    if (t.parent) {
      const corrected = t.pending.includes('correct')
      writeFileSync(join(t.cwd, 'worker.txt'), corrected ? 'fixed contents' : 'initial contents')
      reply = corrected ? 'Updated report' : 'Worker report'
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
  assert.equal(child.cwd, lead.cwd)
  assert.equal(child.branch, lead.branch)
  assert.equal(child.model, 'child-model')
  assert.equal(child.auto, undefined)
  assert.equal(child.messages[0].text, 'Adjusted UI')
  assert.equal(lead.phase, 'review')
  assert.equal(lead.summary, true)
  assert.equal(lead.steps, undefined)
  assert.equal(checks, 2)
  assert.equal(calls.length, 5)
  assert.deepEqual(calls[1].images, [images[0].data])
  assert.deepEqual(calls[2].images, [])
  assert.equal(readFileSync(join(child.cwd, 'worker.txt'), 'utf8'), 'fixed contents')
  for (const [index, report] of [[2, 'Worker report'], [4, 'Updated report']]) {
    const { text } = calls[index]
    assert.equal(text.split(report).length - 1, 1)
    assert.ok(text.includes(child.branch))
    assert.doesNotMatch(text, /"patch"|diff --git|worker\.txt|initial contents|fixed contents/)
  }
  assert.equal(lead.teamLog[0].status, 'sent')
  assert.equal(lead.messages.at(-1).text, 'Verified')
})

test('five original reviewers fix their findings in the same checkout before lead verification', async ctx => {
  const { e, project } = await setup(ctx)
  const tasks = ['Engine', 'Memory', 'Git', 'UI', 'Channels'].map(title => ({
    title, agent: 'codex', brief: 'Review ' + title,
  }))
  const leadCalls = [], checks = [], fixes = []
  e.connect = async t => ({ send: async text => {
    let reply
    if (t.parent) {
      if (text.endsWith('Review ' + t.title)) reply = 'Finding in ' + t.title
      else {
        fixes.push({ id: t.id, text })
        writeFileSync(join(t.cwd, t.title + '.txt'), t.title)
        reply = 'Fixed ' + t.title
      }
    } else if (t.auto.verifying) {
      checks.push(text)
      reply = 'Checked'
    } else if (text.includes('Worker final answers received')) {
      reply = 'Reviewed progress'
    } else if (text.endsWith('全部修复一下。')) {
      const token = text.match(/ABF-[a-f0-9-]+/)?.[0]
      reply = tasks.map((task, i) => token + ' ' + JSON.stringify({ action: 'followup_task', to: i + 2, text: 'Fix ' + task.title })).join('\n')
    } else {
      leadCalls.push(text)
      reply = leadCalls.length === 1 ? delegate(text, tasks) : 'Direct answer'
    }
    t.messages.push({ role: 'agent', text: reply })
  } })
  const id = await e.command('create', { project, agent: 'codex', auto: true, text: '审查一下项目' })
  await settle(e)
  const lead = e.task(id)
  const reviewers = e.state.tasks.filter(t => t.parent === id)
  assert.equal(reviewers.length, 5)
  await e.command('send', { id, text: '全部修复一下。' })
  await settle(e)
  assert.equal(lead.phase, 'review', lead.error)
  assert.equal(lead.summary, true)
  assert.equal(leadCalls.length, 1)
  assert.equal(checks.length, 2)
  assert.equal(fixes.length, 5)
  assert.equal(e.state.tasks.length, 6)
  assert.equal((await git(lead.cwd, 'worktree', 'list', '--porcelain')).match(/^worktree /gm).length, 2)
  assert.deepEqual(lead.teamLog.map(m => m.status), Array(5).fill('sent'))
  for (const child of reviewers) {
    const { text } = fixes.find(f => f.id === child.id)
    assert.match(text, /全部修复一下。/)
    assert.ok(text.includes('Finding in ' + child.title))
    assert.equal(child.branch, lead.branch)
    assert.equal(child.cwd, lead.cwd)
    assert.equal(readFileSync(join(lead.cwd, child.title + '.txt'), 'utf8'), child.title)
    assert.ok(checks[1].includes('Fixed ' + child.title))
  }
  await e.command('send', { id, text: '解释一下修复内容' })
  await settle(e)
  assert.equal(lead.messages.at(-1).text, 'Direct answer')
  assert.equal(lead.summary, true)
  assert.equal(checks.length, 2)
  assert.equal(fixes.length, 5)
})

test('a worker can delegate within the root budget and verify the result before reporting up', async ctx => {
  const { e, project } = await setup(ctx)
  e.maxWorkers = 2
  const checks = [], prompts = []
  e.connect = async t => {
    t.controls = [{ kind: 'reasoning', key: 'effort', value: 'xhigh', options: [] }]
    return { send: async text => {
      prompts.push(text)
      let reply
      if (t.auto?.verifying) {
        checks.push([t.title, text])
        reply = t.parent ? 'Worker verified the change' : 'Lead verified the result'
      } else if (t.title === 'Implement') {
        writeFileSync(join(t.cwd, 'implementation.txt'), 'Done')
        reply = 'Implementation complete'
      } else {
        const title = t.parent ? 'Implement' : 'Component'
        reply = delegate(text, [{ title, brief: title, agent: 'codex' }])
      }
      t.messages.push({ role: 'agent', text: reply })
    } }
  }
  const id = await e.command('create', { project, agent: 'codex', auto: true, text: 'Root' })
  await settle(e)
  const root = e.task(id)
  assert.equal(root.phase, 'review', root.error)
  assert.equal(e.state.tasks.length, 3)
  assert.equal(new Set(e.state.tasks.map(t => t.cwd)).size, 1)
  assert.equal(readFileSync(join(root.cwd, 'implementation.txt'), 'utf8'), 'Done')
  assert.deepEqual(checks.map(c => c[0]), ['Component', 'Root'])
  assert.match(checks[0][1], /Implementation complete/)
  assert.match(checks[1][1], /Worker verified the change/)
  assert.ok(prompts.every(p => p.includes('Proactive multi-agent delegation is active')))
  assert.match(prompts[2], /No new workers are available/)
  assert.ok(e.state.tasks.every(t => t.controls[0].value === 'xhigh'))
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
  for (let n = 0; n < 500 && calls.length < 5; n++) await new Promise(r => setTimeout(r, 10))
  release()
  await settle(e)
  assert.equal(lead.phase, 'review')
  assert.ok(existsSync(join(lead.cwd, 'core.txt')))
  assert.equal(calls.length, 6)
  assert.match(calls[4], /Assignment failed.*B failed/)
  assert.doesNotMatch(calls[4], /A finished/)
  assert.match(calls.at(-1), /Verify the team results/)
  assert.match(calls.at(-1), /A finished/)
  assert.match(calls.at(-1), /B failed/)
})
