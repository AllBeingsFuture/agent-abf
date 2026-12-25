import { ghPath, writeCli } from './cli-fixture.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { githubRepos } from '../build/githubRepos.js'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'abf-gh-repos-')))
  const env = process.env
  process.env = { ...env, PATH: ghPath(root), GH_HOST: 'another.invalid', GH_REPO: 'other/name' }
  t.after(() => { process.env = env; rmSync(root, { recursive: true, force: true }) })
  writeCli(join(root, 'gh'), `#!${process.execPath}
const { appendFileSync, writeFileSync } = require('node:fs')
const { execFileSync } = require('node:child_process')
const args = process.argv.slice(2)
if (process.env.GH_HOST !== 'github.com' || process.env.GH_REPO) process.exit(1)
appendFileSync(__dirname + '/calls', JSON.stringify(args) + '\\n')
if (process.env.ABF_MISSING) { console.error('ghp_untrusted_example'); process.exit(4) }
if (args[0] === 'api') {
  if (args.includes('/user')) console.log(JSON.stringify({login:'tester',token:'ignored'}))
  else {
    const items = [{full_name:'abf/demo', html_url:'https://github.com/abf/demo',
      private:true, stargazers_count:31, description:'demo', untrusted:'raw data'}]
    if (process.env.ABF_BAD) items[0].html_url = 'https://attacker.invalid/abf/demo'
    console.log(JSON.stringify(args.includes('/user/repos') ? items : {items, total_count:10000}))
  }
} else {
  const path = args[3]
  execFileSync('git',['init','--quiet',path])
  execFileSync('git',['-C',path,'remote','add','origin',process.env.ABF_BAD || args[2]+'.git'])
  writeFileSync(path + '/README.md','cloned')
}
`, { mode: 0o700 })
  const adds = []
  const engine = {
    async command(op, d) { assert.equal(op, 'add'); adds.push(d.path); return 'project-id' },
  }
  const call = (action, data) => githubRepos(engine, { action, ...data })
  const clone = repo => call('clone', { repo, parent: root })
  const logged = () => readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  return { root, call, adds, clone, logged }
}

test('GitHub account and paged lists pin github.com and only return safe metadata', async t => {
  const { call, logged } = fixture(t)
  assert.deepEqual(await call('status'), { login: 'tester' })
  const items = [{ repo: 'abf/demo', description: 'demo', private: true, stars: 31 }]
  assert.deepEqual(await call('mine'), { items, hasMore: false })
  const query = '@file language:TypeScript & test'
  assert.deepEqual(await call('search', { query, page: 2 }), { items, hasMore: true })
  assert.equal((await call('search', { query, page: 50 })).hasMore, false)
  assert.ok(logged().every(args => args.includes('github.com') && args.includes('GET')))
  assert.ok(logged()[2].includes('q=' + query))
  await assert.rejects(call('search', { query, page: 51 }), /页码/)
  await assert.rejects(call('search', { query: '  ' }), /搜索词/)
  process.env.ABF_BAD = 'true'
  await assert.rejects(call('mine'), /来源/)
  process.env.ABF_MISSING = 'true'
  await assert.rejects(call('status'), e => /gh auth login/.test(e.message) && !e.message.includes('ghp_'))
})

test('GitHub clone rejects non-GitHub destinations and occupied names including symlinks', async t => {
  const { root, clone, call, adds } = fixture(t)
  for (const repo of ['--option/x', 'foo/.git', 'abf/..', 'example/../test', 'foo/bar?token=x',
    'https://github.com@host.invalid/org/repo', 'https://github.com/a/b/pull/1', 'foo/%2e%2e', 'git@github.com:a/b', 'http://github.com/org/name'])
    await assert.rejects(clone(repo), /owner/)
  await assert.rejects(call('clone', { repo: 'org/name', parent: '.' }), /父目录/)
  mkdirSync(join(root, 'empty'))
  symlinkSync(join(root, 'missing'), join(root, 'broken'))
  for (const repo of ['org/empty', 'org/broken', 'org/gh']) await assert.rejects(clone(repo), /同名/)
  assert.deepEqual(adds, [])
})

test('GitHub clone creates a separate checkout, verifies origin, opens it and preserves partial results', async t => {
  const { root, adds, call, clone, logged } = fixture(t)
  const repo = await call('resolve', { repo: 'https://github.com/abf/demo.git/' })
  assert.equal(repo, 'abf/demo')
  assert.equal(await clone(repo), 'project-id')
  const path = join(root, 'demo')
  assert.deepEqual(adds, [path])
  assert.deepEqual(logged().at(-1), ['repo', 'clone', 'https://github.com/abf/demo', path,
    '--no-upstream', '--', '--no-recurse-submodules'])
  process.env.ABF_BAD = 'https://github.com/other/name.git'
  await assert.rejects(clone('abf/other'), /克隆失败/)
  assert.equal(readFileSync(join(root, 'other/README.md'), 'utf8'), 'cloned')
  assert.deepEqual(adds, [path])
})
