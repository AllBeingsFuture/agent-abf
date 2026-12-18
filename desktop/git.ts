import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Project, Task, Pull } from './shared.js'
import { macPath } from './acp.js'

const exec = promisify(execFile)
export async function cmd(cwd: string, file: string, ...args: string[]) {
  try {
    return (
      await exec(file, args, {
        cwd,
        encoding: 'utf8',
        timeout: 90000,
        maxBuffer: 8 * 1024 * 1024,
        env: {
          ...process.env,
          PATH: macPath(),
          GIT_TERMINAL_PROMPT: '0',
          GH_PROMPT_DISABLED: '1',
          GH_NO_UPDATE_NOTIFIER: '1',
        },
      })
    ).stdout.trimEnd()
  } catch (e: any) {
    throw Error(
      (e.stderr || e.message || '操作失败')
        .replace(/https?:\/\/[^\s/@]+@/gi, 'https://***@')
        .slice(-1200),
    )
  }
}
export const git = (cwd: string, ...args: string[]) =>
  cmd(cwd, 'git', '-c', 'core.quotePath=false', ...args)
export async function project(path: string): Promise<Project> {
  const root = realpathSync(path)
  const top = await git(root, 'rev-parse', '--show-toplevel').catch(() => '')
  let base = ''
  if (top) {
    if (realpathSync(top) !== root) throw Error('请选择仓库根目录 ' + top)
    base = await git(root, 'branch', '--show-current')
    if (!base || !(await git(root, 'rev-parse', '--verify', 'HEAD').catch(() => '')))
      throw Error('请先检出分支并创建首次提交。')
  }
  return { id: crypto.randomUUID(), name: basename(root), path: root, base }
}
export async function workspace(t: Task, p: Project, dir: string, previous?: Task) {
  if (t.cwd) {
    if (!existsSync(t.cwd)) throw Error('工作目录不存在，请恢复目录后重试。')
    if (t.branch && (await git(t.cwd, 'branch', '--show-current')) !== t.branch)
      throw Error('工作分支已变更，请先切回 ' + t.branch)
    return
  }
  if (!p.base) {
    t.cwd = p.path
    return
  }
  if (!dir) throw Error('请先继续任务以重新打开工作区。')
  const target = join(dir, 'trees', p.id, t.id)
  if (t.branch) {
    // Manual cleanup retains the local branch. Never create another branch on resume.
    await git(p.path, 'rev-parse', '--verify', 'refs/heads/' + t.branch)
    await git(p.path, 'worktree', 'add', '--', target, t.branch)
    t.cwd = target
    return
  }
  if (previous?.cwd && (await git(previous.cwd, 'status', '--porcelain')))
    throw Error('前置任务仍有未提交改动。提交后请重试。')
  t.base = previous?.branch || p.base
  t.start = await git(p.path, 'rev-parse', '--verify', 'refs/heads/' + t.base)
  const branch = 'relay/' + t.seq + '-' + t.id.slice(0, 6)
  mkdirSync(join(dir, 'trees', p.id), { recursive: true })
  await git(p.path, 'worktree', 'add', '-b', branch, target, t.start)
  t.cwd = target
  t.branch = branch
}
export async function diff(t: Task) {
  const { patch, truncated } = await diffSnapshot(t, 'preview')
  return patch + (truncated ? '\n… 差异过长，已截断。' : '')
}
export async function diffSnapshot(t: Task, purpose: 'preview' | 'review') {
  if (!t.branch) return { patch: '', truncated: false }
  const output = [await git(t.cwd, 'diff', '--no-ext-diff', '--no-textconv', t.start, '--')]
  const paths = (await git(t.cwd, 'ls-files', '--others', '--exclude-standard', '-z'))
    .split('\0')
    .filter(Boolean)
  const fileLimit = 50
  const charLimit = 350000
  let truncated = paths.length > fileLimit
  if (truncated && purpose === 'review') return { patch: '', truncated }
  let length = output[0].length
  for (const path of paths.slice(0, fileLimit)) {
    const { stdout } = await exec(
      'git',
      [
        '-c',
        'core.quotePath=false',
        'diff',
        '--no-index',
        '--no-ext-diff',
        '--no-textconv',
        '--',
        '/dev/null',
        path,
      ],
      { cwd: t.cwd, maxBuffer: 256000, timeout: 5000 },
    ).catch((e: any) => {
      // git diff --no-index exits with 1 for a normal difference.
      if (e.code !== 1 || !e.stdout) truncated = true
      return { stdout: e.stdout || '未跟踪文件 ' + path }
    })
    output.push(stdout)
    length += stdout.length + 1
    if (length > charLimit) {
      truncated = true
      break
    }
  }
  const patch = output.join('\n').trim()
  return { patch: patch.slice(0, charLimit), truncated: truncated || patch.length > charLimit }
}
export async function deliver(t: Task, p: Project, op: string) {
  if (!t.branch || t.role !== 'worker') throw Error('仅工作分支支持交付。')
  await workspace(t, p, '')
  if (op === 'commit') {
    await git(t.cwd, 'add', '-A', '--', '.')
    return git(t.cwd, 'commit', '-m', t.title)
  }
  if (await git(t.cwd, 'status', '--porcelain')) throw Error('请先检查并提交当前改动。')
  if (op === 'merge') {
    if (
      (await git(p.path, 'branch', '--show-current')) !== t.base ||
      (await git(p.path, 'status', '--porcelain'))
    )
      throw Error('请先将项目切回 ' + t.base + ' 并清理未提交的改动。')
    // Preflight in Git's object store so a detected conflict leaves the user's checkout clean.
    const head = await git(p.path, 'rev-parse', 'HEAD')
    const tip = await git(t.cwd, 'rev-parse', 'HEAD')
    try {
      await git(p.path, 'merge-tree', '--write-tree', head, tip)
    } catch {
      throw Error('发现冲突或当前 Git 不支持合并预检。请先在任务分支解决冲突。')
    }
    if (
      (await git(p.path, 'rev-parse', 'HEAD')) !== head ||
      (await git(p.path, 'branch', '--show-current')) !== t.base ||
      (await git(p.path, 'status', '--porcelain'))
    )
      throw Error('项目状态已改变，请重试。')
    return git(p.path, 'merge', '--no-edit', '--', tip)
  }
  if (op === 'publish') {
    await git(t.cwd, 'push', '--set-upstream', 'origin', t.branch)
    if (!t.pr) {
      const existing = await cmd(
        t.cwd,
        'gh',
        'pr',
        'list',
        '--head',
        t.branch,
        '--json',
        'url',
        '--limit',
        '1',
      )
      if (!JSON.parse(existing).length)
        await cmd(
          t.cwd,
          'gh',
          'pr',
          'create',
          '--head',
          t.branch,
          '--base',
          t.base,
          '--title',
          t.title,
          '--body',
          t.messages
            .filter((m) => m.role === 'agent')
            .at(-1)
            ?.text.slice(0, 4000) || t.title,
        )
    }
  }
  return pull(t)
}
export async function pull(t: Task): Promise<Pull> {
  const data = JSON.parse(
    await cmd(
      t.cwd,
      'gh',
      'pr',
      'view',
      t.branch,
      '--json',
      'url,number,state,statusCheckRollup,reviewDecision',
    ),
  )
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(data.url))
    throw Error('不支持的 PR 地址')
  const checks = data.statusCheckRollup || []
  return {
    url: data.url,
    number: data.number,
    state: data.state,
    review: data.reviewDecision || '暂无审查',
    checks:
      checks
        .map((c: any) => (c.name || c.context) + ' · ' + (c.conclusion || c.state || c.status))
        .join('\n') || '暂无检查',
  }
}
