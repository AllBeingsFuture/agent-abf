import { parse } from 'smol-toml'
import { execFile } from 'node:child_process'
import { accessSync, constants, readdirSync, readFileSync, statSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, normalize, sep } from 'node:path'
import type { LocalCli } from './shared.js'

type Spec = { id: string; name: string; override?: string; alias?: string; pathOnly?: boolean }
const catalog: Spec[] = [
  { id: 'codex', name: 'Codex', override: 'CODEX_PATH' },
  { id: 'claude', name: 'Claude Code', override: 'CLAUDE_CODE_EXECUTABLE' },
  { id: 'opencode', name: 'OpenCode' },
  { id: 'gemini', name: 'Gemini CLI', override: 'GEMINI_CLI_EXECUTABLE' },
  { id: 'copilot', name: 'GitHub Copilot' },
  { id: 'cursor-agent', name: 'Cursor Agent' },
  { id: 'goose', name: 'Goose' },
  { id: 'qwen', name: 'Qwen Code' },
  { id: 'kimi', name: 'Kimi CLI' },
  { id: 'auggie', name: 'Auggie' },
  { id: 'kiro-cli', name: 'Kiro CLI' },
  { id: 'kilocode', name: 'Kilo Code', alias: 'kilo' },
  { id: 'vibe-acp', name: 'Mistral Vibe' },
  { id: 'droid', name: 'Factory Droid' },
  { id: 'grok', name: 'Grok Build' },
  { id: 'kimchi', name: 'Kimchi' },
  { id: 'omp', name: 'OMP' },
  { id: 'mcode', name: 'MiniMax Code' },
  { id: 'mimo', name: 'MiMo Code' },
  { id: 'devin', name: 'Devin' },
  { id: 'interpreter', name: 'Open Interpreter' },
  { id: 'stakpak', name: 'Stakpak' },
  { id: 'prime-agent', name: 'Prime Agent' },
  { id: 'openhands', name: 'OpenHands' },
  // These short names are also used by unrelated tools. Finding a path must
  // not execute a distributed shell, a JSON viewer or an editor at startup.
  { id: 'dsh', name: 'DeepSeek Harness', pathOnly: true },
  { id: 'fx', name: 'Vercel fx', pathOnly: true },
]

function versions(root: string, preferred = '') {
  try {
    const match = (v: string) => preferred && (v === preferred || v.startsWith(preferred + '.')) ? 1 : 0
    return readdirSync(root)
      .filter((v) => /^v?\d+(\.\d+)*$/.test(v))
      .sort((a, b) => match(b) - match(a) || b.localeCompare(a, 'en', { numeric: true }))
      .map((v) => join(root, v))
  } catch {
    return []
  }
}

export function macPath(home = homedir(), env = process.env) {
  if (process.platform === 'win32') {
    const dirs = [...(env.PATH || '').split(delimiter), join(home, '.local', 'bin')]
    return [...new Set(dirs.filter(isAbsolute).map(normalize).filter(dir =>
      !dir.toLowerCase().includes(sep + 'node_modules' + sep + '.bin') && dir.toLowerCase() !== process.cwd().toLowerCase()
    ))].join(delimiter)
  }
  return unixSearchPath(home, env)
}

// Keep version-manager ordering independently testable on Windows too.
export function unixSearchPath(home: string, env: NodeJS.ProcessEnv) {
  const nvm = env.NVM_DIR || join(home, '.nvm')
  let preferred = ''
  try {
    preferred = readFileSync(join(nvm, 'alias/default'), 'utf8').trim().replace(/^v?/, 'v')
  } catch {}
  const fnm = env.FNM_DIR || join(home, 'Library/Application Support/fnm')
  const dirs = [
    ...(env.PATH || '').split(delimiter),
    '/opt/homebrew/bin', '/usr/local/bin',
    ...['.local/bin', '.npm-global/bin', '.npm/bin', '.bun/bin', '.cargo/bin', 'Library/pnpm']
      .map((part) => join(home, part)),
    join(env.VOLTA_HOME || join(home, '.volta'), 'bin'),
    ...versions(join(nvm, 'versions/node'), preferred).map((v) => join(v, 'bin')),
    ...versions(join(fnm, 'node-versions')).map((v) => join(v, 'installation/bin')),
    '/usr/bin', '/bin',
  ]
  return [...new Set(dirs.filter(isAbsolute).map(normalize).filter((dir) =>
    !dir.includes(sep + 'node_modules' + sep + '.bin') && dir !== process.cwd()
  ))].join(delimiter)
}

