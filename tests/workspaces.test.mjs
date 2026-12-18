import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { Engine } from '../build/engine.js'
import { git } from '../build/git.js'

async function until(check) {
  for (let i = 0; i < 600 && !check(); i++) await wait(20)
  assert.ok(check())
}

async function setup(ctx) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-start-'))
  const path = join(dir, 'project')
  mkdirSync(path)
  const run = (...args) => git(path, ...args)
  await run('init', '-qb', 'main')
  await run('config', 'user.name', 'Tester')
  await run('config', 'user.email', 'test@example.invalid')
  await run('config', 'commit.gpgSign', 'false')
  await run('commit', '-m', 'init', '--allow-empty')
  await run('switch', '-c', 'feature/一')
  writeFileSync(join(path, 'setup.cjs'), "require('node:fs').appendFileSync('marker', 'ready')")
  await run('add', '.')
  await run('commit', '-m', 'feature')
  const head = await run('rev-parse', 'HEAD')
  await run('switch', 'main')
  const e = new Engine(dir, process.cwd(), process.execPath, () => {})
  ctx.after(async () => {
    e.shutdown()
    await until(() => !e.jobs.size)
    e.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const project = await e.command('add', { path })
  const turns = []
  e.connect = async t => ({ async send(text) {
    const marker = join(t.cwd, 'marker')
    turns.push({ id: t.id, role: t.role, text, model: t.model, instructions: e.sessionInstructions(t),
      ready: existsSync(marker) && readFileSync(marker, 'utf8') })
    const reply = t.role === 'reviewer' ? JSON.stringify({ issues: ['Missing regression test'] }) : 'ok'
    t.messages.push({ role: 'agent', text: reply })
  } })
  const call = (op, d) => e.command(op, { project, ...d }, true)
  const create = async (workflow, opts = {}) => e.task(await call('create', {
    agent: 'codex', text: 'build', workflow, ...opts,
  }))
  const settle = () => until(() => !e.jobs.size)
  return { e, call, create, settle, path, head, project, turns }
}

test('local branch selection is literal, persists as a default and can be reset per task', async ctx => {
  const { e, call, head, project, create, settle, path } = await setup(ctx)
  const branches = await call('localBranches')
  assert.equal(branches.find(b => b.name === 'feature/一').head, head)
  assert.equal(branches.find(b => b.current).name, 'main')
  for (const bad of ['unknown', 'main~1', '--help', 'main^{commit}', 42]) {
    await assert.rejects(create({ baseBranch: bad }))
    await assert.rejects(call('workflow', { workflow: { baseBranch: bad } }))
  }
  assert.equal(e.state.tasks.length, 0)
  await call('workflow', { workflow: { baseBranch: 'feature/一' } })
  const a = await create({})
  const b = await create({ baseBranch: '' })
  await settle()
  assert.equal(a.start, head)
  assert.equal(a.base, 'feature/一')
  assert.equal(b.base, 'main')
  assert.equal(await git(path, 'branch', '--show-current'), 'main')
  assert.equal(e.project(project).workflow.baseBranch, 'feature/一')
  await assert.rejects(call('merge', { id: a.id }), /feature/)
})

test('initialize once before work, isolate role instructions and models, scope reviews to one sibling', async ctx => {
  const { e, call, create, settle, turns, head, project } = await setup(ctx)
  const workflow = {
    baseBranch: 'feature/一', setupCommand: 'node setup.cjs', rules: 'Common',
    plannerRules: 'Lead only', workerRules: 'Worker only', reviewerRules: 'Reviewer only',
    plannerModel: 'Planner', reviewerModel: 'Review', autoReview: true, maxFixes: 0,
  }
  await call('workflow', { workflow })
  const lead = await create({}, { team: true, template: [
    { title: 'a', agent: 'codex', brief: 'work' }, { title: 'b', agent: 'claude', brief: 'work' },
  ] })
  await settle()
  assert.equal(lead.phase, 'done')
  assert.deepEqual(turns.filter(v => v.role === 'worker').map(v => v.ready), ['ready', 'ready'])
  for (const turn of turns) {
    assert.match(turn.instructions, /Common/)
    const expected = { worker: 'Worker', lead: 'Lead', reviewer: 'Reviewer' }[turn.role]
    assert.deepEqual(turn.instructions.match(/(?:Worker|Reviewer|Lead) only/g), [expected + ' only'])
    if (turn.role !== 'worker') {
      assert.equal(turn.ready, false)
      assert.equal(turn.model, turn.role === 'lead' ? 'Planner' : 'Review')
    }
  }
  const [a, b] = e.state.tasks.filter(t => t.parent === lead.id)
  assert.equal(a.start, head)
  assert.equal(a.setupRun.status, 'passed')
  assert.deepEqual(e.state.tasks.find(t => t.origin === a.id).reviewResult.issues, ['Missing regression test'])
  await assert.rejects(call('reviewSettings', { id: a.id, reviewer: 'missing', enabled: false, maxFixes: 0 }))
  await call('reviewSettings', { id: a.id, reviewer: 'claude', enabled: false, maxFixes: 1 })
  assert.equal(a.workflow.autoReview, false)
  assert.equal(a.workflow.reviewerModel, undefined)
  assert.equal(b.workflow.reviewerModel, 'Review')
  assert.equal(b.workflow.autoReview, true)
  assert.equal(e.project(project).workflow.autoReview, true)
  await call('send', { id: a.id, text: 'next' })
  await settle()
  assert.equal(turns.at(-1).id, a.id)
  assert.equal(turns.at(-1).ready, 'ready')
  assert.equal(e.state.tasks.filter(t => t.origin === a.id).length, 1)
})

test('invalid setup rejected, errors block ACP, editing or skipping unblocks the original task', async ctx => {
  const { call, create, settle, turns } = await setup(ctx)
  for (const bad of [{ setupCommand: 'touch X; false' }, { workerRules: 5 }, { reviewerModel: true }])
    await assert.rejects(create(bad))
  const task = await create({ setupCommand: 'node -e "console.error(123);process.exit(3)"' })
  await settle()
  assert.equal(task.phase, 'failed')
  assert.equal(turns.length, 0)
  assert.match(task.setupRun.output, /退出码 3.*123/s)
  await call('setupSettings', { id: task.id, setupCommand: 'node --version' })
  await call('resume', { id: task.id })
  await settle()
  assert.equal(task.setupRun.status, 'passed')
  assert.equal(turns.length, 1)
  await assert.rejects(call('setupSettings', { id: task.id, setupCommand: '' }))
  const other = await create({ setupCommand: 'node -e "setInterval(()=>{},10000)"' })
  await until(() => other.setupRun?.status === 'running')
  await call('stop', { id: other.id })
  await settle()
  assert.equal(other.setupRun.status, 'cancelled')
  await call('setupSettings', { id: other.id, setupCommand: '' })
  await call('resume', { id: other.id })
  await settle()
  assert.equal(other.phase, 'review')
  assert.equal(turns.length, 2)
})

test('competition proposals and judge start at the chosen commit', async ctx => {
  const { e, create, settle, head } = await setup(ctx)
  const lead = await create({ baseBranch: 'feature/一', reviewerRules: 'Judge rules' }, {
    team: true, contenders: [{ agent: 'codex' }, { agent: 'claude' }],
  })
  await settle()
  for (const t of e.state.tasks) {
    assert.equal(t.start, head)
    assert.equal(t.base, 'feature/一')
  }
  assert.match(e.sessionInstructions(lead), /Judge rules/)
})

test('archived workspace scan preserves locked, dirty, dependent and unmerged worktrees and rechecks the selection', async ctx => {
  const { e, call, create, settle } = await setup(ctx)
  const [ready, changed, locked, unmerged, active, dependent, removed] =
    await Promise.all(Array.from({ length: 7 }, () => create({ baseBranch: 'feature/一' })))
  await settle()
  for (const task of [ready, changed, locked, unmerged, dependent, removed]) {
    await call('session', { action: task === changed ? 'fold' : 'archive', id: task.id })
  }
  active.after = dependent.id
  await git(locked.cwd, 'worktree', 'lock', '--reason', 'keep', locked.cwd)
  await git(unmerged.cwd, 'commit', '--allow-empty', '-m', 'new work')
  const ids = [ready, changed, locked, unmerged, active, dependent, removed].map(t => t.id)
  const clean = (action, choices = ids) => call('archiveWorkspaces', { action, ids: choices })
  const scan = await clean('preview')
  assert.deepEqual(scan.map(r => r.status), ['ready', 'ready', 'skipped', 'skipped', 'skipped', 'skipped', 'ready'])
  assert.match(scan[2].reason, /锁定/)
  assert.match(scan[3].reason, /未合并/)
  assert.match(scan[5].reason, /依赖/)
  assert.ok(existsSync(ready.cwd))
  await call('session', { action: 'restore', id: removed.id })
  writeFileSync(join(changed.cwd, 'local.txt'), 'keep')
  const cwd = ready.cwd
  const result = await clean('release')
  assert.deepEqual(result.map(r => r.status), ['released', ...Array(6).fill('skipped')])
  assert.equal(ready.cwd, '')
  assert.equal(existsSync(cwd), false)
  assert.equal(readFileSync(join(changed.cwd, 'local.txt'), 'utf8'), 'keep')
  assert.equal(existsSync(removed.cwd), true)
  await call('session', { action: 'restore', id: ready.id })
  await call('send', { id: ready.id, text: 'continue' })
  await settle()
  assert.equal(ready.phase, 'review')
  assert.equal(ready.cwd, cwd)
  assert.equal(await git(ready.cwd, 'branch', '--show-current'), ready.branch)
  assert.equal(e.cleaning.size, 0)
  await assert.rejects(clean('release', [ready.id, ready.id]))
  await assert.rejects(e.command('archiveWorkspaces', { action: 'release', ids }))
})

test('cleanup excludes ignored and index-hidden files and a running side chat', async ctx => {
  const { e, call, create, settle, path } = await setup(ctx)
  const task = await create({ baseBranch: 'feature/一' })
  await settle()
  const id = task.id
  await call('session', { action: 'fold', id })
  const reason = async () => (await call('archiveWorkspaces', { action: 'preview', ids: [id] }))[0].reason
  writeFileSync(join(path, '.git/info/exclude'), 'local.log\n')
  writeFileSync(join(task.cwd, 'local.log'), 'keep')
  assert.match(await reason(), /忽略/)
  rmSync(join(task.cwd, 'local.log'))
  await git(task.cwd, 'update-index', '--assume-unchanged', 'setup.cjs')
  assert.match(await reason(), /跳过检查/)
  await git(task.cwd, 'update-index', '--no-assume-unchanged', 'setup.cjs')
  await call('session', { action: 'restore', id })
  await call('adapter', { name: 'offline', exe: process.execPath, args: [join(process.cwd(), 'tests/fake.mjs')] })
  await call('sidechat', { id, agent: e.state.agents.at(-1).id, action: 'send', text: 'hold-test' })
  await call('session', { action: 'fold', id })
  assert.match(await reason(), /侧聊/)
  await call('sidechat', { id, action: 'stop' })
  assert.equal(await reason(), undefined)
})
