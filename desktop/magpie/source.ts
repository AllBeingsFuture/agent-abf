import { spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { devNull } from 'node:os'
import { dirname, join } from 'node:path'
import { groupFile, stopGroup } from '../children.js'
import { macPath } from '../discovery.js'
import { managedFile } from './installation.js'
import { macBundle, windowsOverlay } from './desktop.js'
import { publishBuild } from './versions.js'
import { verifyBuild } from './probe.js'
import { goToolchain } from './toolchain.js'
import type { MagpieStage } from './types.js'

export const repository = 'https://github.com/yetone/magpie'
const branch = 'refs/heads/main'
export const validRevision = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s)
export type ReportStage = (stage: MagpieStage, progress?: number) => void

// Don't run checkout hooks, inherit a Git URL rewrite or allow a developer's
// Go workspace to replace dependencies. Build directly, without running make,
// install scripts, go generate or tool commands supplied by the checkout.
function environment(dir: string) {
  const home = join(dir, 'cache', 'home')
  const env: NodeJS.ProcessEnv = {
    PATH: macPath(), HOME: home, USERPROFILE: home, LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull, GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'https', GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'http.followRedirects', GIT_CONFIG_VALUE_0: 'false',
    GIT_CONFIG_KEY_1: 'core.hooksPath', GIT_CONFIG_VALUE_1: devNull,
    GOTOOLCHAIN: 'local', GOENV: 'off', GOWORK: 'off', CGO_ENABLED: '0',
    GOCACHE: join(dir, 'cache', 'go-build'), GOMODCACHE: join(dir, 'cache', 'modules'),
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(?:SYSTEMROOT|WINDIR|PATHEXT|COMSPEC|TEMPDIR|TMPDIR|TEMP|TMP|HTTPS?_PROXY|NO_PROXY|ALL_PROXY|SSL_CERT_FILE)$/i.test(key))
      env[key] = value
  }
  return env
}

function run(file: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal, timeout: number) {
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted()
    const child = spawn(groupFile(file, env), args, {
      env, cwd, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = '', diagnostic = ''
    let stopping: ReturnType<typeof stopGroup>
    const cancel = () => { stopping ??= stopGroup(child) }
    const timer = setTimeout(cancel, timeout)
    signal.addEventListener('abort', cancel, { once: true })
    child.stdout.setEncoding('utf8').on('data', s => { output = (output + s).slice(-4096) })
    child.stderr.setEncoding('utf8').on('data', s => { diagnostic = (diagnostic + s).slice(-2048) })
    child.once('error', () => reject(Error(file === 'git' ? '无法启动 Git，请先安装 Git。' : '无法启动 Go 编译器。')))
    child.once('close', async code => {
      signal.removeEventListener('abort', cancel)
      clearTimeout(timer)
      await stopping
      if (signal.aborted) return reject(signal.reason)
      if (stopping) return reject(Error('Magpie ' + (file === 'git' ? '源码拉取' : '编译') + '超时。'))
      if (code === 0) return resolve(output.trim())
      if (/no space left|disk full/i.test(diagnostic)) return reject(Error('磁盘空间不足，无法更新 Magpie。'))
      reject(Error(file === 'git' ? '拉取 Magpie 源码失败，请检查 Git 和 GitHub 连接。'
        : /downloading|proxy\.golang\.org|sum\.golang\.org/.test(diagnostic)
          ? '无法下载或校验 Magpie 所需的 Go 依赖，请检查网络。' : 'Magpie 源码编译失败，当前版本未更改。'))
    })
  })
}

export async function upstreamHead(dir: string, signal: AbortSignal) {
  await mkdir(join(dir, 'cache', 'home'), { recursive: true, mode: 0o700 })
  const result = await run('git', ['ls-remote', '--exit-code', repository + '.git', branch], dir, environment(dir), signal, 45_000)
  const [sha, ref] = result.split(/\s+/)
  if (ref !== branch || !validRevision(sha)) throw Error('无法确认 Magpie main 分支的提交。')
  return sha
}

