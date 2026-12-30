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
  writeFileSync(join(path, 'feature.txt'), 'feature')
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
    turns.push({ id: t.id, text })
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

test('a blank task opens its checkout and waits for the first message before execution', async ctx => {
  const { call, create, settle, turns, head } = await setup(ctx)
  const task = await create({ baseBranch: 'feature/一' }, { text: ' \n ' })
  const { id, cwd } = task
  assert.equal(task.phase, 'ready')
  assert.ok(task.title)
  assert.equal(task.start, head)
  assert.equal(await git(cwd, 'branch', '--show-current'), task.branch)
  assert.deepEqual(task.messages, [])
  assert.equal(turns.length, 0)
  await assert.rejects(call('send', { id, text: ' ' }), /请输入消息/)
  await call('send', { id, text: '  检查布局  ' })
  await settle()
  assert.equal(task.cwd, cwd)
  assert.equal(task.title, '检查布局')
  assert.equal(task.phase, 'review')
  assert.deepEqual(turns.map(t => t.text), ['检查布局'])
})

test('a blank task keeps its custom title through restart', async ctx => {
  const { e, call, create } = await setup(ctx)
  const { id } = await create({}, { text: '' })
  await call('session', { id, action: 'rename', title: '自定义名称' })
  e.shutdown()
  const next = new Engine(e.dir, e.root, e.host, () => {})
  try {
    const task = next.task(id)
    assert.equal(task.phase, 'ready')
    assert.equal(next.state.tasks.length, 1)
    assert.equal(task.title, '自定义名称')
    assert.equal(next.jobs.size, 0)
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
  assert.ok(turns[0].text.endsWith('First request'))
})

test('local branch selection is literal and scoped to one task', async ctx => {
  const { e, call, head, project, create, settle, path } = await setup(ctx)
  const branches = await call('localBranches')
  assert.equal(branches.find(b => b.name === 'feature/一').head, head)
  assert.equal(branches.find(b => b.current).name, 'main')
  for (const bad of ['unknown', 'main~1', '--help', 'main^{commit}', 42]) {
    await assert.rejects(create({ baseBranch: bad }))
  }
  assert.equal(e.state.tasks.length, 0)
  const a = await create({ baseBranch: 'feature/一' })
  const b = await create({ baseBranch: '' })
  await settle()
  assert.equal(a.start, head)
  assert.equal(a.base, 'feature/一')
  assert.equal(b.base, 'main')
  assert.equal(await git(path, 'branch', '--show-current'), 'main')
  assert.equal(e.project(project).workflow, undefined)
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
  const task = await create({})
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
  await git(task.cwd, 'update-index', '--assume-unchanged', 'feature.txt')
  assert.match(await reason(), /跳过检查/)
  await git(task.cwd, 'update-index', '--no-assume-unchanged', 'feature.txt')
  await assert.rejects(call('sidechat', { id, action: 'send', text: 'hold-test' }), /不可用/)
  await call('session', { action: 'restore', id })
  await call('sidechat', { id, agent: e.state.agents.at(-1).id, action: 'send', text: 'hold-test' })
  // Simulate a stale archive with a live side chat from the previous lifecycle.
  task.folded = true
  assert.match(await reason(), /侧聊/)
  await call('session', { action: 'archive', id })
  assert.equal(await reason(), undefined)
})
