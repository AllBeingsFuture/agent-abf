import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { State, Task } from './shared.js'
import type { Insights } from './taskStatus.js'
import { macPath } from './discovery.js'
import { activeTerminal } from './terminal.js'
import { activeDevServer } from './devserver.js'

const run = promisify(execFile)
async function scan(t: Task, path: string, signal: AbortSignal) {
  const git = async (...args: string[]) => (await run('git', [
    '--no-optional-locks', '-c', 'core.fsmonitor=false', ...args,
  ], {
    cwd: t.cwd, timeout: 4000, maxBuffer: 512 * 1024, encoding: 'utf8', signal,
    env: { ...process.env, PATH: path, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
  })).stdout
  const rows = (await git('status', '--porcelain=v2', '--branch', '--no-renames',
    '--untracked-files=all', '-z')).split('\0').filter(Boolean)
  if (!rows.includes('# branch.head ' + t.branch)) throw Error('工作区已切换分支')
  const changed = rows.filter(row => !row.startsWith('# '))
  const cleanHead = !changed.length
    ? rows.find(row => row.startsWith('# branch.oid '))?.slice('# branch.oid '.length)
    : undefined
  const paths = new Set(changed.filter(row => row.startsWith('? ')).map(row => row.slice(2)))
  const untracked = paths.size
  // Compare against the task's original base, including commits on the task branch.
  const diff = await git('diff', '--no-ext-diff', '--no-textconv', '--no-renames',
    '--numstat', '-z', t.start, '--')
  let added = 0, removed = 0
  for (const row of diff.split('\0')) {
    if (!row) continue
    const fields = row.split('\t')
    added += Number(fields[0]) || 0
    removed += Number(fields[1]) || 0
    paths.add(fields.slice(2).join('\t'))
  }
  return {
    paths,
    stats: { files: paths.size, added, removed, untracked, cleanHead, measured: Date.now() },
  }
}

export async function insights(state: State, project?: string): Promise<Insights> {
  const removed = new Set(state.projects?.filter(p => p.removed).map(p => p.id))
  const group = state.projectGroups?.find(g => g.id === project)
  const visible = state.tasks.filter(t => (!project || t.project === project || group?.projects.includes(t.project)) &&
    !t.archived && !t.folded && !removed.has(t.project))
  const jobs: Insights['jobs'] = []
  for (const { id } of visible) {
    const terminal = activeTerminal(id)
    const dev = activeDevServer(id)
    if (terminal) jobs.push({ id, kind: 'terminal', key: terminal })
    if (dev) jobs.push({ id, kind: 'devserver', ...dev })
  }
  const tasks = visible.filter(t => t.phase !== 'done' &&
    t.role === 'worker' && t.cwd && t.branch && /^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(t.start))
  const result: Insights = { stats: {}, overlaps: [], jobs, partial: tasks.length > 24 }
  if (!tasks.length) return result
  // Bound each refresh independently of the number of historic tasks in a project.
  const queue = tasks.sort((a, b) => Number(b.phase === 'running') - Number(a.phase === 'running') ||
    b.updated - a.updated).slice(0, 24)
  const order = new Map(queue.map((t, i) => [t.id, i]))
  const owners = new Map<string, Insights['overlaps'][number]>()
  const path = macPath()
  const signal = AbortSignal.timeout(6000)
  async function next() {
    while (queue.length && !signal.aborted) {
      const task = queue.shift()!
      try {
        const { paths, stats } = await scan(task, path, signal)
        result.stats[task.id] = stats
        if (paths.size > 1000) result.partial = true
        let count = 0
        for (const name of paths) {
          if (++count > 1000) break
          const key = task.project + '\0' + name
          let group = owners.get(key)
          if (!group) owners.set(key, group = { path: name, ids: [] })
          group.ids.push(task.id)
        }
      } catch {
        result.partial = true
      }
    }
  }
  await Promise.all([next(), next(), next()])
  const overlaps = [...owners.values()].filter(item => item.ids.length > 1)
  result.partial ||= !!queue.length || overlaps.length > 80
  result.overlaps = overlaps.sort((a, b) => a.path.localeCompare(b.path)).slice(0, 80)
  for (const item of result.overlaps) item.ids.sort((a, b) => order.get(a)! - order.get(b)!)
  return result
}
