import type { Pull } from './shared.js'

export type GitHubPage<T> = { items: T[]; hasMore: boolean }
export type GitHubRun = {
  id: number
  number: number
  url: string
  title: string
  workflow: string
  branch: string
  sha: string
  event: string
  status: string
  conclusion: string
  updatedAt: string
  actor: string
  pr?: number
}
export type GitHubJob = {
  id: number
  name: string
  status: string
  conclusion: string
  url: string
  failedSteps: string[]
}

export type GitHubSource = {
  kind: 'pull' | 'issue' | 'run'
  repo: string
  number: number // REST id for runs
  url: string
  sha?: string
  baseSha?: string
}
export type GitHubDraft = { source: GitHubSource; text: string; title: string; review?: boolean }
export type PullPreview = {
  repo: string; number: number; url: string; title: string; head: string; base: string; sha: string; baseSha: string
  watch: boolean
}
export type GitHubItem = {
  number: number
  title: string
  state: string
  author: string
  url: string
  updatedAt: string
  labels: string[]
  assignees: string[]
  branch?: string
  base?: string
  ci?: Pull['ci']
  review?: string
  conflict?: boolean
  draft?: boolean
}
export type GitHubList = GitHubPage<GitHubItem> & { cursor?: string; total: number }
export type GitHubCheck = { name: string; state: string; runId?: number; jobId?: number }

export function actionJob(repo: string, url: unknown) {
  if (typeof url !== 'string') return
  const parts = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/actions\/runs\/(\d+)\/job\/(\d+)(?:[?#].*)?$/i.exec(url)
  if (!parts || parts[1].toLowerCase() !== repo.toLowerCase()) return
  const runId = Number(parts[2]), jobId = Number(parts[3])
  if (Number.isSafeInteger(runId) && runId > 0 && Number.isSafeInteger(jobId) && jobId > 0)
    return { runId, jobId }
}
export type GitHubDetail = GitHubItem & {
  threads?: { id: string; path: string; body: string }[]
  queued?: boolean
  body: string
  comments: { author: string; body: string }[]
  pull?: Pull
  baseSha?: string
  fork?: boolean
  checks: GitHubCheck[]
  files: { path: string; additions: number; deletions: number }[]
  fileCount: number
  truncated?: boolean
}
