import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git } from '../build/git.js'
import { changes } from '../build/changes.js'

async function setup(ctx) {
  const cwd = mkdtempSync(join(tmpdir(), 'abf-review-'))
  ctx.after(() => rmSync(cwd, { recursive: true, force: true }))
  const run = (...args) => git(cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    '-c', 'commit.gpgSign=false', ...args)
  const write = (name, data) => writeFileSync(join(cwd, name), data)
  await run('init', '-b', 'main')
  write('中文\t文件', 'v1\n')
  write('untouched.txt', 'same')
  write('.gitignore', 'private\n')
  await run('add', '.')
  await run('commit', '-m', 'start')
  const t = { cwd, branch: 'main', start: await run('rev-parse', 'HEAD') }
  const read = (scope, path) => changes(t, { scope, path })
  return { cwd, run, t, write, read }
}

test('file review distinguishes commits, staged, working and task-wide edits without changing Git state', async ctx => {
  const { write, run, read } = await setup(ctx)
  const path = '中文\t文件'
  write(path, 'committed\n')
  await run('commit', '-am', 'update')
  write(path, 'staged\n')
  await run('add', '.')
  write(path, 'unstaged\n')
  write('private', 'ignore')
  write('-untracked\nfile', 'example\n')
  write('image.bin', Buffer.from([1, 0, 1]))
  await run('add', 'image.bin')
  const prior = await run('status', '--porcelain')
  const { head, files, commits } = await read('task')
  assert.deepEqual(commits, [{ hash: head, title: 'update' }])
  assert.equal(files.length, 3)
  assert.ok(files.find(f => f.path === 'image.bin').binary)
  assert.deepEqual(files.find(f => f.path === path), { path, status: 'M', added: 1, removed: 1 })
  assert.match((await read('task', path)).patch, /-v1\n\+unstaged/)
  assert.match((await read('staged', path)).patch, /-committed\n\+staged/)
  assert.match((await read('working', path)).patch, /-committed\n\+unstaged/)
  assert.match((await read(head, path)).patch, /-v1\n\+committed/)
  assert.match((await read('task', '-untracked\nfile')).patch, /\+example/)
  assert.equal((await read('staged')).files.length, 2)
  assert.equal(await run('status', '--porcelain'), prior)
})

test('diff rejects unknown revisions, ignored paths, traversal, symlinks and branch mismatches', async ctx => {
  const { cwd, run, read, write, t } = await setup(ctx)
  write('private', 'ignore')
  symlinkSync('private', join(cwd, 'link'))
  for (const path of ['private', '../private', '.git/config', 'link', 'untouched.txt', ':(glob)*'])
    await assert.rejects(read('task', path))
  for (const range of [t.start, '--output=bad', 'HEAD', '0'.repeat(40)]) await assert.rejects(read(range))
  write('long', 'v\n'.repeat(8000))
  assert.equal((await read('task', 'long')).truncated, true)
  await run('switch', '-c', 'new')
  await assert.rejects(read('working'), /分支/)
})

test('split and unified review use the matching old and new line numbers across hunks', async () => {
  const { patchRows } = await import('../build/patchLines.js')
  const value = '--- a\n+++ b\n@@ -5,2 +8,3 @@\n---old\n+++new\n+more\n context\n@@ -90 +100 @@\n-removed\n'
  const split = patchRows(value, true)
  assert.deepEqual(split[1], { left: { before: 5, text: '--old' }, right: { after: 8, text: '++new' } })
  assert.deepEqual(split[2].right, { after: 9, text: 'more' })
  assert.deepEqual(split[3].left, { before: 6, after: 10, text: 'context' })
  assert.equal(split.at(-1).left.before, 90)
  const unified = patchRows(value, false)
  assert.deepEqual(unified[1], { left: split[1].left })
  assert.deepEqual(unified[2], { right: split[1].right })
})

test('target comparison includes inherited commits and resists pathspec expansion in a large worktree', async ctx => {
  const { t, run, write, read } = await setup(ctx)
  await run('switch', '-c', 'topic')
  t.branch = 'topic'
  t.base = 'main'
  write('inherited', 'prior')
  await run('add', '.')
  await run('commit', '-m', 'from source')
  t.start = await run('rev-parse', 'HEAD')
  write('[abc].ts', 'specific')
  write('a.ts', 'unrelated')
  assert.ok(!(await read('task')).files.some(f => f.path === 'inherited'))
  const all = await read('target')
  assert.deepEqual(new Set(all.files.map(f => f.path)), new Set(['inherited','[abc].ts','a.ts']))
  const result = await read('target', '[abc].ts')
  assert.match(result.patch, /specific/)
  assert.doesNotMatch(result.patch, /unrelated/)
  for (let i = 0; i < 1010; i++) write('temp-' + i, 'x')
  const large = await read('target')
  assert.equal(large.files.length, 1000)
  assert.equal(large.partial, true)
})
