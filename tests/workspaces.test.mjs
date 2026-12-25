import { ghPath, writeCli } from './cli-fixture.mjs'
import { offline, removeOffline } from './offline.mjs'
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

async function setup(ctx, prefix = 'abf-start-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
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
  const e = new Engine(dir, offline(dir), process.execPath, () => {})
  ctx.after(async () => {
    e.shutdown()
    await until(() => !e.jobs.size)
    e.db.close()
    return removeOffline(dir)
  })
  const project = await e.command('add', { path })
  const turns = []
  e.connect = async t => ({ async send(text) {
    const marker = join(t.cwd, 'marker')
    turns.push({ id: t.id, role: t.role, text, model: t.model, instructions: e.sessionInstructions(t),
      ready: existsSync(marker) && readFileSync(marker, 'utf8') })
    t.messages.push({ role: 'agent', text: 'ok' })
  } })
  const call = (op, d) => e.command(op, { project, ...d }, true)
  const create = async (workflow, opts = {}) => e.task(await call('create', {
    agent: 'codex', text: 'build', workflow, ...opts,
  }))
  const settle = () => until(() => !e.jobs.size)
  return { e, call, create, settle, path, head, project, turns }
}

test('a failed checkout retries the owned branch and ignores inherited repository selectors', async ctx => {
  const { create, settle, call, path } = await setup(ctx)
  writeFileSync(join(path, '.gitattributes'), 'sample filter=checkout-test\n')
  writeFileSync(join(path, 'sample'), 'test\n')
  await git(path, 'add', '.gitattributes', 'sample')
  await git(path, 'commit', '-qm', 'checkout fixture')
  await git(path, 'config', 'filter.checkout-test.required', 'true')
  await git(path, 'config', 'filter.checkout-test.smudge', 'false')
  const task = await create({})
  await settle()
  assert.equal(task.phase, 'failed')
  assert.equal(await git(path, 'rev-parse', task.branch), task.start)
  const blank = await create({}, { text: '' })
  assert.equal(blank.phase, 'ready')
  assert.ok(blank.error)
  await git(path, 'config', 'filter.checkout-test.smudge', 'cat')
  await call('send', { id: blank.id, text: 'start' })
  await call('send', { id: task.id, text: 'retry' })
  await settle()
  assert.equal(blank.phase, 'review', blank.error)
  assert.equal(await git(blank.cwd, 'branch', '--show-current'), blank.branch)
  assert.equal(task.phase, 'review', task.error)
  const old = process.env.GIT_DIR
  try {
    process.env.GIT_DIR = join(path, '.git')
    assert.equal(await git(task.cwd, 'branch', '--show-current'), task.branch)
  } finally {
    if (old === undefined) delete process.env.GIT_DIR
    else process.env.GIT_DIR = old
  }
})

test('offline npm setup and test work in a checkout with spaces and Unicode', async ctx => {
  const { path, create, settle, turns } = await setup(ctx, 'abf-中文 项目-')
  const manifest = { name: 'local-fixture', version: '1.0.0' }
  writeFileSync(join(path, 'package.json'), JSON.stringify({ ...manifest, scripts: { test: 'node --version' } }))
  writeFileSync(join(path, 'package-lock.json'), JSON.stringify({ ...manifest, lockfileVersion: 3, packages: { '': manifest } }))
  await git(path, 'add', '.')
  await git(path, 'commit', '-qm', 'offline npm project')
  for (const npm of process.platform === 'win32' ? ['npm', 'npm.cmd'] : ['npm']) {
    const task = await create({ setupCommand: npm + ' ci --offline --no-audit', testCommand: npm + ' test --offline' })
    await settle()
    assert.match(task.cwd, /中文 项目/)
    assert.equal(task.setupRun.status, 'passed', task.setupRun.output)
    assert.equal(task.testRun.status, 'passed', task.testRun.output)
    assert.equal(turns.filter(turn => turn.id === task.id).length, 1)
  }
  const failed = await create({ testCommand: 'npm run missing-script --offline' })
  await settle()
  assert.equal(failed.testRun.status, 'failed')
  assert.match(failed.testRun.output, /missing-script/)
})

test('failed process starts leave setup editable and local tests settled', async ctx => {
  const { create, settle, call, turns } = await setup(ctx)
  const bad = process.platform === 'win32' ? 'unsupported.cmd' : 'missing-abf-executable'
  const task = await create({ setupCommand: bad, testCommand: 'missing-abf-executable' })
  await settle()
  assert.equal(task.setupRun.status, 'failed')
  assert.match(task.setupRun.output, /EINVAL|ENOENT/)
  assert.equal(turns.length, 0)
  await call('setupSettings', { id: task.id, setupCommand: 'node --version' })
  await call('send', { id: task.id, text: 'retry' })
  await settle()
  assert.equal(task.setupRun.status, 'passed')
  assert.equal(task.testRun.status, 'failed')
  assert.match(task.testRun.output, /ENOENT/)
  assert.equal(task.phase, 'review')
})

