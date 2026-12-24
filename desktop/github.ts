import { cmd, git, pullStatus } from './git.js'
import { githubRepo } from './issues.js'
import { getRun, jobLog, listRuns, runJobs } from './githubActions.js'
import { actionJob } from './githubTypes.js'
import { setTimeout as delay } from 'node:timers/promises'
import type { Project, Pull } from './shared.js'
import type { GitHubCheck, GitHubDetail, GitHubItem, GitHubList, GitHubSource } from './githubTypes.js'

type Kind = 'issue' | 'pull'
const common = `number title state url updatedAt author { login }
  labels(first:10) { nodes { name } } assignees(first:10) { nodes { login } }`
const summary = 'headRefName baseRefName isDraft mergeable reviewDecision'
const pullFields = `headRefOid baseRefOid mergeStateStatus isCrossRepository isInMergeQueue
  latestReviews(last:12) { nodes { state body author { login } } }
  reviewThreads(last:40) { totalCount nodes { id isResolved isOutdated path line comments(first:1) { nodes { body } } } }
  changedFiles files(first:100) { nodes { path additions deletions } }
  statusCheckRollup { state contexts(first:100) { totalCount nodes {
    ... on CheckRun { name status conclusion detailsUrl }
    ... on StatusContext { context state targetUrl }
  } } }`
const description = 'body comments(last:12) { totalCount nodes { author { login } body } }'
const clean = (s: unknown, limit = 500): string => typeof s === 'string'
  ? s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, limit) : ''
const nodes = (connection: any): any[] => connection?.nodes?.filter(Boolean) ?? []
const sha = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s)

function numberOf(n: number) {
  if (!Number.isSafeInteger(n) || n < 1) throw Error('无效的 GitHub 编号。')
  return n
}
function url(repo: string, kind: string, n: number) {
  const path = kind === 'pull' ? 'pull' : kind === 'issue' ? 'issues' : kind === 'run' ? 'actions/runs' : ''
  if (!path) throw Error('未知的 GitHub 类型。')
  return 'https://github.com/' + repo + '/' + path + '/' + numberOf(n)
}

function transientReadFailure(error: unknown) {
  return error instanceof Error && !(error instanceof SyntaxError) &&
    !/HTTP 4\d\d|rate limit|auth login|credentials/i.test(error.message) &&
    /HTTP 50[0234]|timed? ?out|unexpected EOF|connection reset|TLS handshake|temporar(?:y|ily) unavailable|something went wrong/i.test(error.message)
}

async function graph(cwd: string, query: string, vars: Record<string, string | number | undefined>) {
  const args = Object.entries(vars).flatMap(([k, v]) => v === undefined ? [] :
    [typeof v === 'number' ? '-F' : '-f', k + '=' + v])
  const read = () => cmd(cwd, 'gh', 'api', '--hostname', 'github.com', 'graphql', '-f', 'query=' + query, ...args)
  // This helper accepts only our fixed queries. Never replay a GitHub mutation.
  const raw = await read().catch(async e => {
    if (!query.startsWith('query(') || !transientReadFailure(e)) throw e
    await delay(750)
    return read()
  })
  const result = JSON.parse(raw)
  if (result.errors?.length || !result.data) throw Error('GitHub 返回了不完整的结果。')
  return result.data
}

function item(repo: string, kind: Kind, data: any): GitHubItem {
  if (!data || data.url?.toLowerCase() !== url(repo, kind, data.number).toLowerCase() ||
      typeof data.title !== 'string' || typeof data.state !== 'string') throw Error('GitHub 来源或编号不匹配。')
  const rollup = data.statusCheckRollup?.state
  return {
    number: data.number, url: data.url, title: clean(data.title), state: data.state,
    author: clean(data.author?.login), updatedAt: clean(data.updatedAt),
    labels: nodes(data.labels).map(l => clean(l.name)), assignees: nodes(data.assignees).map(a => clean(a.login)),
    ...(kind === 'pull' && {
      branch: clean(data.headRefName), base: clean(data.baseRefName),
      draft: !!data.isDraft, review: clean(data.reviewDecision), conflict: data.mergeable === 'CONFLICTING',
      ci: !rollup ? 'none' : rollup === 'SUCCESS' ? 'passed' : ['FAILURE', 'ERROR'].includes(rollup) ? 'failed' : 'pending',
    }),
  }
}

async function readOne(cwd: string, repo: string, kind: Kind, number: number, full = true) {
  const [owner, name] = repo.split('/')
  const fields = kind === 'pull' ? summary + ' ' + (full ? pullFields : 'statusCheckRollup { state }') : ''
  const data = await graph(cwd, `query($owner:String!, $name:String!, $num:Int!) {
    repository(owner:$owner,name:$name) {
      target:${kind === 'pull' ? 'pullRequest' : 'issue'}(number:$num) { ${common} ${fields} ${full ? description : ''} }
    }
  }`, { owner, name, num: numberOf(number) })
  const target = data.repository?.target
  if (target?.number !== number) throw Error('仓库中没有这个编号的记录。')
  return target
}