export function goRequirement(mod: string) {
  const version = /^go (\d+\.\d+(?:\.\d+)?)\s*$/m.exec(mod)?.[1]
  if (!version || !/^module github\.com\/yetone\/magpie\s*$/m.test(mod))
    throw Error('上游 Go 模块结构已改变，已暂停安装。')
  return version
}

async function compile(go: string, dir: string, tree: string, output: string, revision: string, signal: AbortSignal, requireDesktop: boolean) {
  const mac = process.platform === 'darwin', windows = process.platform === 'win32'
  const build = async (desktop: boolean) => {
    const file = managedFile(output, desktop)
    await mkdir(dirname(file), { recursive: true })
    const env = environment(dir)
    if (mac && desktop) {
      env.CGO_ENABLED = '1'
      env.CGO_CFLAGS = env.CGO_LDFLAGS = '-mmacosx-version-min=12.0'
    }
    const extra = windows && desktop ? [await windowsOverlay(tree, dirname(output))] : []
    await run(go, ['build', '-mod=readonly', '-buildvcs=false', '-trimpath', ...extra,
      '-tags=' + (desktop ? 'production' : 'nogui') + ',grpcnotrace',
      '-ldflags=-s -w ' + (desktop && windows ? '-H windowsgui ' : '') +
      '-X runtime.godebugDefault=profstackdepth=20 -X main.version=abf-' + revision,
      '-o', file, '.'], tree, env, signal, 1_200_000)
    if (mac && desktop) await macBundle(tree, file, (tool, args) => run(tool, args, tree, env, signal, 60_000))
    return file
  }
  if (mac || windows) {
    try { return await build(true) } catch (e) {
      signal.throwIfAborted()
      if (e instanceof Error && /超时|磁盘空间|Go 依赖/.test(e.message)) throw e
      if (requireDesktop) throw Error('Magpie 原生组件构建失败，已保留当前版本。')
      // A Mac without a C compiler/SDK can still use the full web console.
      // Never publish a half-built native app beside that fallback.
      await rm(output, { force: true, recursive: true })
    }
  }
  return build(false)
}

// Fetch only the observed revision, never a movable ref after the check. A
// fresh index and worktree keep failed builds and stale files out of the next
// build. Git objects, Go modules and compilation results are reused.
export async function buildSource(dir: string, revision: string, signal: AbortSignal, report: ReportStage, requireDesktop = false) {
  if (!validRevision(revision)) throw Error('Magpie 提交无效。')
  const stage = await mkdtemp(join(dir, 'build-'))
  const gitDir = join(dir, 'cache', 'source.git')
  const tree = join(stage, 'source')
  const output = join(stage, 'app')
  try {
    report('pull')
    await mkdir(tree)
    await mkdir(output)
    const git = (...args: string[]) => run('git', args, tree, {
      ...environment(dir), GIT_DIR: gitDir, GIT_WORK_TREE: tree, GIT_INDEX_FILE: join(stage, 'index'),
    }, signal, 600_000)
    await run('git', ['init', '--quiet', '--bare', '--template=', gitDir], dir, environment(dir), signal, 15_000)
    await git('-c', 'fetch.fsckObjects=true', 'fetch', '--quiet', '--no-tags', '--no-recurse-submodules',
      '--depth=1', repository + '.git', '+' + revision + ':refs/heads/upstream')
    await git('read-tree', revision)
    await git('checkout-index', '--all')
    const required = goRequirement(await readFile(join(tree, 'go.mod'), 'utf8'))
    report('toolchain')
    const go = await goToolchain(dir, required, signal, (received, total) =>
      report('toolchain', Math.round(received * 100 / total)))
    report('build')
    const file = await compile(go, dir, tree, output, revision, signal, requireDesktop)
    report('verify')
    await verifyBuild(file, revision, signal)
    signal.throwIfAborted()
    await copyFile(join(tree, 'LICENSE'), join(output, 'LICENSE'))
    await copyFile(join(tree, 'THIRD_PARTY_NOTICES'), join(output, 'THIRD_PARTY_NOTICES'))
    await mkdir(join(dir, 'versions'), { recursive: true })
    await publishBuild(output, join(dir, 'versions', revision))
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}
