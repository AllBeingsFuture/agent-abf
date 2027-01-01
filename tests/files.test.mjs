import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, writeFile, symlink, rm, link, unlink, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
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
  const originalMode = (await stat(target)).mode & 0o777
  await writeFile(join(t.cwd, 'file.bin'), Buffer.from([0]))
  assert.equal((await files('fileList', t, {})).rows[0].path, 'docs')
  assert.equal((await files('fileRead', t, { path: 'file.bin' })).type, 'external')
  assert.deepEqual((await files('fileArtifacts', t, {})).rows, [{ path, folder: false }])
  const first = await files('fileRead', t, { path })
  assert.equal(first.text, 'Hello')
  const next = await files('fileSave', t, { path, version: first.version, text: '世界' })
  assert.equal((await stat(target)).mode & 0o777, originalMode)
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
  for (const path of ['../outside', outside, 'link/outside', 'copy', '.git/config']) {
    await assert.rejects(files('fileRead', t, { path }))
    await assert.rejects(files('replyPath', t, { path }))
  }
  await assert.rejects(files('fileList', t, { path: 'link' }))
})

test('reply links accept workspace folders and bundles without changing file-only operations', async ctx => {
  const t = await fixture(ctx)
  await mkdir(join(t.cwd, 'Demo.app'))
  await writeFile(join(t.cwd, 'Demo.command'), '')
  assert.equal((await files('replyPath', t, { path: 'Demo.app' })).directory, true)
  assert.equal((await files('replyPath', t, { path: 'Demo.command' })).directory, false)
  await assert.rejects(files('filePath', t, { path: 'Demo.app' }))
  await assert.rejects(files('fileRead', t, { path: 'Demo.app' }))
})

test('standalone chat accepts absolute reply files and folders without enabling workspace operations', async ctx => {
  const { dir } = await fixture(ctx)
  const chat = { project: 'chat', cwd: '' }
  const folder = dir.split(sep).join('/') + '/示例 文件夹'
  const path = folder + '/启动 工具.command'
  await mkdir(folder)
  await writeFile(path, 'demo')
  const directory = await files('replyPath', chat, { path: folder })
  assert.equal(directory.full, await realpath(folder))
  assert.equal(directory.directory, true)
  const file = await files('replyPath', chat, { path })
  assert.equal(file.full, await realpath(path))
  assert.equal(file.directory, false)
  assert.equal(file.size, 4)
  for (const op of ['fileList', 'fileArtifacts', 'fileReferences', 'filePath', 'fileRead', 'fileSave'])
    await assert.rejects(files(op, chat, { path, text: 'changed' }), /工作目录不可用/)
  assert.equal(await readFile(path, 'utf8'), 'demo')
})

test('standalone reply links reject relative paths, traversal, .git, symlinks and hard links', async ctx => {
  const { dir, cwd } = await fixture(ctx)
  const root = dir.split(sep).join('/')
  const reply = path => files('replyPath', { project: 'chat', cwd: '' }, { path })
  await writeFile(join(dir, 'item'), 'data')
  await mkdir(join(dir, '.git'))
  await writeFile(join(dir, '.git', 'config'), 'private')
  await assert.rejects(reply('item'), /绝对路径/)
  await assert.rejects(reply(root + '/test/../item'), /文件路径无效/)
  await assert.rejects(reply(root + '/.git/config'), /文件路径无效/)
  await symlink(join(dir, 'item'), join(dir, 'alias'))
  await assert.rejects(reply(root + '/alias'), /符号链接/)
  await writeFile(join(cwd, 'child'), 'data')
  await symlink(cwd, join(dir, 'folder-link'), 'dir')
  await assert.rejects(reply(root + '/folder-link/child'), /符号链接/)
  await link(join(dir, 'item'), join(dir, 'copy'))
  await assert.rejects(reply(root + '/copy'), /仅支持普通文件和目录/)
})

test('workspace mentions enumerate local names and skill entry points without reading hidden data or following links', async ctx => {
  const t = await fixture(ctx)
  for (const path of ['src/Order Page.tsx', 'README.md', '.agents/skills/check/SKILL.md', '.codex/skills/demo/SKILL.md',
    '.claude/skills/nested/data.json', '.codex/config.toml', '.git/config', 'src/.env', 'node_modules/ignored.js',
    'build/private.txt', ...(process.platform === 'win32' ? [] : ['bad\nname.txt'])]) {
    await mkdir(join(t.cwd, path, '..'), { recursive: true })
    await writeFile(join(t.cwd, path), 'private file content')
  }
  const outside = join(t.dir, 'outside')
  await mkdir(outside)
  await writeFile(join(outside, 'SKILL.md'), 'private file content')
  await symlink(outside, join(t.cwd, 'elsewhere'))
  await symlink(outside, join(t.cwd, '.agents/skills/external'))
  await symlink(join(outside, 'SKILL.md'), join(t.cwd, 'linked.md'))
  const refs = await files('fileReferences', t, { path: outside })
  assert.equal(refs.truncated, false)
  assert.deepEqual(refs.paths.sort(), ['.agents/skills/check/SKILL.md', '.codex/skills/demo/SKILL.md', 'README.md', 'src/Order Page.tsx'])
})

test('archive cleanup requires a merged, completely clean worktree and allows reopening', async (ctx) => {
  const { dir, cwd } = await fixture(ctx)
  await git(cwd, 'init', '-b', 'main')
  await git(cwd, 'config', 'user.name', 'test')
  await git(cwd, 'config', 'user.email', 'test@example.org')
  await writeFile(join(cwd, '.gitignore'), 'secret\n')
  await git(cwd, 'add', '.gitignore')
  await git(cwd, 'commit', '-m', 'initial')
  const p = await project(cwd)
  const t = { id: 'abcdef', seq: 1, role: 'worker', phase: 'done', archived: true }
  await workspace(t, p, dir)
  assert.equal(t.branch, 'abf/1-abcdef')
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

test('legacy task branches still reopen and clean up only for their original task', async ctx => {
  const { dir, cwd } = await fixture(ctx)
  await git(cwd, 'init', '-b', 'main')
  await git(cwd, '-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '--allow-empty', '-m', 'initial')
  const p = await project(cwd)
  const t = { id: 'abcdef12', seq: 1, branch: 'relay/1-abcdef', phase: 'done', archived: true }
  await git(cwd, 'branch', t.branch)
  await workspace(t, p, dir)
  assert.equal(await git(t.cwd, 'branch', '--show-current'), 'relay/1-abcdef')
  await assert.rejects(cleanupTree({ ...t, seq: 2 }, p, [t], dir), /独立工作区/)
  await cleanupTree(t, p, [t], dir)
  assert.equal(t.cwd, '')
})
