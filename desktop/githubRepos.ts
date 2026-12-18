import { execFile } from 'node:child_process'
import { lstat, mkdir, realpath, rmdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { macPath } from './discovery.js'
import type { Engine } from './engine.js'

export type RepoCard = { repo: string; description: string; private: boolean; stars: number }
export type RepoPage = { items: RepoCard[]; hasMore: boolean }

const run = promisify(execFile)
const slug = /^([a-z0-9][a-z0-9_-]{0,99})\/([a-z0-9._-]{1,100})$/i

function valid(value: unknown): value is string {
  return typeof value === 'string' && slug.test(value) && !/\/(?:\.+|\.git)$/i.test(value)
}

function normalize(value: unknown) {
  if (typeof value === 'string') {
    const repo = value.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '').replace(/\.git$/i, '')
    if (valid(repo) && !/\.git$/i.test(repo)) return repo
  }
  throw Error('请输入 owner/name 或 https://github.com/owner/name。')
}

// Do not inherit Git URL rewrites, recursive checkout settings, hooks or a
// repository selector from the process which launched the desktop app.
function environment() {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key in env) if (key.startsWith('GIT_') || key === 'GH_REPO' || key === 'GH_DEBUG') delete env[key]
  return {
    ...env, PATH: macPath(), GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1',
    GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ALLOW_PROTOCOL: 'https', GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'credential.https://github.com.helper', GIT_CONFIG_VALUE_0: '!gh auth git-credential',
    GIT_CONFIG_KEY_1: 'http.followRedirects', GIT_CONFIG_VALUE_1: 'false',
  }
}

async function api(endpoint: string, ...args: string[]) {
  try {
    const result = await run('gh', ['api', '--hostname', 'github.com', '--method', 'GET', endpoint, ...args], {
      cwd: homedir(), env: environment(), timeout: 25000, maxBuffer: 2 * 1024 * 1024,
    })
    return JSON.parse(result.stdout)
  } catch (error: any) {
    if (error.code === 'ENOENT') throw Error('请先安装 GitHub CLI，再运行 gh auth login。')
    if (error.code === 4 || /HTTP 401|auth login/i.test(error.stderr))
      throw Error('请在终端运行 gh auth login 登录 github.com，再点刷新。')
    throw Error('GitHub 暂时无法访问，请检查网络、登录状态和请求额度。')
  }
}

async function account() {
  const { login } = await api('/user', '--jq', '{login: .login}')
  if (typeof login !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(login))
    throw Error('无法识别 GitHub 账号。')
  return { login }
}

async function list(action: 'mine' | 'search', page = 1, query?: unknown): Promise<RepoPage> {
  const search = action === 'search'
  const size = 20
  if (!Number.isInteger(page) || page < 1 || page > (search ? 50 : 1000)) throw Error('仓库页码无效。')
  const q = typeof query === 'string' ? query.trim() : ''
  if (search && (!q || q.length > 256 || /[\x00-\x1f]/.test(q))) throw Error('请输入 1 至 256 个字符的搜索词。')
  const result = await api(search ? '/search/repositories' : '/user/repos',
    '-f', 'page=' + page, '-f', 'per_page=' + size, '-f', search ? 'q=' + q : 'sort=updated')
  const rows = search ? result?.items : result
  if (!Array.isArray(rows) || rows.length > size) throw Error('无法识别 GitHub 仓库列表。')
  const items = rows.map(row => {
    const repo = row?.full_name
    if (!valid(repo) || row.html_url !== 'https://github.com/' + repo)
      throw Error('仓库来源异常，请刷新。')
    return {
      repo, private: row.private === true,
      description: typeof row.description === 'string'
        ? row.description.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 200) : '',
      stars: Number.isSafeInteger(row.stargazers_count) ? row.stargazers_count : 0,
    }
  })
  const hasMore = search ? page * size < Math.min(1000, result.total_count) : items.length === size && page < 1000
  return { items, hasMore }
}

async function clone(engine: Engine, input: unknown, parent: unknown) {
  const repo = normalize(input)
  if (typeof parent !== 'string' || !isAbsolute(parent)) throw Error('请选择克隆到的父目录。')
  const folder = await realpath(parent).catch(() => '')
  if (!folder || !(await lstat(folder)).isDirectory()) throw Error('父目录不可用。')
  const path = join(folder, repo.split('/')[1])
  await account()
  // Reserve the name atomically. Even pre-existing empty directories and
  // dangling symlinks are off-limits. Failed clones only remove an empty folder.
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error: any) {
    if (error.code === 'EEXIST') throw Error('已存在同名文件或目录，请选择其他父目录。')
    throw Error('无法创建仓库目录，请检查文件夹权限。')
  }
  const url = 'https://github.com/' + repo
  const env = environment()
  try {
    await run('gh', ['repo', 'clone', url, path, '--no-upstream', '--', '--no-recurse-submodules'], {
      cwd: homedir(), env, timeout: 600000, maxBuffer: 4 * 1024 * 1024,
    })
    if (await realpath(path) !== path || !(await lstat(join(path, '.git'))).isDirectory())
      throw Error('invalid checkout')
    const origin = await run('git', ['config', '--local', '--get', 'remote.origin.url'],
      { cwd: path, env, timeout: 10000 })
    if (origin.stdout.trim().replace(/\.git$/i, '').toLowerCase() !== url.toLowerCase())
      throw Error('invalid origin')
  } catch {
    await rmdir(path).catch(() => {})
    throw Error('克隆失败，请检查仓库名称、权限与网络。已下载的非空目录会保留。')
  }
  try {
    return await engine.command('add', { path })
  } catch {
    throw Error('已克隆到 ' + path + '，但未能打开项目。请检查默认分支和首次提交。')
  }
}

export async function githubRepos(engine: Engine, d: any) {
  switch (d?.action) {
    case 'status': return account()
    case 'mine':
    case 'search': return list(d.action, d.page, d.query)
    case 'resolve': return normalize(d.repo)
    case 'clone': return clone(engine, d.repo, d.parent)
    default: throw Error('不支持的 GitHub 仓库操作。')
  }
}