test('stopping setup keeps the queued desktop follow-up and cancels the command', async ctx => {
  const { create, settle, call, turns } = await setup(ctx)
  const task = await create({ setupCommand: 'node -e "setInterval(() => {}, 1000)"' })
  await until(() => task.setupRun?.status === 'running')
  await call('send', { id: task.id, text: '补充要求', quotes: ['引用'] })
  await call('stop', { id: task.id })
  await settle()
  assert.equal(task.setupRun.status, 'cancelled')
  assert.equal(turns.length, 0)
  assert.deepEqual(task.messages.find(m => m.draftText === '补充要求').quotes, ['引用'])
})

test('a blank task opens its checkout and waits for the first message before setup and execution', async ctx => {
  const { call, create, settle, turns, head } = await setup(ctx)
  const task = await create({ baseBranch: 'feature/一', setupCommand: 'node setup.cjs' }, { text: ' \n ' })
  const { id, cwd } = task
  assert.equal(task.phase, 'ready')
  assert.ok(task.title)
  assert.equal(task.start, head)
  assert.equal(await git(cwd, 'branch', '--show-current'), task.branch)
  assert.deepEqual(task.messages, [])
  assert.equal(task.setupRun, undefined)
  assert.equal(turns.length, 0)
  await assert.rejects(call('send', { id, text: ' ' }), /请输入消息/)
  await call('send', { id, text: '  检查布局  ' })
  await settle()
  assert.equal(task.cwd, cwd)
  assert.equal(task.title, '检查布局')
  assert.equal(task.phase, 'review')
  assert.deepEqual(turns.map(t => [t.text, t.ready]), [['检查布局', 'ready']])
})

test('a blank team keeps its template and custom title through restart until the first request', async ctx => {
  const { e, call, create } = await setup(ctx)
  const template = [{ title: 'A', agent: 'codex', brief: 'Review' }]
  const { id } = await create({}, { team: true, text: '', template, manual: true })
  await call('session', { id, action: 'rename', title: '自定义名称' })
  e.shutdown()
  const next = new Engine(e.dir, e.root, e.host, () => {})
  try {
    const task = next.task(id)
    assert.equal(task.phase, 'ready')
    assert.equal(next.state.tasks.length, 1)
    await next.command('send', { id, text: 'Check layout' })
    assert.equal(task.phase, 'plan')
    assert.equal(task.title, '自定义名称')
    assert.match(task.steps[0].brief, /^Review\nOriginal request\nCheck layout$/)
    assert.equal(next.state.tasks.length, 1)
  } finally {
    next.shutdown()
    next.db.close()
  }
})

test('an image alone starts a request and stays attached to the first message', async ctx => {
  const { create, settle, turns } = await setup(ctx)
  const images = [{ preview: 'data:image/jpeg;base64,/9j/AA==', data: '/9j/AA==' }]
  const task = await create({}, { text: '', images })
  await settle()
  assert.equal(task.phase, 'review')
  assert.equal(task.messages[0].images.length, 1)
  assert.deepEqual(turns.map(t => t.text), ['Please examine the attached image.'])
})

test('a blank task can release its archived checkout and reopen it on the first request', async ctx => {
  const { call, create, settle, turns } = await setup(ctx)
  const task = await create({}, { text: '', auto: true })
  const { id, branch, cwd } = task
  await call('session', { id, action: 'archive' })
  const [row] = await call('archiveWorkspaces', { action: 'release', ids: [id] })
  assert.equal(row.status, 'released', row.reason)
  assert.equal(existsSync(cwd), false)
  await call('session', { id, action: 'restore' })
  await call('send', { id, text: 'First request' })
  await settle()
  assert.equal(await git(cwd, 'branch', '--show-current'), branch)
  assert.equal(turns.length, 1)
  assert.match(turns[0].text, /ABF_AUTO_.*First request$/s)
})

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
})

test('starting branches follow session archive and restore within each project', async ctx => {
  const { e, call, create, settle, path, project } = await setup(ctx)
  const task = await create({ baseBranch: 'feature/一' })
  const active = await create({})
  await settle()
  await git(path, 'branch', 'relay/manual')
  const other = await e.command('add', { path: active.cwd })
  const names = async (id = project) => (await call('localBranches', { project: id })).map(b => b.name)
  const before = await names()
  assert.deepEqual(before, [task.branch, active.branch, 'feature/一', 'main', 'relay/manual'])
  for (const action of ['fold', 'archive']) {
    await call('session', { action, id: task.id })
    assert.deepEqual(await names(), before.filter(name => name !== task.branch))
    assert.ok((await names(other)).includes(task.branch))
    assert.equal(await git(path, 'rev-parse', 'refs/heads/' + task.branch), task.start)
    await call('session', { action: 'restore', id: task.id })
    assert.deepEqual(await names(), before)
  }
})

