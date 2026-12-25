import { ghPath, writeCli } from './cli-fixture.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git } from '../build/git.js'
import { githubConfirmation, githubWrite } from '../build/githubWrite.js'

const sha = 'a'.repeat(40)
const issue = { repo: 'abf-test/repo', kind: 'issue', number: 42 }
const pr = { ...issue, kind: 'pull', sha, base: 'main' }

async function fake(ctx) {
  const path = mkdtempSync(join(tmpdir(), 'abf-gh-write-'))
  const prev = { PATH: process.env.PATH, GH_TOKEN: process.env.GH_TOKEN }
  ctx.after(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v == null) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(path, { recursive: true, force: true })
  })
  await git(path, 'init', '-b', 'main')
  await git(path, 'remote', 'add', 'origin', 'git@github.com:abf-test/repo.git')
  const project = { id: 'p', path, name: 'test', base: 'main' }
  const settings = x => writeFileSync(join(path, 'settings'), JSON.stringify(x))
  const writes = () => readFileSync(join(path, 'writes'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x))
  settings({})
  writeFileSync(join(path, 'writes'), '')
  writeCli(join(path, 'gh'), `#!/usr/bin/env node
    const assert = require('node:assert/strict')
    const fs = require('node:fs')
    assert.deepEqual(process.argv.slice(2), ['api', '--hostname', 'github.com', '--method', 'POST',
      'graphql', '--input', '-'])
    const { query, variables } = JSON.parse(fs.readFileSync(0, 'utf8'))
    const { change = {}, owner = 'p1', missing = false } = JSON.parse(fs.readFileSync('settings', 'utf8'))
    if (query.startsWith('query')) {
      const pull = query.includes('target:pullRequest')
      assert.equal(variables.owner, 'abf-test')
      assert.equal(variables.name, 'repo')
      assert.equal(variables.number, 42)
      const target = {
        id: pull ? 'p1' : 'i1', state: 'OPEN', number: 42, headRefOid: 'a'.repeat(40), baseRefName: 'main',
        isDraft: false, isInMergeQueue: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
        url: 'https://github.com/abf-test/repo/' + (pull ? 'pull' : 'issues') + '/42', ...change,
      }
      const thread = { id: variables.thread, isResolved: false, viewerCanResolve: true, pullRequest: { id: owner } }
      console.log(JSON.stringify({ data: { repository: { nameWithOwner: 'abf-test/repo', target }, thread } }))
    } else {
      const name = query.match(/result:(\\w+)/)[1]
      fs.appendFileSync('writes', JSON.stringify([name, variables.input]) + '\\n')
      const result = missing ? null : { __typename: 'Payload' }
      console.log(JSON.stringify({ data: { result } }))
    }
  `, { mode: 0o755 })
  process.env.PATH = ghPath(path)
  process.env.GH_TOKEN = 'invalid-test-placeholder'
  return { settings, writes, send: d => githubWrite(project, d) }
}

test('native confirmation states exact destination, commit and action; rejects unsafe requests', () => {
  const result = githubConfirmation({ ...pr, action: 'merge', method: 'SQUASH' })
  assert.match(result.message, /合并 PR/)
  for (const s of ['https://github.com/abf-test/repo/pull/42', sha, 'main', 'SQUASH'])
    assert.ok(result.detail.includes(s))
  const comment = githubConfirmation({ ...issue, action: 'comment', body: 'x'.repeat(900) + 'end' })
  assert.match(comment.detail, /903/)
  assert.match(comment.detail, /省略/)
  assert.match(comment.detail, /end$/)
  for (const d of [
    { ...issue, action: 'merge' }, { ...issue, action: 'comment', body: '  ' },
    { ...issue, action: 'comment', body: 'x\u202efoo' }, { ...pr, action: 'review', reviewers: '--admin' },
    { ...pr, action: 'close', repo: 'x/..' }, { ...pr, action: 'draft', sha: 'bad' },
    { ...pr, action: 'enqueue', jump: true }, { ...pr, action: 'merge', method: 'FORCE' },
    { ...pr, action: 'merge', admin: true, method: 'MERGE' }, { ...pr, action: 'other' },
  ]) assert.throws(() => githubConfirmation(d))
})

test('comments keep literal content in stdin, issue and PR mutations use verified node IDs', async ctx => {
  const { send, settings, writes } = await fake(ctx)
  const body = '@/tmp/anything {owner} $shell\n"literal content"'
  assert.equal(await send({ ...issue, action: 'comment', body }), true)
  await send({ ...issue, action: 'close' })
  settings({ change: { state: 'CLOSED' } })
  await send({ ...issue, action: 'reopen' })
  await send({ ...pr, action: 'reopen' })
  settings({})
  await send({ ...pr, action: 'close' })
  await send({ ...pr, action: 'draft' })
  await send({ ...pr, action: 'review', reviewers: '@alice, bob' })
  await send({ ...pr, action: 'resolve', thread: 'thread1' })
  settings({ change: { isDraft: true } })
  await send({ ...pr, action: 'ready' })
  assert.deepEqual(writes(), [
    ['addComment', { subjectId: 'i1', body }],
    ['closeIssue', { issueId: 'i1' }],
    ['reopenIssue', { issueId: 'i1' }],
    ['reopenPullRequest', { pullRequestId: 'p1' }],
    ['closePullRequest', { pullRequestId: 'p1' }],
    ['convertPullRequestToDraft', { pullRequestId: 'p1' }],
    ['requestReviewsByLogin', { pullRequestId: 'p1', userLogins: ['alice', 'bob'], union: true }],
    ['resolveReviewThread', { threadId: 'thread1' }],
    ['markPullRequestReadyForReview', { pullRequestId: 'p1' }],
  ])
})

test('wrong origin, stale target, changed branch, protected merge and foreign threads do not write', async ctx => {
  const { send, settings, writes } = await fake(ctx)
  const d = { ...pr, action: 'merge', method: 'MERGE' }
  await assert.rejects(send({ ...d, repo: 'different/repo' }), /origin/)
  for (const change of [
    { number: 1 }, { url: 'https://other.invalid' }, { headRefOid: 'b'.repeat(40) },
    { baseRefName: 'dev' }, { state: 'MERGED' }, { isDraft: true },
    { mergeStateStatus: 'BLOCKED' }, { isMergeQueueEnabled: true },
  ]) {
    settings({ change })
    await assert.rejects(send(d))
  }
  settings({ owner: 'p2' })
  await assert.rejects(send({ ...pr, action: 'resolve', thread: 'other' }), /讨论/)
  assert.deepEqual(writes(), [])
})

test('merge and enqueue are pinned to sha, dequeue uses pull request ID, no implicit retries', async ctx => {
  const { send, settings, writes } = await fake(ctx)
  await send({ ...pr, action: 'merge', method: 'REBASE' })
  settings({ change: { isMergeQueueEnabled: true } })
  await send({ ...pr, action: 'enqueue' })
  settings({ change: { isInMergeQueue: true } })
  await send({ ...pr, action: 'dequeue' })
  settings({ missing: true })
  await assert.rejects(send({ ...issue, action: 'close' }), /核实/)
  assert.deepEqual(writes(), [
    ['mergePullRequest', { pullRequestId: 'p1', expectedHeadOid: sha, mergeMethod: 'REBASE' }],
    ['enqueuePullRequest', { pullRequestId: 'p1', expectedHeadOid: sha }],
    ['dequeuePullRequest', { id: 'p1' }],
    ['closeIssue', { issueId: 'i1' }],
  ])
})
