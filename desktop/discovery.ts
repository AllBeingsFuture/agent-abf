import { parse } from 'smol-toml'
import { execFile } from 'node:child_process'
import { accessSync, constants, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, normalize } from 'node:path'
import type { LocalCli } from './shared.js'

type Spec = { id: string; name: string; override?: string; args?: string[]; alias?: string; pathOnly?: boolean }
const catalog: Spec[] = [
  { id: 'codex', name: 'Codex', override: 'CODEX_PATH' },
  { id: 'claude', name: 'Claude Code', override: 'CLAUDE_CODE_EXECUTABLE' },
  { id: 'opencode', name: 'OpenCode', args: ['acp'] },
  { id: 'gemini', name: 'Gemini CLI', args: ['--acp'] },
  { id: 'copilot', name: 'GitHub Copilot', args: ['--acp'] },
  { id: 'cursor-agent', name: 'Cursor Agent', args: ['acp'] },
  { id: 'goose', name: 'Goose', args: ['acp'] },
  { id: 'qwen', name: 'Qwen Code', args: ['--acp'] },
  { id: 'kimi', name: 'Kimi CLI', args: ['acp'] },
  { id: 'auggie', name: 'Auggie', args: ['--acp'] },
  { id: 'kiro-cli', name: 'Kiro CLI', args: ['acp'] },
  { id: 'kilocode', name: 'Kilo Code', alias: 'kilo', args: ['acp'] },
  { id: 'vibe-acp', name: 'Mistral Vibe', args: [] },
  { id: 'droid', name: 'Factory Droid', args: ['exec', '--output-format', 'acp-daemon'] },
  { id: 'grok', name: 'Grok Build', args: ['agent', 'stdio'] },
  { id: 'kimchi', name: 'Kimchi', args: ['--mode', 'acp'] },
  { id: 'omp', name: 'OMP', args: ['acp'] },
  { id: 'mcode', name: 'MiniMax Code', args: ['acp'] },
  { id: 'mimo', name: 'MiMo Code', args: ['acp'] },
  { id: 'devin', name: 'Devin', args: ['acp'] },
  { id: 'interpreter', name: 'Open Interpreter', args: ['acp', '-c', 'check_for_update_on_startup=false'] },
  { id: 'stakpak', name: 'Stakpak', args: ['acp'] },
  { id: 'prime-agent', name: 'Prime Agent', args: ['--mode', 'acp'] },
  { id: 'openhands', name: 'OpenHands', args: ['acp'] },
  // These short names are also used by unrelated tools. Finding a path must
  // not execute a distributed shell, a JSON viewer or an editor at startup.
  { id: 'dsh', name: 'DeepSeek Harness', args: ['--profile', 'acp'], pathOnly: true },
  { id: 'fx', name: 'Vercel fx', args: ['acp', '--permission-mode', 'ask'], pathOnly: true },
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
    const dirs = [...(env.PATH || '').split(delimiter), join(home, '.local', 'bin'), join(home, '.cargo', 'bin')]
    return [...new Set(dirs.filter(isAbsolute).map(normalize).filter(dir => dir !== process.cwd()))].join(delimiter)
  }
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
    !dir.includes('/node_modules/.bin') && dir !== process.cwd()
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
  if (override && isAbsolute(override)) return executable(override) ? override : undefined
  const dirs = path.split(delimiter).filter(isAbsolute)
  if (id === 'claude') dirs.push(join(home, '.claude/local'))
  if (id === 'opencode') dirs.push(join(home, '.opencode/bin'))
  if (process.platform === 'win32')
    return dirs.map(dir => join(dir, id + '.exe')).find(executable) ??
      (spec.alias ? dirs.map(dir => join(dir, spec.alias + '.exe')).find(executable) : undefined)
  return dirs.map((dir) => join(dir, id)).find(executable) ??
    (spec.alias ? dirs.map(dir => join(dir, spec.alias!)).find(executable) : undefined)
}

function unverified(spec: Spec, file: string) {
  return !!spec.pathOnly || !!spec.alias && file.endsWith('/' + spec.alias)
}

function query(file: string, args: string[], path: string, cwd: string) {
  return new Promise<string>((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: dirname(file) + delimiter + path }
    delete env.NODE_OPTIONS
    execFile(file, args, { cwd, env, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 32768 },
      (err, stdout, stderr) => {
        if (err && err.code !== 1) return resolve('')
        resolve(stdout.trim() || stderr.trim())
      }).stdin?.end()
  })
}

function skipsOpenAILogin(home: string, env: NodeJS.ProcessEnv) {
  try {
    const file = join(env.CODEX_HOME || join(home, '.codex'), 'config.toml')
    const config = parse(readFileSync(file, 'utf8')) as {
      profile?: string
      profiles?: Record<string, { model_provider?: string }>
      model_provider?: string
      model_providers?: Record<string, { requires_openai_auth?: boolean }>
    }
    const profile = config.profile ? config.profiles?.[config.profile] : undefined
    const id = profile?.model_provider ?? config.model_provider
    return typeof id === 'string' && id !== 'openai' &&
      config.model_providers?.[id]?.requires_openai_auth === false
  } catch {
    return false
  }
}

async function inspect(spec: Spec, file: string, path: string, cwd: string, env: NodeJS.ProcessEnv): Promise<LocalCli> {
  const { id, name, args } = spec
  if (unverified(spec, file)) return { id, name, args, path: file, auth: 'unknown', unverified: true }
  const run = (...args: string[]) => query(file, args, path, cwd)
  const raw = await run('--version')
  const version = raw.match(/\b(?:v)?(\d+\.\d+\.\d+(?:-[\w.-]+)?)/)?.[1]
  let auth: LocalCli['auth'] = 'unknown'
  if (id === 'codex' && skipsOpenAILogin(cwd, env)) auth = 'external'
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
  return { id, name, path: file, version, auth, args }
}

export async function discover(path = macPath(), home = homedir(), env = process.env) {
  return Promise.all(catalog.flatMap((spec) => {
    const file = cliPath(spec.id, path, home, env)
    return file ? [inspect(spec, file, path, home, env)] : []
  }))
}
