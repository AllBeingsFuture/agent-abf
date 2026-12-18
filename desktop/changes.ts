import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { macPath } from './discovery.js'
import type { FileChange, ChangeList, FilePatch } from './patchLines.js'
import type { Task } from './shared.js'

const run = promisify(execFile)
const maxFiles = 1000
const maxPatch = 350000
const diffFlags = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--submodule=short']
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
type Query = { scope: string; path?: string }

function parseFiles(raw: string) {
  const rows = raw.split('\0')
  const result = new Map<string, FileChange>()
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (row.startsWith(':')) {
      const path = rows[++i]
      result.set(path, { path, status: row.slice(-1) })
    } else if (row) {
      const [added, removed, ...name] = row.split('\t')
      const file = result.get(name.join('\t'))
      if (!file) continue
      if (added === '-') file.binary = true
      else Object.assign(file, { added: Number(added), removed: Number(removed) })
    }
  }
  return result
}

// Always resolve revisions here. The renderer may only select the task's own
// recent commits and literal paths returned by its current diff.
export async function changes(t: Task, query: Query): Promise<ChangeList | FilePatch> {
  if (!t.cwd || !t.branch || !sha.test(t.start)) throw Error('当前任务没有可用的 Git 工作区。')
  const cwd = t.cwd
  const signal = AbortSignal.timeout(12000)
  const env = { ...process.env, PATH: macPath(), GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' }
  const git = async (args: string[], noIndex = false): Promise<string> => {
    try {
      return (await run('git', [
        '--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false',
        ...args,
      ], { cwd, env, signal, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' })).stdout
    } catch (e: any) {
      if (noIndex && e.code === 1 && typeof e.stdout === 'string' && !e.stderr) return e.stdout
      throw Error(e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? '差异过大，请在工作目录查看。'
        : '无法读取差异，请检查工作分支并刷新。')
    }
  }
  const [head, branch] = (await git(['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD'])).split('\n')
  if (branch !== 'refs/heads/' + t.branch || !sha.test(head)) throw Error('工作区已切换分支，请先切回任务分支。')
  const { scope, path } = query
  if (path !== undefined && (typeof path !== 'string' || path.includes('\0') ||
      !path.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')))
    throw Error('文件路径无效。')
  const literal = path === undefined ? [] : [path]
  const log = path === undefined || sha.test(scope) ?
    await git(['log', '--first-parent', '--no-show-signature', '-50', '--format=%H %s', t.start + '..' + head, '--']) : ''
  const commits = log.split('\n').filter(Boolean).map(line => ({
    hash: line.split(' ')[0], title: line.slice(line.indexOf(' ') + 1, 230),
  }))
  let range: string[]
  if (scope === 'task') range = [t.start]
  else if (scope === 'source' && t.github?.baseSha) {
    const { baseSha, sha: revision } = t.github
    if (!sha.test(baseSha) || revision !== t.start) throw Error('来源提交不匹配。')
    range = [baseSha + '...' + revision]
  }
  else if (scope === 'target' && t.base && !t.github?.sha && !t.legacyImport?.sha) {
    const base = (await git(['merge-base', 'refs/heads/' + t.base, head])).trim()
    if (!sha.test(base)) throw Error('未找到与目标分支的共同提交。')
    range = [base]
  }
  else if (scope === 'working') range = [head]
  else if (scope === 'staged') range = ['--cached', head]
  else if (sha.test(scope) && commits.some(c => c.hash === scope)) range = [scope + '^1', scope]
  else throw Error('请选择任务范围内的提交。')

  const diff = ['diff', ...diffFlags, ...range, '--']
  const files = parseFiles(await git(['diff', ...diffFlags, '--raw', '--numstat', '-z', ...range, '--', ...literal]))
  if (scope === 'task' || scope === 'working' || scope === 'target') {
    for (const name of (await git(['ls-files', '--others', '--exclude-standard', '-z', '--', ...literal])).split('\0')) {
      if (name && !files.has(name)) files.set(name, { path: name, status: '?' })
    }
  }
  if (path === undefined) {
    return { head, commits, files: [...files.values()].slice(0, maxFiles), partial: files.size > maxFiles }
  }
  const file = files.get(path)
  if (!file) throw Error('文件列表已变化，请刷新。')
  let patch: string
  if (file.status === '?') {
    // Untracked paths are outside Git's normal pathspec handling. Reject links
    // and non-files before invoking --no-index, including ancestor symlinks.
    let name = cwd
    const parts = path.split('/')
    for (const [i, part] of parts.entries()) {
      name = join(name, part)
      const stat = await lstat(name)
      if (i === parts.length - 1 ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())
        throw Error('仅可查看普通未跟踪文件。')
      if (stat.isFile() && stat.size > 8 * 1024 * 1024) throw Error('未跟踪文件超过 8 MB，请在工作目录查看。')
    }
    patch = await git(['diff', '--no-index', ...diffFlags, '--', '/dev/null', './' + path], true)
  } else patch = await git([...diff, path])
  const current = (await git(['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD'])).split('\n')
  if (cwd !== t.cwd || t.archived || head !== current[0] || branch !== current[1])
    throw Error('工作区已变化，请刷新。')
  const lines = patch.slice(0, maxPatch).split('\n', 6000).join('\n')
  return { patch: lines, truncated: lines.length < patch.length }
}
