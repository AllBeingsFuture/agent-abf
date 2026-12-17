import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, symlink, rm, link, unlink, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { files, cleanupTree } from '../build/files.js'
import { git, project, workspace } from '../build/git.js'

async function fixture(ctx) {
  const dir = await mkdtemp(join(tmpdir(), 'abf-files-'))
  ctx.after(() => rm(dir, { recursive: true, force: true }))
  const cwd = join(dir, 'test')
  await mkdir(cwd)
  return { dir, cwd }
}

test('browse, preview, edit and detect conflicting changes', async (ctx) => {
  const t = await fixture(ctx)
  await mkdir(join(t.cwd, 'docs'))
  const path = 'docs/start.md'
  const target = join(t.cwd, path)
  await writeFile(target, 'Hello', { mode: 0o755 })
  await writeFile(join(t.cwd, 'file.bin'), Buffer.from([0]))
  assert.equal((await files('fileList', t, {})).rows[0].path, 'docs')
  assert.equal((await files('fileRead', t, { path: 'file.bin' })).type, 'external')
  assert.deepEqual((await files('fileArtifacts', t, {})).rows, [{ path, folder: false }])
  const first = await files('fileRead', t, { path })
  assert.equal(first.text, 'Hello')
  const next = await files('fileSave', t, { path, version: first.version, text: '世界' })
  assert.equal((await stat(target)).mode & 0o777, 0o755)
  assert.equal((await files('fileRead', t, { path })).version, next.version)
  await assert.rejects(files('fileSave', t, { path, version: first.version, text: 'stale' }))
  assert.equal(await readFile(target, 'utf8'), '世界')
})

test('workspace paths reject traversal, symlinks, hard links and .git', async (ctx) => {
  const t = await fixture(ctx)
  const outside = join(t.dir, 'outside')
  await writeFile(outside, 'private')
  await symlink(t.dir, join(t.cwd, 'link'))
  await link(outside, join(t.cwd, 'copy'))
  await mkdir(join(t.cwd, '.git'))
  await writeFile(join(t.cwd, '.git', 'config'), 'private')
  for (const path of ['../outside', outside, 'link/outside', 'copy', '.git/config'])
    await assert.rejects(files('fileRead', t, { path }))
  await assert.rejects(files('fileList', t, { path: 'link' }))
})

test('manual cleanup requires a merged, completely clean worktree and allows reopening', async (ctx) => {
  const { dir, cwd } = await fixture(ctx)
  await git(cwd, 'init', '-b', 'main')
  await git(cwd, 'config', 'user.name', 'test')
  await git(cwd, 'config', 'user.email', 'test@example.org')
  await writeFile(join(cwd, '.gitignore'), 'secret\n')
  await git(cwd, 'add', '.gitignore')
  await git(cwd, 'commit', '-m', 'initial')
  const p = await project(cwd)
  const t = { id: 'abcdef', seq: 1, role: 'worker', phase: 'done' }
  await workspace(t, p, dir)
  const original = t.cwd
  await git(t.cwd, 'commit', '--allow-empty', '-m', 'changes')
  await assert.rejects(cleanupTree(t, p, [t], dir), /尚未合并/)
  await git(cwd, 'merge', '--ff-only', t.branch)
  for (const path of ['secret', 'untracked']) {
    await writeFile(join(t.cwd, path), 'keep')
    await assert.rejects(cleanupTree(t, p, [t], dir), /未跟踪/)
    await unlink(join(t.cwd, path))
  }
  await cleanupTree(t, p, [t], dir)
  assert.equal(t.cwd, '')
  await workspace(t, p, dir)
  assert.equal(t.cwd, original)
  assert.equal(await git(t.cwd, 'branch', '--show-current'), t.branch)
})
