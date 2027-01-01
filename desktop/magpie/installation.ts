import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative } from 'node:path'
import { promisify } from 'node:util'
import { macPath } from '../discovery.js'
import { workspaceEnv } from '../workspaceEnv.js'

const execute = promisify(execFile)
const binary = process.platform === 'win32' ? 'magpie.exe' : 'magpie'
export function managedFile(dir: string, desktop = false) {
  if (desktop && process.platform === 'darwin') return join(dir, 'magpie.app', 'Contents', 'MacOS', binary)
  if (desktop && process.platform === 'win32') return join(dir, 'desktop', binary)
  return join(dir, binary)
}

// A source build is private to abf. Reuse the standard profile so a user can
// switch from the standalone installation without copying accounts or keys.
export function findMagpie(dir: string, revision?: string) {
  const home = homedir()
  const root = revision && join(dir, 'versions', revision)
  const desktop = root && managedFile(root, true)
  const files: string[] = []
  if (process.platform === 'darwin') {
    for (const root of ['/Applications', join(home, 'Applications')])
      files.push(join(root, 'magpie.app', 'Contents', 'MacOS', binary))
  }
  if (process.platform === 'win32' && process.env.LOCALAPPDATA)
    files.push(join(process.env.LOCALAPPDATA, 'Programs', 'Magpie', binary))
  files.push(...macPath().split(delimiter).filter(isAbsolute).map(p => join(p, binary)))
  const nativeApp = process.platform === 'darwin'
    ? files.slice(0, 2).find(path => existsSync(path)) : undefined
  for (const path of root && desktop ? [desktop, managedFile(root)] : files) {
    try {
      accessSync(path, constants.X_OK)
      if (!statSync(path).isFile()) continue
      const file = realpathSync(path)
      if (root && relative(managedFile(realpathSync(root), path === desktop), file)) continue
      const native = process.platform === 'darwin' && /\/magpie\.app\/Contents\/MacOS\/magpie$/i.test(file)
        ? dirname(dirname(dirname(file))) : undefined
      const windows = process.platform === 'win32' && (root ? path === desktop : path === files[0] && !!process.env.LOCALAPPDATA)
      const parent = dirname(native ?? file)
      const portable = join(parent, 'data')
      const xdg = process.env.XDG_CONFIG_HOME
      const config = existsSync(join(parent, '.portable')) || existsSync(join(portable, 'settings.json')) ||
        (root && existsSync(portable)) ? portable :
        join(xdg && isAbsolute(xdg) ? xdg : join(home, '.config'), 'magpie')
      return { file, native: windows ? file : native ?? (nativeApp && dirname(dirname(dirname(nativeApp)))),
        config, source: root ? 'managed' as const : 'system' as const }
    } catch { /* Not installed here. */ }
  }
}

export type Installation = NonNullable<ReturnType<typeof findMagpie>>

export function magpieEnv() {
  const env: NodeJS.ProcessEnv = { ...workspaceEnv(), PATH: macPath(), NO_COLOR: '1' }
  // No inherited public bindings, web keys, update mirrors/feeds or Electron flags.
  for (const k of Object.keys(env)) {
    if (/^(?:MAGPIE_(?!NO_[A-Z0-9_]+$|TEST_SANDBOX$)|RELAY_|ELECTRON_|ABF_|NODE_OPTIONS$|CODEX_CONFIG$|GITHUB_TOKEN$|GH_TOKEN$|OPENAI_API_KEY$|ANTHROPIC_(AUTH_TOKEN|API_KEY)$)/i.test(k)) delete env[k]
  }
  env.MAGPIE_NO_INSTALL = env.MAGPIE_NO_SHORTCUT = env.MAGPIE_NO_HANDOVER = '1'
  return env
}

export function managedDesktop(app?: Installation) {
  return !!(app?.native && app.source === 'managed' &&
    (app.native === app.file || join(app.native, 'Contents', 'MacOS', binary) === app.file))
}

// A user-opened desktop window is independent of our web subprocess. Only
// launch the executable selected by the main process. Magpie may forward
// this request to the desktop instance already running on this profile.
export function openDesktop(app: Installation, launcher?: string) {
  return new Promise<ChildProcess>((resolve, reject) => {
    const env = magpieEnv()
    if (launcher) env.MAGPIE_EXECUTABLE = launcher
    const child = spawn(app.file, ['gui', 'settings'], {
      env, cwd: dirname(app.file), stdio: 'ignore', detached: true, windowsHide: true,
    })
    child.once('error', () => reject(Error('无法打开 Magpie 桌面应用。')))
    child.once('spawn', () => { child.unref(); resolve(child) })
  })
}

export async function installedVersion(app: Installation, signal?: AbortSignal) {
  let output: string
  try {
    const { stdout } = await execute(app.file, ['--version'], {
      cwd: dirname(app.file), env: magpieEnv(), windowsHide: true, signal, timeout: 15_000,
    })
    output = stdout.trim()
  } catch {
    // execFile errors contain the command's output, possibly including sign-in links.
    throw Error('无法执行 Magpie 命令，请检查安装和版本。')
  }
  const version = /^magpie v?([a-z0-9.+_-]{1,80})$/im.exec(output)?.[1]
  if (!version) throw Error('未识别到受支持的 Magpie 版本。')
  return version
}

// Magpie owns this file. Never rewrite it or copy its contents into abf state.
export function preferences(app: Installation) {
  let settings: Record<string, unknown> = {}
  try { settings = JSON.parse(readFileSync(join(app.config, 'settings.json'), 'utf8')) ?? {} }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw Error('无法读取 Magpie 设置，请检查设置文件。')
  }
  const port = settings.port === undefined || settings.port === 0 ? 3425 : settings.port
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error('Magpie 网关端口无效。')
  return { origin: 'http://127.0.0.1:' + port, localKey: settings.localKey === true }
}

export async function localToken(app: Installation, required: boolean, starting?: AbortSignal) {
  if (!required) return 'magpie-abf'
  // On a fresh profile the authenticated listener may be available a little
  // before Magpie has created its key. Never substitute the public token.
  for (let attempt = 0; ; attempt++) {
    starting?.throwIfAborted()
    try {
      const key = (await readFile(join(app.config, 'local-key'), 'utf8')).trim()
      if (/^local-[\w.~-]{17,256}$/.test(key)) return key
      break
    } catch (e) {
      if (!starting || attempt >= 15 || (e as NodeJS.ErrnoException).code !== 'ENOENT') break
      await delay(100, undefined, { signal: starting })
    }
  }
  throw Error('Magpie 已要求本机密钥，无法读取有效的本机密钥。')
}