async function list(cwd: string, repo: string, kind: Kind, d: any): Promise<GitHubList> {
  const { filter = 'open', cursor, query = '' } = d
  const pr = kind === 'pull'
  if (!(pr ? ['open','merged','closed','all','draft'] : ['open','closed','all']).includes(filter) ||
      (cursor !== undefined && (typeof cursor !== 'string' || !/^[a-zA-Z0-9+/=_:-]{1,512}$/.test(cursor))) ||
      typeof query !== 'string' || query.length > 150 || /[\x00-\x1f]/.test(query))
    throw Error('请检查筛选条件。')
  const term = query.trim()
  if (/^#?\d+$/.test(term)) {
    const row = await readOne(cwd, repo, kind, Number(term.replace('#','')), false)
    return { items: [item(repo, kind, row)], total: 1, hasMore: false }
  }
  const fields = common + (pr ? ' ' + summary + ' statusCheckRollup { state }' : '')
  const page = 'pageInfo { hasNextPage endCursor }'
  const size = 'first:20, after:$cursor'
  let data
  if (term || filter === 'draft') {
    const state = filter === 'draft' ? 'is:open draft:true' : filter === 'closed' && pr ?
      'is:closed is:unmerged' : filter === 'all' ? '' : 'is:' + filter
    const phrase = term ? ' in:title "' + term.replace(/["\\]/g, ' ') + '"' : ''
    const q = 'repo:' + repo + (pr ? ' is:pr ' : ' is:issue ') + state + ' sort:updated-desc' + phrase
    const result = await graph(cwd, `query($q:String!, $cursor:String) {
      search(type:ISSUE, query:$q, ${size}) { total:issueCount ${page}
        nodes { ... on ${pr ? 'PullRequest' : 'Issue'} { ${fields} } } }
    }`, { q, cursor })
    data = result.search
  } else {
    const [owner, name] = repo.split('/')
    const states = filter === 'all' ? '' : 'states:[' + filter.toUpperCase() + '],'
    const result = await graph(cwd, `query($owner:String!, $name:String!, $cursor:String) {
      repository(owner:$owner,name:$name) {
        rows:${pr ? 'pullRequests' : 'issues'}(${states} ${size}, orderBy:{field:UPDATED_AT,direction:DESC}) {
          total:totalCount ${page} nodes { ${fields} }
        }
      }
    }`, { owner, name, cursor })
    data = result.repository?.rows
  }
  if (!Array.isArray(data?.nodes) || !data.pageInfo) throw Error('GitHub 没有返回列表。')
  return { items: nodes(data).map(n => item(repo, kind, n)), total: data.total,
    hasMore: !!(data.pageInfo.hasNextPage && data.pageInfo.endCursor), cursor: data.pageInfo.endCursor ?? undefined }
}

function checkInfo(repo: string, c: any): GitHubCheck {
  return {
    name: clean(c.name || c.context), state: clean(c.conclusion || c.state || c.status) || 'PENDING',
    ...actionJob(repo, c.detailsUrl || c.targetUrl),
  }
}

export async function githubDetail(cwd: string, repo: string, kind: Kind, number: number): Promise<GitHubDetail> {
  const data = await readOne(cwd, repo, kind, number)
  const result: GitHubDetail = {
    ...item(repo, kind, data), body: clean(data.body, 32000), files: [], fileCount: 0, checks: [],
    comments: nodes(data.comments).map(c => ({ author: clean(c.author?.login), body: clean(c.body, 4000) })),
    truncated: data.comments?.totalCount > 12 || data.body?.length > 32000,
  }
  if (kind === 'issue') return result
  if (!sha(data.headRefOid) || !sha(data.baseRefOid)) throw Error('PR 返回了无效的提交。')
  const threads = nodes(data.reviewThreads).filter(t => t.isResolved === false && t.isOutdated === false)
  const contexts = data.statusCheckRollup?.contexts
  const checks = nodes(contexts)
  const reviews = nodes(data.latestReviews)
  const pull = pullStatus({ ...data, statusCheckRollup: checks, latestReviews: reviews }, threads)
  // A partial check list must never turn a red or incomplete rollup green.
  if (contexts?.totalCount > checks.length || result.ci === 'failed') pull.ci = result.ci
  return {
    ...result, pull, ci: pull.ci, fork: data.isCrossRepository, queued: !!data.isInMergeQueue,
    baseSha: data.baseRefOid, checks: checks.map(c => checkInfo(repo, c)),
    threads: threads.map(t => ({ id: t.id, path: clean(t.path), body: clean(nodes(t.comments)[0]?.body, 1600) })),
    fileCount: data.changedFiles, files: nodes(data.files).map(f => ({
      path: clean(f.path, 1024), additions: f.additions, deletions: f.deletions,
    })),
    truncated: result.truncated || contexts?.totalCount > checks.length ||
      data.changedFiles > 100 || data.reviewThreads?.totalCount > 40,
  }
}

function failRead(error: unknown): never {
  const message = error instanceof Error ? error.message : ''
  if (/ENOENT/.test(message)) throw Error('未找到 GitHub CLI，请安装 gh。')
  if (/rate limit/i.test(message)) throw Error('GitHub 请求次数已达上限，请稍后重试。')
  if (/auth login|HTTP 401|credentials/i.test(message)) throw Error('请运行 gh auth login 登录 GitHub。')
  if (transientReadFailure(error)) throw Error('暂时无法连接 GitHub，请检查网络或代理后重试。')
  if (/^([\u4e00-\u9fa5]|GitHub |PR )/.test(message)) throw error
  throw Error('读取 GitHub 失败，请检查仓库、编号、登录权限和网络。')
}

export async function github(project: Project, d: any) {
  const repo = await githubRepo(project)
  if (d.action === 'repo') return repo
  if (d.repo !== repo) throw Error('项目的 origin 已变更，请重新打开 GitHub 页面。')
  const cwd = project.path
  try {
    if (d.action === 'url') return url(repo, d.kind, d.number)
    if (d.action === 'runs') return await listRuns(cwd, repo, d.page, d.filter)
    if (d.action === 'run') {
      const [run, jobs] = await Promise.all([getRun(cwd,repo,d.number), runJobs(cwd,repo,d.number)])
      return { run, jobs }
    }
    if (d.action === 'log') return await jobLog(cwd,repo,d.runId,d.jobId)
    if (d.kind === 'pull' || d.kind === 'issue') {
      if (d.action === 'list') return await list(cwd,repo,d.kind,d)
      if (d.action === 'detail') return await githubDetail(cwd,repo,d.kind,d.number)
    }
    throw Error('未知的 GitHub 操作。')
  } catch (e) {
    failRead(e)
  }
}

async function taskPull(cwd: string, repo: string, number: number) {
  try {
    return await githubDetail(cwd, repo, 'pull', number)
  } catch (e) {
    if (!transientReadFailure(e)) throw e
  }

  // REST can verify the snapshot after GraphQL retries fail, but has no review or CI rollup.
  const pr = JSON.parse(await cmd(cwd, 'gh', 'api', '--hostname', 'github.com', '--method', 'GET',
    '/repos/' + repo + '/pulls/' + number))
  if (pr?.number !== number || pr.html_url?.toLowerCase() !== url(repo, 'pull', number).toLowerCase() ||
      pr.base?.repo?.full_name?.toLowerCase() !== repo.toLowerCase() || !['open', 'closed'].includes(pr.state))
    throw Error('GitHub 来源或编号不匹配。')
  if (!sha(pr.head?.sha) || !sha(pr.base?.sha)) throw Error('PR 返回了无效的提交。')
  const pull: Pull = {
    url: pr.html_url, number, headRefOid: pr.head.sha, isDraft: pr.draft,
    state: pr.merged === true ? 'MERGED' : pr.state.toUpperCase(),
    ci: 'pending', checks: '检查状态待刷新', review: '审查状态待刷新',
  }
  return { pull, baseSha: pr.base.sha }
}

// Only fetch an immutable revision verified against the selected repository.
// Do not move a local branch, write FETCH_HEAD or check out remote code while browsing.
export async function prepareGitHubTask(project: Project, input: GitHubSource) {
  const repo = await githubRepo(project)
  const { kind, number } = input
  const link = url(repo, kind, number)
  if (input.repo !== repo || input.url?.toLowerCase() !== link.toLowerCase())
    throw Error('GitHub 任务来源已变化，请刷新。')
  const source: GitHubSource = { kind, number, repo, url: link }
  let pull: Pull | undefined
  if (kind === 'issue') {
    await readOne(project.path, repo, kind, number, false).then(row => item(repo, kind, row))
  } else {
    const pr = kind === 'pull' ? await taskPull(project.path, repo, number).catch(failRead) : undefined
    pull = pr?.pull
    const revision = pull ? pull.headRefOid : (await getRun(project.path,repo,number)).sha
    if (!sha(revision) || revision !== input.sha) throw Error('目标提交已变化，请刷新后重新确认。')
    source.sha = revision
    if (pr) {
      if (input.baseSha && input.baseSha !== pr.baseSha) throw Error('基准提交已变化，请刷新后重新确认。')
      source.baseSha = pr.baseSha
    }
    for (const id of new Set([revision, pr?.baseSha])) {
      if (!id || await git(project.path, 'cat-file', '-e', id + '^{commit}').then(() => true, () => false)) continue
      if (await githubRepo(project) !== repo) throw Error('仓库已变更。')
      await git(project.path, '-c', 'credential.https://github.com.helper=!gh auth git-credential',
        'fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--refmap=', 'origin', id)
      await git(project.path, 'cat-file', '-e', id + '^{commit}')
    }
  }
  if (await githubRepo(project) !== repo) throw Error('仓库已变更。')
  return { source, pull }
}
