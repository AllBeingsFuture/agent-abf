import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import type { Project, Task, Pull } from './shared.js'
import { macPath } from './acp.js'
import { actionJob } from './githubTypes.js'
import { workspaceEnv } from './workspaceEnv.js'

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
          ...workspaceEnv(),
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
export function taskBranch(t: Task, prefix: 'abf' | 'relay' = 'abf') {
  return prefix + '/' + t.seq + '-' + t.id.slice(0, 6)
}
export async function workspace(t: Task, p: Project, dir: string, previous?: Task, onBranch?: () => void) {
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
  if (!dir) throw Error('请先发送消息以重新打开工作区。')
  const target = join(dir, 'trees', p.id, t.id)
  if (t.branch && !t.checkoutPending) {
    // Archive cleanup retains the local branch. Reopen that same branch.
    await git(p.path, 'rev-parse', '--verify', 'refs/heads/' + t.branch)
    await addTree(p.path, '--', target, t.branch)
    t.cwd = target
    return
  }
  const branch = taskBranch(t)
  mkdirSync(join(dir, 'trees', p.id), { recursive: true })
  if (!t.checkoutPending) {
    if (previous?.cwd && (await git(previous.cwd, 'status', '--porcelain')))
      throw Error('前置任务仍有未提交改动。提交后请重试。')
    t.base = previous?.branch || t.workflow?.baseBranch || p.base
    t.start = t.github?.sha || t.forkOf?.head || t.teamBase || await localHead(p, t.base)
    // Record ownership only after exclusive creation. A failed checkout must
    // neither strand this branch nor cause us to adopt a pre-existing branch.
    await git(p.path, 'branch', '--no-track', branch, t.start)
    t.branch = branch
    t.checkoutPending = true
    onBranch?.()
  } else if (t.branch !== branch || await localHead(p, branch) !== t.start) {
    throw Error('任务分支已变更，请检查工作区后重试。')
  }
  if (existsSync(join(target, '.git'))) {
    // A post-checkout hook may have failed after registration.
    const actual = realpathSync(target)
    if (actual !== join(realpathSync(dir), 'trees', p.id, t.id)) throw Error('工作区路径已变化。')
    const expected = 'worktree ' + actual.split(sep).join('/')
    const entries = (await git(p.path, 'worktree', 'list', '--porcelain', '-z')).split('\0\0')
    const registered = entries.some(entry => {
      const [path, head, ref, ...flags] = entry.split('\0')
      return path === expected && head === 'HEAD ' + t.start && ref === 'branch refs/heads/' + branch &&
        !flags.some(flag => /^locked(?: |$)/.test(flag))
    })
    if (!registered || await git(target, 'status', '--porcelain'))
      throw Error('已有工作区与任务不一致或包含改动，请检查后重试。')
  } else await addTree(p.path, '--', target, branch)
  t.cwd = target
  delete t.checkoutPending
}
export async function pull(t: Task): Promise<Pull> {
  // An imported PR lives on a detached copy of its head, with an unrelated local branch name.
  const linked = t.pr && /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(t.pr.url)
  if (!linked) throw Error('不支持的 PR 地址')
  const data = JSON.parse(
    await cmd(
      t.cwd,
      'gh',
      'pr',
      'view',
      linked[2], '--repo', 'github.com/' + linked[1],
      '--json',
      'url,number,state,statusCheckRollup,reviewDecision,latestReviews,mergeable,mergeStateStatus,isDraft,headRefOid',
    ),
  )
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/.exec(data.url)
  if (!match || t.pr?.url !== data.url)
    throw Error('不支持的 PR 地址')
  let threads = []
  if (data.state === 'OPEN' && !t.archived && !t.folded && t.workflow?.autoFeedback) {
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
