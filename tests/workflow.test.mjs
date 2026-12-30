import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
      t.messages.push({ role: 'agent', text: 'ok' })
    },
  })
  return { e, project, prompts }
}

async function settle(e) {
  for (let i = 0; i < 500 && e.jobs.size; i++) await new Promise((r) => setTimeout(r, 20))
  assert.equal(e.jobs.size, 0)
}

test('removed task options cannot start teammates, run commands or inject project rules', async ctx => {
  const { e, project, prompts } = await setup(ctx)
  const legacy = {
    rules: 'retired project rules', workerRules: 'retired worker rules',
    setupCommand: 'node setup.cjs', testCommand: 'node setup.cjs', autoCI: true, autoFeedback: true,
  }
  const p = e.project(project)
  p.workflow = { ...legacy, planner: 'claude', executor: 'claude' }
  writeFileSync(join(p.path, 'setup.cjs'), "require('node:fs').writeFileSync('marker', 'ran')")
  await git(p.path, 'add', 'setup.cjs')
  await git(p.path, 'commit', '-qm', 'legacy command fixture')
  const id = await e.command('create', { project, agent: 'codex', text: 'inspect', workflow: legacy,
    team: true, manual: true, template: [{ title: 'A', agent: 'claude', brief: 'review' }] })
  await settle(e)
  const task = e.task(id)
  assert.equal(task.phase, 'review', task.error)
  assert.equal(task.agent, 'codex')
  assert.equal(task.role, 'worker')
  assert.equal(task.auto, undefined)
  assert.equal(e.state.tasks.length, 1)
  assert.equal(prompts.length, 1)
  assert.doesNotMatch(prompts[0].instructions, /retired/)
  assert.equal(existsSync(join(task.cwd, 'marker')), false)
  for (const key of Object.keys(legacy)) assert.ok(!(key in task.workflow))
})

test('task-specific provider, permissions and branch are validated without saving defaults', async ctx => {
  const { e, project } = await setup(ctx)
  for (const workflow of [{ planner: 'missing' }, { executor: 'missing' }, { codexMode: 'invalid' }, { baseBranch: 5 }])
    await assert.rejects(e.command('create', { project, agent: 'codex', workflow }))
  assert.equal(e.state.tasks.length, 0)
  const id = await e.command('create', { project, agent: 'codex', auto: true, text: 'review',
    workflow: { planner: 'claude', executor: 'codex', codexMode: 'read-only' } })
  await settle(e)
  const task = e.task(id)
  assert.equal(task.agent, 'claude')
  assert.equal(task.workflow.executor, 'codex')
  assert.equal(task.workflow.codexMode, 'read-only')
  assert.equal(e.project(project).workflow, undefined)
})
