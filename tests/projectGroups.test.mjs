import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { Engine } from '../build/engine.js'
import { git } from '../build/git.js'

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-groups-'))
  const e = new Engine(dir, process.cwd(), process.execPath, () => {})
  t.after(async () => {
    e.shutdown()
    for (let n = 0; e.jobs.size && n < 400; n++) await wait(25)
    e.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const ids = []
  for (const name of ['api', 'web', 'unrelated']) {
    const root = join(dir, name)
    mkdirSync(root)
    await git(root, 'init', '-qb', 'main')
    await git(root, 'config', 'user.name', 'Local')
    await git(root, 'config', 'user.email', 'local@example.invalid')
    await git(root, 'config', 'commit.gpgSign', 'false')
    await git(root, 'commit', '--allow-empty', '-m', name)
    const id = await e.command('add', { path: root })
    await e.command('workflow', { project: id, workflow: {
      executor: 'codex', model: 'local', workerRules: name, codexMode: 'agent-full-access',
      testCommand: 'npm test', setupCommand: 'npm ci', autoReview: true, autoCI: true,
    } })
    ids.push(id)
  }
  const call = d => e.command('projectGroup', d, true)
  const save = { action: 'save', name: 'Product', projects: ids.slice(0, 2) }
  const id = await call(save)
  const dispatch = {
    action: 'dispatch', revision: 1, id, mode: 'read-only', text: 'check contract', request: randomUUID(),
    members: save.projects.map((project, i) => ({
      project, branch: 'main', agent: i ? 'claude' : 'codex', extra: i ? 'web-only' : 'api-only',
    })),
  }
  return { dir, e, ids, id, save, call, dispatch }
}

test('saved groups validate opened Git projects and stale revisions and never delete the repositories', async t => {
  const { e, ids, id, call, save, dispatch } = await setup(t)
  await assert.rejects(e.command('projectGroup', save))
  for (const invalid of [{ name: 'Product' }, { name: ' ' }, { projects: [ids[0], ids[0]] },
    { projects: [ids[0], 'chat'] }, { projects: [ids[0]] }])
    await assert.rejects(call({ ...save, name: 'next', ...invalid }))
  await call({ ...save, id, revision: 1, name: 'next' })
  const saved = JSON.parse(e.db.prepare('SELECT data FROM state WHERE id=1').get().data)
  assert.equal(saved.projectGroups[0].name, 'next')
  assert.equal(saved.projectGroups[0].revision, 2)
  await assert.rejects(call(dispatch), /已更改/)
  await assert.rejects(call({ action: 'delete', id, revision: 1 }), /已更改/)
  await call({ action: 'delete', id, revision: 2 })
  assert.equal(e.state.projectGroups.length, 0)
  assert.equal(e.state.projects.length, 3)
  assert.equal(e.state.tasks.length, 0)
})

test('a stale branch, changed group, missing project or foreign target creates no partial batch', async t => {
  const { e, call, id, ids, save, dispatch } = await setup(t)
  const [a, b] = dispatch.members
  for (const invalid of [{ mode: 'agent-full-access' }, { text: '' }, { members: [a, a] },
    { members: [a, { ...b, project: ids[2] }] }, { members: [a, { ...b, agent: 'missing' }] },
    { members: [a, { ...b, branch: 'main~1' }] }])
    await assert.rejects(call({ ...dispatch, ...invalid }))
  const p = e.project(b.project)
  p.removed = true
  await assert.rejects(call(dispatch), /已打开/)
  p.removed = false
  p.workflow.baseBranch = 'missing'
  await assert.rejects(call({ ...dispatch, members: [a, { ...b, branch: 'missing' }] }), /无法读取/)
  p.workflow.baseBranch = 'main'
  const pending = call(dispatch)
  await call({ ...save, id, revision: 1, projects: [ids[0], ids[2]] })
  await assert.rejects(pending, /已更改/)
  assert.equal(e.state.tasks.length, 0)
  assert.equal(e.jobs.size, 0)
})

test('a single batch pins commits, de-duplicates parallel submissions and scopes each prompt and status', async t => {
  const { e, ids, id, call, dispatch } = await setup(t)
  const turns = []
  e.connect = async task => ({ async send(text) {
    turns.push({ id: task.id, text, system: e.sessionInstructions(task) })
    writeFileSync(join(task.cwd, 'same-name.txt'), text)
    task.messages.push({ role: 'agent', text: 'done' })
  } })
  const pump = e.pump.bind(e)
  e.pump = () => {}
  const results = await Promise.allSettled([call(dispatch), call(dispatch)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.match(results.find(r => r.status === 'rejected').reason.message, /已经分派/)
  assert.equal(e.state.tasks.length, 2)
  const tasks = e.state.tasks.slice()
  const path = e.project(ids[0]).path
  const head = await git(path, 'rev-parse', 'HEAD')
  await git(path, 'commit', '--allow-empty', '-m', 'move while queued')
  const unrelated = e.create(ids[2], 'codex', 'other', 'read')
  e.pump = pump
  pump()
  for (let i = 0; i < 400 && e.jobs.size; ++i) await wait(25)
  assert.equal(e.jobs.size, 0)
  assert.equal(tasks.find(t => t.project === ids[0]).start, head)
  assert.notEqual(tasks[0].cwd, tasks[1].cwd)
  for (const task of tasks) {
    assert.equal(task.phase, 'review')
    assert.equal(task.batch.id, dispatch.request)
    assert.equal(task.batch.head, task.start)
    assert.equal(task.workflow.codexMode, 'read-only')
    assert.equal(task.workflow.setupCommand, undefined)
    assert.equal(task.workflow.testCommand, undefined)
    assert.equal(task.workflow.autoReview, undefined)
    assert.equal(task.workflow.autoCI, undefined)
    assert.equal(task.model, task.agent === 'codex' ? 'local' : undefined)
    const turn = turns.find(r => r.id === task.id)
    const own = e.project(task.project).name
    assert.equal(turn.text, 'check contract\n\nRepository-specific requirements\n' + own + '-only')
    assert.match(turn.system, new RegExp('Rules for your role\\n' + own))
  }
  const report = await e.command('insights', { project: id })
  assert.deepEqual(Object.keys(report.stats).sort(), tasks.map(t => t.id).sort())
  assert.equal(report.overlaps.length, 0)
  assert.equal(report.stats[unrelated.id], undefined)
  await call({ action: 'delete', id, revision: 1 })
  assert.equal(e.state.tasks.length, 3)
})
