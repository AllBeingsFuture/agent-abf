import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { insights } from '../build/insights.js'
import { taskStatus } from '../build/taskStatus.js'

test('display state reflects active work, pauses, approvals, CI, review and inactivity without changing the task', () => {
  const t = Object.freeze({ phase: 'review', pr: { state: 'OPEN', ci: 'failed' } })
  assert.equal(taskStatus(t).label, 'CI 失败')
  const status = (extra) => taskStatus({ ...t, ...extra })
  assert.equal(status({ phase: 'waiting' }).label, '等待授权')
  assert.equal(status({ phase: 'paused' }).label, '已暂停')
  assert.equal(status({ phase: 'failed', error: 'rate_limit_exceeded' }).label, '额度或速率受限')
  assert.equal(status({ phase: 'done' }).lane, 3)
  assert.equal(status({ phase: 'team' }).label, '协作中')
  assert.equal(status({ pr: undefined }).label, '待验收')
  assert.equal(status({ phase: 'running', testRun: { status: 'running' } }).label, '测试中')
  assert.equal(status({ phase: 'running', lastActivity: 1 }).label, '疑似卡住')
  assert.equal(status({ phase: 'running', lastActivity: Date.now(), fixCount: 2 }).lane, 1)
  assert.equal(status({ testRun: { status: 'failed' } }).label, '本地测试失败')
  assert.equal(status({ pr: { state: 'OPEN', review: 'CHANGES_REQUESTED' } }).lane, 0)
  assert.equal(status({ pr: { state: 'OPEN', mergeable: 'CONFLICTING' } }).lane, 0)
  assert.equal(status({ pr: { state: 'CLOSED', ci: 'failed' } }).lane, 2)
})

test('merge readiness requires matching clean worktree and recent positive evidence from GitHub', () => {
  const now = Date.now()
  const pr = {
    state: 'OPEN', ci: 'passed', review: 'APPROVED', isDraft: false, mergeStateStatus: 'CLEAN',
    mergeable: 'MERGEABLE', checkedAt: now, headRefOid: 'a',
  }
  const ready = (patch, local) => !!taskStatus(
    { phase: 'review', pr: { ...pr, ...patch } }, { cleanHead: 'a', measured: now, ...local }, now,
  ).ready
  assert.equal(ready(), true)
  for (const patch of [{ ci: 'none' }, { ci: 'pending' }, { feedback: 'revise this' }, { review: '暂无审查' }, { isDraft: true },
    { mergeStateStatus: 'BLOCKED' }, { mergeable: 'UNKNOWN' }, { checkedAt: now - 301000 }])
    assert.equal(ready(patch), false)
  for (const local of [{ cleanHead: undefined }, { cleanHead: 'b' }, { measured: now - 31000 }])
    assert.equal(ready({}, local), false)
})

async function fixture(ctx, id) {
  const cwd = await mkdtemp(join(tmpdir(), 'abf-stat-'))
  ctx.after(() => rm(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf-8' }).trim()
  await writeFile(join(cwd, '源\t码.ts'), 'v1\n')
  await writeFile(join(cwd, '.gitignore'), 'ignored\n')
  git('init', '-b', 'main')
  git('config', 'user.name', 'test')
  git('config', 'user.email', 'test@example.org')
  git('add', '.')
  git('commit', '-m', 'base')
  const t = { cwd, id, role: 'worker', branch: 'main', start: git('rev-parse', 'HEAD'), phase: 'review', project: 'p' }
  await writeFile(join(cwd, '源\t码.ts'), 'v2\nnew\n')
  await writeFile(join(cwd, 'ignored'), 'ignored')
  git('commit', '-am', 'update')
  return { t, git }
}

test('overlap detection reports committed and untracked paths scoped to active workers of one project', async ctx => {
  const a = await fixture(ctx, 'a')
  const b = await fixture(ctx, 'b')
  const state = { tasks: [a.t, b.t, { ...a.t, id: 'c', project: 'other' },
    { ...a.t, id: 'd', archived: true }, { ...a.t, id: 'e', phase: 'done' },
    { ...a.t, id: 'f', role: 'lead' }] }
  const clean = await insights(state)
  assert.deepEqual(clean.overlaps, [{ path: '源\t码.ts', ids: ['a', 'b'] }])
  assert.equal(clean.stats.a.cleanHead, a.git('rev-parse', 'HEAD'))
  assert.equal(clean.stats.a.added, 2)
  assert.equal(clean.stats.a.removed, 1)
  assert.equal(clean.partial, false)
  for (const { t } of [a, b]) await writeFile(join(t.cwd, 'new\nfile'), 'hello')
  const before = a.git('status', '--porcelain')
  const result = await insights(state, 'p')
  assert.equal(result.stats.a.files, 2)
  assert.equal(result.stats.a.cleanHead, undefined)
  assert.equal(result.stats.a.untracked, 1)
  assert.equal(result.stats.c, undefined)
  assert.equal(result.overlaps.length, 2)
  assert.deepEqual(result.overlaps.find(item => item.path === 'new\nfile')?.ids, ['a', 'b'])
  assert.equal(a.git('status', '--porcelain'), before)
  const mismatch = await insights({ tasks: [{...a.t, branch: 'other-branch'}] })
  assert.equal(mismatch.partial, true)
  assert.deepEqual(mismatch.stats, {})
})

test('board jobs are scoped, avoid terminal output and reject stale stop keys', async ctx => {
  const { terminal, closeTerminal } = await import('../build/terminal.js')
  const { devserver, closeDevServer } = await import('../build/devserver.js')
  const cwd = await mkdtemp(join(tmpdir(), 'abf-jobs-'))
  const t = { id: 'background', cwd, project: 'project' }
  const data = { tasks: [t] }
  const original = process.env.ZDOTDIR
  ctx.after(() => {
    if (original == null) delete process.env.ZDOTDIR
    else process.env.ZDOTDIR = original
    closeDevServer(t.id)
    closeTerminal(t.id)
    return rm(cwd, { recursive: true, force: true })
  })
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }))
  const start = () => devserver(t, { action: 'start', script: 'dev', command: 'vite' })
  start()
  const [job] = (await insights(data, 'project')).jobs
  assert.equal(job.kind, 'devserver')
  assert.equal((await insights(data, 'other')).jobs.length, 0)
  devserver(t, { action: 'stop', key: job.key })
  start()
  assert.throws(() => devserver(t, { action: 'stop', key: job.key }))
  assert.notEqual((await insights(data)).jobs[0].key, job.key)
  closeDevServer(t.id)
  if (process.platform === 'darwin') {
    process.env.ZDOTDIR = cwd
    const { key } = terminal('terminal', t, { cmd: 'start', rows: 16, cols: 60 })
    assert.deepEqual((await insights(data)).jobs, [{ id: t.id, key, kind: 'terminal' }])
    terminal('terminal', t, { cmd: 'stop', key })
  }
  assert.equal((await insights(data)).jobs.length, 0)
})