test('initialize each team workspace once and isolate role instructions and models', async ctx => {
  const { e, call, create, settle, turns, head } = await setup(ctx)
  const workflow = {
    baseBranch: 'feature/一', setupCommand: 'node setup.cjs', rules: 'Common',
    plannerRules: 'Lead only', workerRules: 'Worker only',
    plannerModel: 'Planner', maxFixes: 0,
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
    const expected = { worker: 'Worker', lead: 'Lead' }[turn.role]
    assert.deepEqual(turn.instructions.match(/(?:Worker|Lead) only/g), [expected + ' only'])
    if (turn.role !== 'worker') {
      assert.equal(turn.ready, false)
      assert.equal(turn.model, 'Planner')
    }
  }
  const children = e.state.tasks.filter(t => t.parent === lead.id)
  assert.equal(lead.steps, undefined)
  assert.equal(children.length, 2)
  for (const child of children) {
    assert.equal(child.start, head)
    assert.deepEqual(child.setupRun, { status: 'passed' })
  }
  const [a] = children
  await call('send', { id: a.id, text: 'next' })
  await settle()
  assert.equal(turns.at(-1).id, a.id)
  assert.equal(turns.at(-1).ready, 'ready')
  assert.equal(e.state.tasks.length, 3)
})

test('invalid setup rejected, errors block ACP, editing or skipping allows a new instruction', async ctx => {
  const { call, create, settle, turns } = await setup(ctx)
  for (const bad of [{ setupCommand: 'touch X; false' }, { workerRules: 5 }, { plannerModel: true }])
    await assert.rejects(create(bad))
  const task = await create({ setupCommand: 'node -e "console.error(123);process.exit(3)"' })
  await settle()
  assert.equal(task.phase, 'failed')
  assert.equal(turns.length, 0)
  assert.match(task.setupRun.output, /退出码 3.*123/s)
  await call('setupSettings', { id: task.id, setupCommand: 'node --version' })
  await call('send', { id: task.id, text: 'new instruction' })
  await settle()
  assert.equal(task.setupRun.status, 'passed')
  assert.equal(turns.length, 1)
  await assert.rejects(call('setupSettings', { id: task.id, setupCommand: '' }))
  const other = await create({ setupCommand: 'node -e "process.exit(3)"' })
  await settle()
  assert.equal(other.setupRun.status, 'failed')
  await call('setupSettings', { id: other.id, setupCommand: '' })
  await call('send', { id: other.id, text: 'new instruction' })
  await settle()
  assert.equal(other.phase, 'review')
  assert.equal(turns.length, 2)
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

test('archived cleanup refreshes stale PRs without launching work and rechecks reopened PRs', async ctx => {
  const { e, call, create, settle, turns } = await setup(ctx)
  const task = await create({ autoCI: true, autoFeedback: true })
  await settle()
  const { id, cwd } = task
  const pr = { url: 'https://github.com/team/app/pull/9', number: 9, state: 'OPEN',
    headRefOid: task.start, statusCheckRollup: [{ name: 'test', conclusion: 'FAILURE' }] }
  task.pr = { ...pr }
  const path = process.env.PATH
  process.env.PATH = ghPath(e.dir)
  ctx.after(() => { process.env.PATH = path })
  const mock = state => writeCli(join(e.dir, 'gh'), '#!/bin/sh\n[ "$1" = pr ] || exit 1\n' +
    (state ? "echo '" + JSON.stringify({ ...pr, state }) + "'\n" : 'exit 1\n'), { mode: 0o755 })
  const check = async action => (await call('archiveWorkspaces', { action, ids: [id] }))[0]
  await call('session', { id, action: 'fold' })
  mock('OPEN')
  assert.match((await check('preview')).reason, /仍然开放/)
  await call('session', { id, action: 'archive' })
  mock('CLOSED')
  assert.equal((await check('preview')).status, 'ready')
  assert.equal(task.pr.state, 'CLOSED')
  for (const state of ['OPEN', 'UNKNOWN', null]) {
    mock(state)
    assert.equal((await check('release')).status, 'skipped')
    assert.ok(existsSync(cwd))
    assert.equal(task.pr.state, 'OPEN')
  }
  mock('MERGED')
  assert.equal((await check('release')).status, 'released')
  assert.equal(task.pr.state, 'MERGED')
  assert.equal(existsSync(cwd), false)
  assert.equal(turns.length, 1)
  assert.equal(task.handledFeedback, undefined)
  assert.equal(task.phase, 'review')
  assert.equal(e.cleaning.size + e.busy.size, 0)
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
  await assert.rejects(call('sidechat', { id, action: 'send', text: 'hold-test' }), /不可用/)
  await call('session', { action: 'restore', id })
  await call('sidechat', { id, agent: e.state.agents.at(-1).id, action: 'send', text: 'hold-test' })
  // Simulate a stale archive with a live side chat from the previous lifecycle.
  task.folded = true
  assert.match(await reason(), /侧聊/)
  await call('session', { action: 'archive', id })
  assert.equal(await reason(), undefined)
})
