import { isDeepStrictEqual } from 'node:util'
import { git } from './git.js'
import { githubRepo } from './issues.js'
import { githubDetail } from './github.js'
import type { PullPreview } from './githubTypes.js'
import type { Project, Task } from './shared.js'

function check(t: Task, project: Project) {
  if (!t.cwd || !t.branch || !t.base || t.role !== 'worker' || t.archived || t.legacyImport ||
      (t.github && t.github.kind !== 'issue') || t.project !== project.id || project.removed)
    throw Error('当前任务不支持更改关联 PR。')
}

function parse(value: string, repo: string) {
  if (typeof value !== 'string' || value.length > 256) throw Error('请输入 PR 编号或 GitHub 链接。')
  const raw = value.trim()
  const url = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/([1-9]\d*)\/?$/i.exec(raw)
  if (url && url[1].toLowerCase() !== repo.toLowerCase()) throw Error('只能关联当前仓库的 PR。')
  const number = Number(url ? url[2] : /^#?([1-9]\d*)$/.exec(raw)?.[1])
  if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647)
    throw Error('请输入 PR 编号或当前仓库的 GitHub PR 链接。')
  return number
}

async function inspect(t: Task, project: Project, value: string) {
  check(t, project)
  const repo = await githubRepo(project)
  if (t.github && t.github.repo.toLowerCase() !== repo.toLowerCase()) throw Error('Issue 来源仓库已变化。')
  const number = parse(value, repo)
  const detail = await githubDetail(project.path, repo, 'pull', number).catch(() => {
    throw Error('无法读取此 PR，请核对 GitHub 登录状态、权限和编号。')
  })
  const pull = detail.pull
  if (!pull?.headRefOid || !detail.baseSha || !detail.branch || !detail.base || !['OPEN', 'MERGED', 'CLOSED'].includes(pull.state))
    throw Error('GitHub 返回的 PR 信息不完整。')
  const [branch, head, origin, workspaceOrigin] = await Promise.all([
    git(t.cwd, 'symbolic-ref', '--quiet', 'HEAD').catch(() => ''), git(t.cwd, 'rev-parse', 'HEAD'),
    githubRepo(project), githubRepo({ ...project, path: t.cwd }),
  ])
  check(t, project)
  if (origin !== repo || workspaceOrigin.toLowerCase() !== repo.toLowerCase() || branch !== 'refs/heads/' + t.branch)
    throw Error('项目仓库或当前工作分支已变化。')
  const sameBranch = detail.fork === false && detail.branch === t.branch && detail.base === t.base
  const preview: PullPreview = { repo, number, title: detail.title, url: pull.url, head: detail.branch, base: detail.base,
    sha: pull.headRefOid, baseSha: detail.baseSha, watch: !sameBranch || pull.headRefOid !== head }
  return { preview, pull, sameBranch }
}

export async function previewPull(t: Task, project: Project, value: string) {
  if (t.pr) throw Error('请先取消原有 PR 关联。')
  const { preview, pull } = await inspect(t, project, value)
  if (pull.state !== 'OPEN') throw Error('请选择开放中的 PR。')
  return preview
}

export async function trackPull(t: Task, project: Project, d: { preview?: PullPreview; unlink?: string }, stopped: () => boolean) {
  check(t, project)
  if (d.unlink) {
    if (!t.pr || d.unlink !== t.pr.url) throw Error('关联 PR 已变化，请刷新。')
    t.ignoredPull = t.pr.url.toLowerCase()
    delete t.pr
    delete t.prTracking
    return true
  }
  if (t.pr || !d.preview) throw Error('请先核对需要关联的 PR。')
  const { preview, pull } = await inspect(t, project, d.preview.url)
  if (stopped() || t.pr || pull.state !== 'OPEN' || !isDeepStrictEqual(preview, d.preview))
    throw Error('仓库、分支或 PR 已变化，请重新核对。')
  t.pr = pull
  t.prTracking = preview.watch ? 'watch' : 'linked'
  delete t.ignoredPull
  return true
}

// A watch never upgrades to write/repair rights during a background poll.
// Conversely, a retargeted PR loses automatic actions immediately.
export async function trackedPull(t: Task, project: Project, publish = false) {
  if (!t.pr || !t.prTracking) throw Error('关联 PR 已变化，请刷新。')
  const { pull, sameBranch } = await inspect(t, project, t.pr.url)
  if (!sameBranch) t.prTracking = 'watch'
  if (publish && (t.prTracking === 'watch' || pull.state !== 'OPEN'))
    throw Error('PR 已关闭或仅跟踪状态，请核对后再推送。')
  return pull
}
