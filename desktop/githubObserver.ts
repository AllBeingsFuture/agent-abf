import type { Engine } from './engine.js'
import type { Project, Task } from './shared.js'
import { cmd, git, pullStatus } from './git.js'
import { githubRepo } from './issues.js'

type Schedule = { due: number; failures: number; cursor: number }
const schedules = new WeakMap<Engine, Map<Project, Schedule>>()
const polling = new WeakSet<Engine>()

function eligible(t: Task) {
  return t.role === 'worker' && !t.archived && (t.phase === 'review' || t.phase === 'running') &&
    t.cwd && t.branch && t.base && !t.pr && !t.legacyImport && (!t.github || t.github.kind === 'issue')
}

async function localHead(project: Project, cwd: string, branch: string, repo: string) {
  const origin = await githubRepo({ ...project, path: cwd })
  if (origin.toLowerCase() !== repo) return
  const [sha, ref] = (await git(cwd, 'rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD')).split('\n')
  if (ref === 'refs/heads/' + branch && /^[\da-f]{40}$/.test(sha)) return sha
}

// Build aliases from numeric offsets only. User-controlled names stay in GraphQL variables.
async function discover(engine: Engine, project: Project, batch: Task[]) {
  const repo = (await githubRepo(project)).toLowerCase()
  const [owner, name] = repo.split('/')
  const candidates = []
  const fields = []
  const params = ['$owner:String!', '$name:String!']
  const args = ['-f', 'owner=' + owner, '-f', 'name=' + name]
  for (const task of batch) {
    const { branch, base, cwd } = task
    if (engine.quitting || !eligible(task) || (task.github && task.github.repo.toLowerCase() !== repo)) continue
    const sha = await localHead(project, cwd, branch, repo).catch(() => undefined)
    if (!sha) continue
    const i = candidates.length
    candidates.push({ task, branch, base, cwd, sha })
    params.push('$head' + i + ':String!', '$base' + i + ':String!')
    args.push('-f', 'head' + i + '=' + branch, '-f', 'base' + i + '=' + base)
    fields.push(`p${i}:pullRequests(first:2, states:[OPEN], headRefName:$head${i}, baseRefName:$base${i}) {
      totalCount nodes { ...ObservedPull }
    }`)
  }
  if (!candidates.length || engine.quitting || engine.detached || project.removed || !engine.state.gh ||
      !engine.state.projects.includes(project)) return
  const query = `query(${params.join(',')}) {
    repository(owner:$owner, name:$name) { nameWithOwner isFork ${fields.join('\n')} }
  }
  fragment ObservedPull on PullRequest {
    number url state headRefName headRefOid baseRefName isCrossRepository
    headRepository { nameWithOwner } baseRepository { nameWithOwner }
    isDraft mergeable mergeStateStatus reviewDecision
    statusCheckRollup { contexts(first:40) {
      pageInfo { hasNextPage }
      nodes { ... on CheckRun { name status conclusion } ... on StatusContext { context state } }
    } }
  }`
  const response = JSON.parse(await cmd(project.path, 'gh', 'api', 'graphql', '--hostname', 'github.com',
    '-f', 'query=' + query, ...args))
  const remote = response?.data?.repository
  if (response?.errors?.length || !remote) throw Error('GitHub 未返回完整结果。')
  const matches = (value: unknown, expected: string) =>
    typeof value === 'string' && value.toLowerCase() === expected
  if (remote.isFork !== false || !matches(remote.nameWithOwner, repo) ||
      (await githubRepo(project)).toLowerCase() !== repo) return

  let changed = false
  for (const [i, { task, branch, base, cwd, sha }] of candidates.entries()) {
    const page = remote['p' + i]
    if (page?.totalCount !== 1 || !Array.isArray(page.nodes) || page.nodes.length !== 1) continue
    const pr = page.nodes[0]
    if (pr?.state !== 'OPEN' || pr.isCrossRepository !== false || pr.headRefName !== branch ||
        (task.ignoredPull && matches(pr.url, task.ignoredPull)) ||
        pr.baseRefName !== base || pr.headRefOid !== sha || !Number.isSafeInteger(pr.number) || pr.number < 1 ||
        !matches(pr.headRepository?.nameWithOwner, repo) ||
        !matches(pr.baseRepository?.nameWithOwner, repo) ||
        !matches(pr.url, 'https://github.com/' + repo + '/pull/' + pr.number)) continue
    const contexts = pr.statusCheckRollup?.contexts
    const checks = Array.isArray(contexts?.nodes) ? contexts.nodes.filter(Boolean) : []
    if (contexts && (contexts.pageInfo?.hasNextPage !== false || checks.length !== contexts.nodes?.length))
      checks.push({ name: '更多检查待刷新', status: 'PENDING' })
    const snapshot = pullStatus({ ...pr, latestReviews: [], statusCheckRollup: checks })
    if (await localHead(project, cwd, branch, repo).catch(() => undefined) !== sha) continue
    if (engine.quitting || engine.detached || !engine.state.gh || !engine.state.projects.includes(project) || project.removed ||
        !engine.state.tasks.includes(task) || !eligible(task) || engine.busy.has(task.id) ||
        task.project !== project.id || task.cwd !== cwd || task.branch !== branch || task.base !== base ||
        (task.github && task.github.repo.toLowerCase() !== repo)) continue
    task.pr = snapshot
    changed = true
  }
  if (changed && !engine.quitting) engine.save()
}

// Discovery is read-only on GitHub. Leave all feedback handling to the normal refresh path.
export async function pollGitHub(engine: Engine) {
  if (engine.quitting || !engine.state.gh || polling.has(engine)) return
  polling.add(engine)
  try {
    const timers = schedules.get(engine) ?? new Map<Project, Schedule>()
    schedules.set(engine, timers)
    const projects = engine.state.projects.filter(p => p.base && !p.removed)
    for (const p of timers.keys()) if (!projects.includes(p)) timers.delete(p)
    const now = Date.now()
    const due = (p: Project) => timers.get(p)?.due ?? 0
    let budget = 6
    for (const project of projects.sort((a, b) => due(a) - due(b))) {
      if (due(project) > now || !budget || engine.quitting || engine.detached || !engine.state.gh) break
      const tasks = engine.state.tasks.filter(t => t.project === project.id && eligible(t) && !engine.busy.has(t.id))
      if (!tasks.length) continue
      budget--
      const timer = timers.get(project) ?? { due: 0, failures: 0, cursor: 0 }
      const offset = timer.cursor % tasks.length
      const batch = tasks.slice(offset, offset + 12)
      try {
        await discover(engine, project, batch)
        timer.failures = 0
        timer.cursor = (offset + batch.length) % tasks.length
      } catch {
        // Offline, signed out or forbidden. Retry more slowly without interrupting normal work.
        timer.failures = Math.min(timer.failures + 1, 5)
      }
      timer.due = Date.now() + Math.min(30 * 60000, 120000 * 2 ** timer.failures)
      timers.set(project, timer)
    }
  } finally {
    polling.delete(engine)
  }
}
