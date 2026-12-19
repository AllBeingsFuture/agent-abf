import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Project, Task, Pull } from './shared.js'
import { macPath } from './acp.js'
import { actionJob } from './githubTypes.js'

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
export async function localBranches(p: Project) {
  if (!p.base || p.removed) throw Error('请选择本地 Git 项目。')
  const rows = await git(p.path, 'for-each-ref', '--sort=refname', '--format=%(refname:strip=2)%00%(objectname)%00%(HEAD)', 'refs/heads/')
  return rows.split('\n').filter(Boolean).map(row => {
    const [name, head, current] = row.split('\0')
    return { name, head, current: current === '*' }
  })
}

// A branch is a literal local ref, never a revision expression supplied by the UI.
export async function localHead(p: Project, branch: string) {
  if (!p.base || typeof branch !== 'string' || !branch || branch.includes('\0'))
    throw Error('请选择本地分支。')
  const head = await git(p.path, 'show-ref', '--verify', '--hash', 'refs/heads/' + branch).catch(() => '')
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head))
    throw Error('本地分支不存在，请刷新后重新选择起点。')
  return head
}
// Concurrent worktree additions can observe another checkout's half-written
// .git/worktrees/*/commondir. Serialize only registration within this repo.
const registering = new Map<string, Promise<string>>()
async function addTree(path: string, ...args: string[]) {
  const previous = registering.get(path)
  const current = Promise.resolve(previous).catch(() => {}).then(() => git(path, 'worktree', 'add', ...args))
  registering.set(path, current)
  try { await current }
  finally { if (registering.get(path) === current) registering.delete(path) }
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
    await addTree(p.path, '--', target, t.branch)
    t.cwd = target
    return
  }
  if (previous?.cwd && (await git(previous.cwd, 'status', '--porcelain')))
    throw Error('前置任务仍有未提交改动。提交后请重试。')
  t.base = previous?.branch || t.workflow?.baseBranch || p.base
  t.start = t.github?.sha || t.legacyImport?.sha || t.forkOf?.head || t.proposalBase || t.competition?.base || t.batch?.head || t.teamBase ||
    await localHead(p, t.base)
  const branch = 'relay/' + t.seq + '-' + t.id.slice(0, 6)
  mkdirSync(join(dir, 'trees', p.id), { recursive: true })
  await addTree(p.path, '-b', branch, target, t.start)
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
  if (op === 'publish' && t.prTracking === 'watch') throw Error('此 PR 仅跟踪状态，请先取消关联。')
  if ((t.github?.sha || t.legacyImport?.sha) && op !== 'commit') throw Error('导入的提交快照只允许本地提交，无法直接交付到原分支。')
  if (t.legacyImport && op === 'publish') throw Error('此来源已停用，不能推送。')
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
    const urls = await git(t.cwd, 'remote', 'get-url', '--push', '--all', 'origin')
    const origin = await git(t.cwd, 'remote', 'get-url', 'origin')
    if (urls !== origin || !/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)[\w-]+\/[\w.-]+\/?$/i.test(origin))
      throw Error('仅支持推送到与 origin 一致的 GitHub 仓库。')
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
  // An imported PR lives on a detached copy of its head, with an unrelated local branch name.
  const linked = t.pr && /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(t.pr.url)
  if (t.pr && !linked) throw Error('不支持的 PR 地址')
  const data = JSON.parse(
    await cmd(
      t.cwd,
      'gh',
      'pr',
      'view',
      ...(linked ? [linked[2], '--repo', 'github.com/' + linked[1]] : [t.branch]),
      '--json',
      'url,number,state,statusCheckRollup,reviewDecision,latestReviews,mergeable,mergeStateStatus,isDraft,headRefOid',
    ),
  )
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/.exec(data.url)
  if (!match || (t.pr && t.pr.url !== data.url))
    throw Error('不支持的 PR 地址')
  let threads = []
  if (data.state === 'OPEN' && t.workflow?.autoFeedback) {
    const query = `query ($owner:String!, $repo:String!, $number:Int!) {
      repository(owner:$owner, name:$repo) { pullRequest(number:$number) {
        headRefOid reviewThreads(last:50) { nodes {
          isResolved isOutdated path line comments(first:1) { nodes { body } }
        } }
      } }
    }`
    const result = await cmd(t.cwd, 'gh', 'api', 'graphql', '--hostname', 'github.com', '-f', 'query=' + query,
      '-f', 'owner=' + match[1], '-f', 'repo=' + match[2], '-F', 'number=' + match[3])
      .then(raw => JSON.parse(raw)?.data?.repository?.pullRequest).catch(() => null)
    if (result?.headRefOid === data.headRefOid) threads = result?.reviewThreads?.nodes || []
  }
  return pullStatus(data, threads)
}

export function pullStatus(data: any, threads: any[] = []): Pull {
  const repo = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/\d+$/.exec(data.url)?.[1]
  const checks = (data.statusCheckRollup || []).map((c: any) => {
    const state = c.conclusion || c.state || c.status
    return { state, text: (c.name || c.context) + ' · ' + state, job: repo && actionJob(repo, c.detailsUrl) }
  })
  const failed = checks.filter((c: any) =>
    ['ERROR', 'FAILURE', 'FAILED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(c.state))
  const passed = checks.every((c: any) => ['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(c.state))
  const feedback = (data.latestReviews || [])
    .filter((r: any) => r.state === 'CHANGES_REQUESTED' && r.body?.trim())
    .map((r: any) => r.body.trim().slice(0, 1600))
  for (const thread of threads) {
    const body = thread?.comments?.nodes?.[0]?.body?.trim()
    if (body && thread.isResolved === false && thread.isOutdated === false)
      feedback.push(thread.path + (thread.line ? ':' + thread.line : '') + ' · ' + body.slice(0, 1000))
  }
  return {
    url: data.url,
    number: data.number,
    state: data.state,
    review: data.reviewDecision || '暂无审查',
    checks: checks.map((c: any) => c.text).join('\n').slice(0, 12000) || '暂无检查',
    ci: !checks.length ? 'none' : failed.length ? 'failed' : passed ? 'passed' : 'pending',
    failures: failed.map((c: any) => c.text).join('\n').slice(0, 2000),
    failedJob: failed.find((c: any) => c.job)?.job,
    feedback: feedback.join('\n').slice(0, 5000),
    mergeable: data.mergeable,
    mergeStateStatus: data.mergeStateStatus,
    isDraft: data.isDraft,
    headRefOid: data.headRefOid,
    checkedAt: Date.now(),
  }
}
