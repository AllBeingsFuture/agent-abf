import { ghPath, writeCli } from './cli-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { pollGitHub } from '../build/githubObserver.js'

function fixture(ctx) {
  const root = mkdtempSync(join(tmpdir(), 'abf-pr-poll-'))
  const path = join(root, 'repo')
  mkdirSync(path)
  const env = process.env.PATH
  ctx.after(() => {
    process.env.PATH = env
    rmSync(root, { recursive: true, force: true })
  })
  process.env.PATH = ghPath(root)
  const git = (...args) => execFileSync('git', args, { cwd: path, encoding: 'utf8' }).trim()
  git('init', '-qb', 'main')
  git('config', 'user.name', 'test')
  git('config', 'user.email', 'test@example.org')
  git('commit', '--allow-empty', '-qm', 'base')
  git('remote', 'add', 'origin', 'git@github.com:Team/App.git')
  const project = { base: 'main', id: 'p', path }
  const engine = {
    state: { projects: [project], tasks: [], gh: true },
    busy: new Set(), save() { this.saves++ }, saves: 0,
  }
  const sha = git('rev-parse', 'HEAD')
  const nameWithOwner = 'Team/App'
  const repository = { nameWithOwner, isFork: false }
  const add = (patch = {}) => {
    const i = engine.state.tasks.length
    const cwd = join(root, 'tree-' + i)
    const branch = 'relay/' + i + '-a$bc'
    git('worktree', 'add', '-q', '-b', branch, cwd, sha)
    const task = { cwd, id: 't' + i, role: 'worker', project: project.id,
      phase: 'review', branch, base: 'main', workflow: { autoCI: true } }
    engine.state.tasks.push(task)
    const pr = {
      number: i + 1, state: 'OPEN', headRefName: branch, headRefOid: sha, baseRefName: 'main',
      url: 'https://github.com/Team/App/pull/' + (i + 1), isCrossRepository: false,
      headRepository: { nameWithOwner }, baseRepository: { nameWithOwner },
      isDraft: false, mergeStateStatus: 'CLEAN', mergeable: 'MERGEABLE', reviewDecision: 'APPROVED',
      statusCheckRollup: { contexts: { nodes: [{ name: 'test', conclusion: 'FAILURE' }] } },
      ...patch,
    }
    repository['p' + i] = { totalCount: 1, nodes: [pr] }
    return task
  }
  const file = join(root, 'calls.jsonl')
  const calls = () => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(s => JSON.parse(s)) : []
  const reply = (extra = '') => {
    writeCli(join(root, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(file)}, JSON.stringify(process.argv.slice(2)) + '\\n')
${extra}
console.log(${JSON.stringify(JSON.stringify({ data: { repository } }))})
`, { mode: 0o755 })
  }
  return { project, engine, repository, add, calls, reply, git }
}

test('one read-only query per project discovers only matching worker branches and does not start repairs', async ctx => {
  const { engine, add, reply, calls } = fixture(ctx)
  const task = add()
  task.github = { kind: 'issue', repo: 'team/app' }
  const running = add({ statusCheckRollup: { contexts: { nodes: [{ state: 'SUCCESS' }], pageInfo: { hasNextPage: true } } } })
  running.phase = 'running'
  const skipped = [{ role: 'lead' }, { folded: true }, { phase: 'done' }, { archived: true }, { phase: 'paused' },
    { github: { kind: 'pull' } }, { github: { kind: 'run' } }, { github: { kind: 'issue', repo: 'team/other' } },
    { pr: { number: 999 } }, { branch: 'wrong-branch' }, { cwd: '' }]
  for (const patch of skipped) engine.state.tasks.push({ ...task, ...patch })
  reply()
  await Promise.all([pollGitHub(engine), pollGitHub(engine)])
  await pollGitHub(engine)
  assert.equal(engine.saves, 1)
  assert.equal(task.pr.number, 1)
  assert.equal(task.pr.ci, 'failed')
  assert.equal(task.phase, 'review')
  assert.equal(task.github.kind, 'issue')
  assert.equal(running.pr.ci, 'pending')
  assert.equal(running.phase, 'running')
  assert.equal(calls().length, 1)
  const args = calls()[0]
  assert.deepEqual(args.slice(0, 4), ['api', 'graphql', '--hostname', 'github.com'])
  assert.ok(args.includes('owner=team') && args.includes('name=app'))
  const query = args.find(arg => arg.startsWith('query='))
  assert.match(query, /headRefName:\$head0/)
  assert.match(query, /baseRefName:\$base1/)
  assert.equal(query.includes(task.branch), false)
  assert.doesNotMatch(query, /mutation|p2:/)
  assert.ok(args.includes('head0=' + task.branch))
})

test('ambiguous, cross-repository, mismatched, closed or malformed results never attach', async ctx => {
  const { engine, add, repository, reply } = fixture(ctx)
  add()
  repository.p0.totalCount = 2
  add({ isCrossRepository: true })
  add({ headRepository: { nameWithOwner: 'fork/app' } })
  add({ baseRepository: { nameWithOwner: 'team/other' } })
  add({ headRefName: 'wrong' })
  add({ baseRefName: 'develop' })
  add({ headRefOid: 'a'.repeat(40) })
  add({ state: 'CLOSED' })
  add({ url: 'https://example.org/team/app/pull/9' })
  add({ number: -1 })
  reply()
  await pollGitHub(engine)
  assert.ok(engine.state.tasks.every(t => !t.pr))
  assert.equal(engine.saves, 0)
})

test('skip removed projects, other hosts, forked repos and worktrees changed during lookup', async ctx => {
  const { project, engine, add, repository, calls, reply, git } = fixture(ctx)
  const t = add()
  reply()
  project.removed = true
  await pollGitHub(engine)
  project.removed = false
  git('remote', 'set-url', 'origin', 'https://example.org/team/app.git')
  await pollGitHub(engine)
  assert.deepEqual(calls(), [])
  git('remote', 'set-url', 'origin', 'https://github.com/team/app.git')
  repository.isFork = true
  reply()
  await pollGitHub({ ...engine })
  assert.equal(t.pr, undefined)
  repository.isFork = false
  reply(`require('node:child_process').execFileSync('git',['switch','-c','replacement'],{cwd:${JSON.stringify(t.cwd)}})`)
  await pollGitHub({ ...engine })
  assert.equal(calls().length, 2)
  assert.equal(t.pr, undefined)
})

test('discovery backs off on transport errors and retries with a fresh poll after the delay', async ctx => {
  const { engine, add, reply, calls } = fixture(ctx)
  let now = Date.now()
  ctx.mock.method(Date, 'now', () => now)
  const t = add()
  reply('process.exit(1)')
  await pollGitHub(engine)
  now += 121000
  reply()
  await pollGitHub(engine)
  assert.equal(calls().length, 1)
  assert.equal(t.pr, undefined)
  now += 121000
  await pollGitHub(engine)
  assert.equal(calls().length, 2)
  assert.equal(t.pr.number, 1)
})

test('a pre-existing link created during GraphQL lookup wins over automatic discovery', async ctx => {
  const { engine, add, reply, calls } = fixture(ctx)
  const t = add()
  reply('setTimeout(() => {}, 200)')
  const poll = pollGitHub(engine)
  for (let i = 0; i < 200 && !calls().length; i++) await new Promise(r => setTimeout(r, 10))
  assert.equal(calls().length, 1)
  t.pr = { number: 123 }
  await poll
  assert.equal(t.pr.number, 123)
  assert.equal(engine.saves, 0)
})

test('manual unlink suppresses re-discovery of that PR without hiding a later one', async ctx => {
  const { engine, add, repository, reply } = fixture(ctx)
  const task = add()
  const pr = repository.p0.nodes[0]
  task.ignoredPull = pr.url.toLowerCase()
  reply()
  await pollGitHub(engine)
  assert.equal(task.pr, undefined)
  Object.assign(pr, { number: 82, url: 'https://github.com/Team/App/pull/82' })
  reply()
  await pollGitHub({ ...engine })
  assert.equal(task.pr.number, 82)
})
