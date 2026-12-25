import { ghPath, writeCli } from './cli-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getRun, jobLog, listRuns, runJobs } from '../build/githubActions.js'

const repo = 'Test/repo'
function fixture(ctx) {
  const cwd = mkdtempSync(join(tmpdir(), 'abf-gh-'))
  const path = process.env.PATH
  ctx.after(() => {
    process.env.PATH = path
    rmSync(cwd, { recursive: true, force: true })
  })
  writeCli(join(cwd, 'gh'), `#!/usr/bin/env node
    const assert = require('node:assert/strict')
    assert.deepEqual(process.argv.slice(2, 7), ['api', '--hostname', 'github.com', '--method', 'GET'])
    const endpoint = new URL(process.argv.at(-1), 'https://api.github.com')
    assert.ok(endpoint.pathname.startsWith('/repos/Test/repo/actions/'))
    const route = endpoint.pathname.slice('/repos/Test/repo/actions/'.length)
    const send = data => console.log(JSON.stringify(data))
    const run = {
      repository: { full_name: 'test/repo' }, id: 5, run_number: 12, head_sha: 'b'.repeat(40), head_branch: 'main',
      name: 'CI', display_title: 'Check', event: 'push', actor: { login: 'octo' }, pull_requests: [{ number: 3 }],
      html_url: 'https://evil.invalid', status: 'completed', conclusion: 'failure',
    }
    const job = { id: 7, name: 'test', run_id: 5, conclusion: 'failure', steps: [
      { name: 'build', conclusion: 'success' }, { name: 'test', conclusion: 'failure' },
    ] }
    if (route === 'runs') {
      const page = endpoint.searchParams.get('page')
      assert.equal(endpoint.searchParams.get('per_page'), '20')
      assert.equal(endpoint.searchParams.get('status'), page === '1' ? 'failure' : null)
      send({ total_count: 21, workflow_runs: [run] })
    } else if (route === 'runs/5') send(run)
    else if (route === 'runs/6') send({ ...run, id: 6, head_sha: 'x' })
    else if (route === 'runs/7') send({ ...run, id: 7, repository: { full_name: 'other/repo' } })
    else if (route === 'runs/5/jobs') {
      const page = endpoint.searchParams.get('page')
      assert.equal(endpoint.searchParams.get('per_page'), '100')
      send({ total_count: 2, jobs: [page === '1' ? job : { ...job, id: 8, steps: [] }] })
    } else if (route === 'jobs/7') send(job)
    else if (route === 'jobs/8') send({ ...job, id: 8, conclusion: 'success' })
    else if (route === 'jobs/7/logs') {
      console.log('start' + 'a'.repeat(100000))
      console.log('\\x1b[31merror\\x1b[0m')
      console.log('https://private-user:private-pass@example.invalid/storage?signed=private')
      console.log('Authorization: Bearer private_key')
      console.log('github_pat_privateABC123')
      console.log('token=private_key')
      console.log('last step')
    } else throw Error('Unexpected request')
  `, { mode: 0o755 })
  process.env.PATH = ghPath(cwd)
  return cwd
}

test('reads only GitHub.com Actions runs with validated pagination and status', async ctx => {
  const cwd = fixture(ctx)
  const first = await listRuns(cwd, repo, 1, 'failure')
  assert.ok(first.hasMore)
  assert.equal(first.items[0].url, 'https://github.com/Test/repo/actions/runs/5')
  assert.equal(first.items[0].pr, 3)
  assert.equal((await listRuns(cwd, repo, 2, 'all')).hasMore, false)
  assert.deepEqual(await getRun(cwd, repo, 5), first.items[0])
  await assert.rejects(getRun(cwd, repo, 6), /提交编号/)
  await assert.rejects(getRun(cwd, repo, 7), /仓库不匹配/)
})

test('validates action inputs before launching gh', async () => {
  for (const bad of ['a/..', 'a/.', 'a/../d', 'a/b?query', 'org/repo#fragment', 'org/:repo'])
    await assert.rejects(listRuns('.', bad, 1, 'all'), /无效的 GitHub 仓库/)
  await assert.rejects(listRuns('.', repo, 1, 'failure&event=push'), /无效的 Actions/)
  for (const bad of [0, -1, 1.5, '5', NaN, Infinity]) {
    await assert.rejects(listRuns('.', repo, bad, 'all'), /无效的 GitHub 编号/)
    await assert.rejects(runJobs('.', repo, bad), /无效的 GitHub 编号/)
    await assert.rejects(jobLog('.', repo, 5, bad), /无效的 GitHub 编号/)
  }
})

test('follows job pages and reports only failing steps', async ctx => {
  const jobs = await runJobs(fixture(ctx), repo, 5)
  assert.deepEqual(jobs.map(j => j.id), [7, 8])
  assert.deepEqual(jobs[0].failedSteps, ['test'])
  assert.equal(jobs[0].url, 'https://github.com/Test/repo/actions/runs/5/job/7')
})

test('bounds and redacts the failed job tail and rejects foreign and successful jobs', async ctx => {
  const cwd = fixture(ctx)
  const text = await jobLog(cwd, repo, 5, 7)
  assert.ok(text.length <= 12000)
  assert.match(text, /error/)
  assert.match(text, /last step$/)
  assert.doesNotMatch(text, /private|\x1b|start|signed=/)
  await assert.rejects(jobLog(cwd, repo, 6, 7), /失败作业/)
  await assert.rejects(jobLog(cwd, repo, 5, 8), /失败作业/)
})
