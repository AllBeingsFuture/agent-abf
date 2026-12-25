import { spawn } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'
import { macPath } from './discovery.js'
import { cmd } from './git.js'
import { workspaceEnv } from './workspaceEnv.js'
import type { GitHubJob, GitHubPage, GitHubRun } from './githubTypes.js'

const filters = ['all', 'failure', 'success', 'in_progress', 'queued', 'cancelled']
const failed = ['failure', 'timed_out', 'startup_failure', 'action_required']
const gh = ['api', '--hostname', 'github.com', '--method', 'GET']

function base(repo: string) {
  if (typeof repo !== 'string' || !/^[\w-]{1,100}\/[\w.-]{1,100}$/.test(repo) ||
      /\/\.{1,2}$/.test(repo)) throw Error('无效的 GitHub 仓库。')
  return '/repos/' + repo + '/actions'
}

function positive(value: number) {
  if (!Number.isSafeInteger(value) || value < 1) throw Error('无效的 GitHub 编号或页码。')
  return value
}

const clip = (s: unknown, limit = 200) => typeof s === 'string' ? s.slice(0, limit) : ''

function runInfo(repo: string, r: any): GitHubRun {
  if (r.repository?.full_name && r.repository.full_name.toLowerCase() !== repo.toLowerCase())
    throw Error('运行记录与仓库不匹配。')
  const pr = r.pull_requests?.[0]?.number
  return {
    id: positive(r.id), number: positive(r.run_number),
    url: 'https://github.com/' + repo + '/actions/runs/' + r.id,
    title: clip(r.display_title || r.name, 500), workflow: clip(r.name), branch: clip(r.head_branch, 512),
    sha: clip(r.head_sha, 64), event: clip(r.event), status: clip(r.status),
    conclusion: clip(r.conclusion), updatedAt: clip(r.updated_at), actor: clip(r.actor?.login),
    pr: Number.isSafeInteger(pr) && pr > 0 ? pr : undefined,
  }
}

export async function getRun(cwd: string, repo: string, runId: number): Promise<GitHubRun> {
  const path = base(repo) + '/runs/' + positive(runId)
  const run = runInfo(repo, JSON.parse(await cmd(cwd, 'gh', ...gh, path)))
  if (run.id !== runId || !/^[0-9a-f]{40}$/.test(run.sha)) throw Error('运行记录或提交编号不匹配。')
  return run
}

export async function listRuns(cwd: string, repo: string, page: number, filter: string): Promise<GitHubPage<GitHubRun>> {
  if (!filters.includes(filter)) throw Error('无效的 Actions 状态。')
  const size = 20
  const path = base(repo) + '/runs?per_page=' + size + '&page=' + positive(page) +
    (filter === 'all' ? '' : '&status=' + filter)
  const data = JSON.parse(await cmd(cwd, 'gh', ...gh, path))
  const items = data.workflow_runs.map((r: any) => runInfo(repo, r))
  // GitHub caps filtered result sets at 1,000 even when total_count is larger.
  const total = filter === 'all' ? data.total_count : Math.min(1000, data.total_count)
  return { items, hasMore: !!items.length && page * size < total }
}

export async function runJobs(cwd: string, repo: string, runId: number): Promise<GitHubJob[]> {
  const path = base(repo) + '/runs/' + positive(runId) + '/jobs?per_page=100'
  const items: GitHubJob[] = []
  for (let page = 1; page <= 10; page++) {
    const data = JSON.parse(await cmd(cwd, 'gh', ...gh, path + '&page=' + page))
    for (const job of data.jobs) {
      if (job.run_id !== runId) throw Error('作业与运行记录不匹配。')
      items.push({
        id: positive(job.id), name: clip(job.name), status: clip(job.status), conclusion: clip(job.conclusion),
        url: 'https://github.com/' + repo + '/actions/runs/' + runId + '/job/' + job.id,
        failedSteps: (job.steps ?? []).filter((s: any) => failed.includes(s.conclusion))
          .slice(0, 25).map((s: any) => clip(s.name)),
      })
    }
    if (!data.jobs.length || items.length >= data.total_count) return items
  }
  throw Error('作业超过 1000 项，请在 GitHub 查看。')
}

function cleanLog(input: string) {
  return stripVTControlCharacters(input)
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/https?:\/\/[^\s/@]+@/gi, 'https://***@')
    .replace(/(https?:\/\/[^?\s]+)\?\S+/gi, '$1?***')
    .replace(/(?:github_pat_|gh[opusr]_|sk-)[\w-]{8,}/gi, '***')
    .replace(/((?:authorization|cookie|password|passwd|secret|api[_-]?key|token|access[_-]?key)\b["']?[ \t]*[:=][ \t]*|bearer[ \t]+).*/gi, '$1***')
    .trimEnd()
}

// A job can emit many megabytes. Keep a small tail, then redact before slicing for the UI.
async function logTail(cwd: string, path: string, allowEscapes = true): Promise<string> {
  const opts = allowEscapes ? ['--allow-escape-sequences'] : []
  const child = spawn('gh', [...gh, ...opts, path], {
    cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, killSignal: 'SIGKILL',
    env: { ...workspaceEnv(), PATH: macPath(), GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
  })
  let tail = '', stderr = '', truncated = false
  child.stdout.setEncoding('utf8').on('data', (s: string) => {
    tail += s
    if (tail.length > 65536) {
      tail = tail.slice(-65536)
      truncated = true
    }
  })
  child.stderr.setEncoding('utf8').on('data', (s: string) => { stderr = (stderr + s).slice(-1500) })
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  if (code !== 0) {
    if (allowEscapes && /unknown flag: --allow-escape-sequences/.test(stderr)) return logTail(cwd, path, false)
    // Errors from redirected downloads can include signed URLs. Never pass them on.
    throw Error('无法读取作业日志，请检查权限或日志是否已过期。')
  }
  if (truncated) tail = tail.slice(tail.indexOf('\n') + 1)
  const text = cleanLog(tail)
  return truncated || text.length > 12000 ? '… 仅显示日志末尾 …\n' + text.slice(-11980) : text
}

export async function jobLog(cwd: string, repo: string, runId: number, jobId: number): Promise<string> {
  positive(runId)
  const path = base(repo) + '/jobs/' + positive(jobId)
  const job = JSON.parse(await cmd(cwd, 'gh', ...gh, path))
  if (job.run_id !== runId || job.id !== jobId || !failed.includes(job.conclusion))
    throw Error('仅可读取本次运行的失败作业日志。')
  return logTail(cwd, path + '/logs')
}
