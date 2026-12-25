import { ghPath, writeCli } from './cli-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { issues } from '../build/issues.js'

test('issue import only reads the selected GitHub origin and validates results', async (t) => {
  const path = mkdtempSync(join(tmpdir(), 'abf-issues-'))
  const saved = process.env.PATH
  t.after(() => {
    process.env.PATH = saved
    rmSync(path, { recursive: true, force: true })
  })
  const git = (...args) => execFileSync('git', args, { cwd: path })
  git('init', '-q')
  const repo = { base: 'main', path }
  process.env.PATH = ghPath(path)
  const issue = { number: 42, title: 'Fix layout', body: '', url: 'https://github.com/team/app/issues/42' }
  function fakeGh(data) {
    writeCli(join(path, 'gh'), `#!/bin/sh
[ "$*" = "issue list --repo github.com/team/app --state open --limit 30 --json number,title,body,url" ] || exit 1
printf '%s' '${JSON.stringify(data)}'
`, { mode: 0o755 })
  }
  fakeGh([issue])
  await assert.rejects(issues({ ...repo, base: '' }), /Git/)
  git('remote', 'add', 'origin', 'https://example.com/team/app.git')
  await assert.rejects(issues(repo), /origin/)
  for (const origin of ['git@github.com:team/app.git', 'https://github.com/team/app']) {
    git('remote', 'set-url', 'origin', origin)
    assert.deepEqual(await issues(repo), [issue])
  }
  fakeGh([])
  assert.deepEqual(await issues(repo), [])
  fakeGh([{ ...issue, url: 'https://github.com/team/other/issues/42' }])
  await assert.rejects(issues(repo), /来源/)
})