function executable(path: string) {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

export function cliPath(id: string, path = macPath(), home = homedir(), env = process.env) {
  const spec = catalog.find((item) => item.id === id)
  if (!spec) return
  const override = spec.override && env[spec.override]
  // npm installs both shell shims beside node_modules. Resolve their actual
  // entry point: discovery must not execFile a batch or PowerShell script.
  const resolveCli = (file: string) => {
    if (!executable(file)) return
    if (process.platform === 'win32' && (id === 'codex' || id === 'gemini') && /\.(cmd|ps1)$/i.test(file)) {
      const entry = id === 'gemini'
        ? join(dirname(file), 'node_modules', '@google', 'gemini-cli', 'bundle', 'gemini.js')
        : join(dirname(file), 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
      return executable(entry) ? entry : undefined
    }
    return file
  }
  if (override && isAbsolute(override)) return resolveCli(override)
  const dirs = path.split(delimiter).filter(isAbsolute)
  if (id === 'claude') dirs.push(join(home, '.claude/local'))
  if (id === 'opencode') dirs.push(join(home, '.opencode/bin'))
  const extensions = process.platform !== 'win32' ? [''] : id === 'codex' || id === 'gemini' ? ['.exe', '.cmd', '.ps1'] : ['.exe']
  const find = (name: string) => {
    for (const dir of dirs) for (const ext of extensions) {
      const file = resolveCli(join(dir, name + ext))
      if (file) return file
    }
  }
  return find(id) ?? (spec.alias ? find(spec.alias) : undefined)
}

function unverified(spec: Spec, file: string) {
  return !!spec.pathOnly || !!spec.alias && basename(file, process.platform === 'win32' ? '.exe' : '') === spec.alias
}

export function windowsCodexScript(file: string) {
  return process.platform === 'win32' && basename(file).toLowerCase() === 'codex.js'
}

function query(file: string, args: string[], path: string, cwd: string) {
  return new Promise<string>((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: dirname(file) + delimiter + path }
    delete env.NODE_OPTIONS
    if (windowsCodexScript(file) || (process.platform === 'win32' && basename(file).toLowerCase() === 'gemini.js')) {
      env.ELECTRON_RUN_AS_NODE = '1'
      args = [file, ...args]
      file = process.execPath
    }
    execFile(file, args, { cwd, env, windowsHide: true, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 32768 },
      (err, stdout, stderr) => {
        if (err && err.code !== 1) return resolve('')
        resolve(stdout.trim() || stderr.trim())
      }).stdin?.end()
  })
}

type CodexProfile = { model?: string; model_provider?: string }
type AgentLimits = {
  maxWorkers?: number
  waitTimeout?: { min: number; max: number; default: number }
}
type AgentConfig = {
  agents?: { max_concurrent_threads_per_session?: number }
  features?: { multi_agent_v2?: {
    max_concurrent_threads_per_session?: number
    min_wait_timeout_ms?: number
    default_wait_timeout_ms?: number
    max_wait_timeout_ms?: number
  } }
}

function configFile(home = homedir(), env = process.env) {
  return join(env.CODEX_HOME || join(home, '.codex'), 'config.toml')
}

function agentLimits(config: AgentConfig) {
  const v2 = config.features?.multi_agent_v2
  const threads = v2?.max_concurrent_threads_per_session
  const workers = config.agents?.max_concurrent_threads_per_session
  for (const n of [threads, workers]) {
    if (n !== undefined && (!Number.isSafeInteger(n) || n < 1)) return
  }
  const min = v2?.min_wait_timeout_ms ?? 10_000
  const max = v2?.max_wait_timeout_ms ?? 3_600_000
  const timeout = v2?.default_wait_timeout_ms ?? 30_000
  if (![min, timeout, max].every(Number.isSafeInteger) || min < 0 || min > timeout ||
      timeout > max || max > 3_600_000) return
  // V2 counts the root in the feature override, but not in [agents].
  return {
    maxWorkers: threads === undefined ? workers : threads - 1,
    waitTimeout: { min, max, default: timeout },
  }
}

export function codexPreferences(home = homedir(), env = process.env):
    AgentLimits & { model?: string; skipsOpenAILogin?: boolean } {
  try {
    const config = parse(readFileSync(configFile(home, env), 'utf8')) as CodexProfile & AgentConfig & {
      profile?: string
      profiles?: Record<string, CodexProfile>
      model_providers?: Record<string, { requires_openai_auth?: boolean }>
    }
    const profile = config.profile ? config.profiles?.[config.profile] : undefined
    const model = profile?.model ?? config.model
    const id = profile?.model_provider ?? config.model_provider
    return {
      ...agentLimits(config),
      model: typeof model === 'string' ? model.trim() : undefined,
      skipsOpenAILogin: typeof id === 'string' && id !== 'openai' &&
        config.model_providers?.[id]?.requires_openai_auth === false,
    }
  } catch {
    return {}
  }
}

// Coalesce simultaneous tool calls. Only read and parse TOML after a change,
// keeping the last valid limits while an editor is writing an invalid file.
export class CodexAgentLimits {
  current: AgentLimits = codexPreferences()
  private revision?: string
  private pending?: Promise<void>

  refresh() {
    return this.pending ??= this.reload().finally(() => { this.pending = undefined })
  }

  private async reload() {
    const file = configFile()
    try {
      const info = await stat(file, { bigint: true })
      const revision = [file, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
      if (revision === this.revision) return
      const source = await readFile(file, 'utf8')
      this.revision = revision
      const limits = agentLimits(parse(source) as AgentConfig)
      if (limits) this.current = limits
    } catch (error: any) {
      if (error.code === 'ENOENT') {
        this.current = {}
        this.revision = undefined
      }
    }
  }
}

async function inspect(spec: Spec, file: string, path: string, cwd: string, env: NodeJS.ProcessEnv): Promise<LocalCli> {
  const { id, name } = spec
  if (unverified(spec, file)) return { id, name, path: file, auth: 'unknown', unverified: true }
  const run = (...args: string[]) => query(file, args, path, cwd)
  const raw = await run('--version')
  const version = raw.match(/\b(?:v)?(\d+\.\d+\.\d+(?:-[\w.-]+)?)/)?.[1]
  let auth: LocalCli['auth'] = 'unknown'
  if (id === 'codex' && codexPreferences(cwd, env).skipsOpenAILogin) auth = 'external'
  else if (version && id === 'codex') {
    const status = await run('login', 'status')
    if (/\bnot logged in\b/i.test(status)) auth = 'out'
    else if (/^logged in\b/im.test(status)) auth = 'in'
  }
  if (version && id === 'claude') {
    try {
      const { loggedIn } = JSON.parse(await run('auth', 'status', '--json'))
      if (typeof loggedIn === 'boolean') auth = loggedIn ? 'in' : 'out'
    } catch {}
  }
  return { id, name, path: file, version, auth }
}

export async function discover(path = macPath(), home = homedir(), env = process.env) {
  return Promise.all(catalog.flatMap((spec) => {
    const file = cliPath(spec.id, path, home, env)
    return file ? [inspect(spec, file, path, home, env)] : []
  }))
}
