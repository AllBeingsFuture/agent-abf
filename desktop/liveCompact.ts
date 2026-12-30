import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { parse } from 'smol-toml'
import { readFile, session } from 'codex-live-compact/src/shadow.js'
import type { LiveCompactSettings, LiveCompactStatus } from './shared.js'

const hookFile = fileURLToPath(new URL('./liveCompactHook.js', import.meta.url))
const events = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostModelRequest', 'PreCompact', 'PostCompact']
const windows = process.platform === 'win32'

export function compactCommand(host: string, file: string, home: string, operation: 'hook' | 'run' | 'claude', id: string, command?: string) {
  const args = [host, file, home, operation, id]
  if (command !== undefined) args.push(windows && operation === 'run' ? Buffer.from(command).toString('base64') : command)
  if (!windows) return ['/usr/bin/env', 'ELECTRON_RUN_AS_NODE=1', ...args]
    .map(value => "'" + value.replaceAll("'", "'\\''") + "'").join(' ')
  // Use PowerShell literals only for fixed arguments. Pass arbitrary command
  // text as one UTF-8 argument, without expanding its quotes or variables.
  const literals = args.map(value => "'" + value.replace(/['‘’‚‛]/g, '$&$&') + "'").join(' ')
  const invoke = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $env:ELECTRON_RUN_AS_NODE='1'; & " + literals
  if (operation === 'run') return invoke
  // Hook entry points also run from cmd.exe, including paths with spaces.
  return 'powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ' +
    Buffer.from(invoke + '; exit $LASTEXITCODE', 'utf16le').toString('base64')
}

// ACP reports the rewritten shell command. Hide only our exact wrapper, so
// additional shell operators and unrelated commands remain visible.
export function compactTitle(host: string, home: string, id: string, title: string) {
  const args = [host, hookFile, home, 'run', id] as const
  const prefix = compactCommand(...args) + " '"
  if (!title.startsWith(prefix) || !title.endsWith("'")) return title
  const value = title.slice(prefix.length, -1)
  const command = windows ? Buffer.from(value, 'base64').toString() : value.replaceAll("'\\''", "'")
  return compactCommand(...args, command) === title ? command : title
}

export function compactSettings({ enabled, preset }: LiveCompactSettings): LiveCompactSettings {
  if (typeof enabled !== 'boolean' || !['latest', 'paper-v1', 'experimental'].includes(preset))
    throw Error('无效的 Live Compact 设置。')
  return { enabled, preset }
}

// Codex ACP forwards this inline table to the current app-server only. The user
// opts into these exact bundled commands, never hooks supplied by a workspace.
function compactHooks(command: string) {
  const handler = { async: false, command, timeout: 30, type: 'command' }
  const state: Record<string, { trusted_hash: string }> = {}
  const hooks = Object.fromEntries(events.map(event => {
    const name = event.replace(/[A-Z]/g, c => '_' + c.toLowerCase()).slice(1)
    const spec = JSON.stringify({ event_name: name, hooks: [handler] })
    state['/<session-flags>/config.toml:' + name + ':0:0'] = {
      trusted_hash: 'sha256:' + createHash('sha256').update(spec).digest('hex'),
    }
    return [event, [{ hooks: [handler] }]]
  }))
  return { ...hooks, state }
}

type Config = {
  hooks?: Record<string, unknown>
  plugins?: Record<string, { enabled?: boolean }>
  mcp_servers?: Record<string, unknown>
}

function configFile(home: string): Config {
  try { return parse(readFile(join(home, 'config.toml'), 1024 ** 2).toString()) as Config }
  catch (error: any) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
}

export function compactHome(env: NodeJS.ProcessEnv = process.env) {
  return env.CODEX_HOME || join(homedir(), '.codex')
}

export async function cleanupCompact(host: string, home: string, ids: string[]): Promise<string[]> {
  if (!isAbsolute(home)) throw Error('Live Compact 需要绝对路径的 CODEX_HOME。')
  const worker = promisify(execFile)(host, [hookFile, home, 'cleanup'], {
    env: { ELECTRON_RUN_AS_NODE: '1' }, timeout: 30000,
  })
  worker.child.stdin?.on('error', () => {}).end(JSON.stringify(ids))
  return JSON.parse((await worker).stdout)
}

export function prepareCompact(host: string, env: NodeJS.ProcessEnv, settings: LiveCompactSettings, cwd?: string, claudeTaskId?: string) {
  const home = compactHome(env)
  if (!isAbsolute(home)) return { unavailable: 'Live Compact 需要绝对路径的 CODEX_HOME。' } as const
  const { preset } = compactSettings(settings)
  const server = {
    name: 'live_compact', command: host, args: [hookFile, home, 'mcp'],
    env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }, { name: 'PENRO_PRESET', value: preset }],
  }
  if (claudeTaskId) {
    // Claude's MCP calls have no Codex threadId. Bind both processes to this
    // conversation before session/new, and use the same key on session/load.
    const id = session('claude-' + claudeTaskId)
    server.args.push(id)
    const command = compactCommand(host, hookFile, home, 'claude', preset, id)
    const hooks = [{ type: 'command', command, timeout: 30 }]
    return { home, server, claude: { id, settings: { hooks: {
      UserPromptSubmit: [{ hooks }], PostToolUse: [{ matcher: '^Bash$|^mcp__', hooks }],
    } } } }
  }
  try {
    const overrides: Config = JSON.parse(env.CODEX_CONFIG || '{}')
    const configs = [configFile(home), overrides]
    if (cwd) configs.push(configFile(join(cwd, '.codex')))
    if (configs.some(c => c.plugins?.['live-compact@live-compact']?.enabled || c.mcp_servers?.live_compact))
      return { unavailable: '已检测到外部 Live Compact，已跳过内置模块。' } as const
    if (overrides.hooks || Object.keys(overrides).some(k => k.startsWith('hooks.')) ||
        configs.some(c => events.some(name => c.hooks?.[name])))
      return { unavailable: '已保留现有 Codex Hook 配置，未加载内置 Live Compact。' } as const

    const command = compactCommand(host, hookFile, home, 'hook', preset)
    return { home, server, config: JSON.stringify({ ...overrides, hooks: compactHooks(command) }) }
  } catch {
    return { unavailable: '无法读取 Codex 配置，未加载内置 Live Compact。' } as const
  }
}

export type CompactRuntime = ReturnType<typeof prepareCompact>

// Upstream atomically replaces this small JSON file. Reading counters directly
// avoids locking or scanning the entire archive in Electron's main process.
export function compactStatus(runtime: CompactRuntime, id: string): LiveCompactStatus {
  if (runtime.unavailable !== undefined) return { unavailable: runtime.unavailable }
  try {
    const file = join(runtime.home, 'live-compact', 'state', session(runtime.claude?.id ?? id) + '.json')
    const data = JSON.parse(readFile(file, 1024 ** 2).toString())
    const count = (n: number) => Number.isSafeInteger(n) && n > 0 ? n : 0
    const rawBytes = count(data.raw), inlineBytes = count(data.inline)
    return {
      archived: count(data.archived), recalls: count(data.hits), frozen: data.frozen === true,
      rawBytes, inlineBytes,
      estimatedTokens: Math.max(0, Math.floor((rawBytes - inlineBytes) / 4)),
      checkpoints: count(data.folds), compactions: count(data.compactions),
    }
  } catch {
    return { unavailable: '尚未收到 Live Compact 的会话统计。' }
  }
}

export async function freezeCompact(host: string, runtime: CompactRuntime, id: string, frozen: boolean) {
  if (!runtime.home || typeof frozen !== 'boolean') throw Error('无法更改 Live Compact 状态。')
  // Session writes may wait on the upstream vault lock. Keep them off the main thread.
  await promisify(execFile)(host, [hookFile, runtime.home, 'freeze', session(runtime.claude?.id ?? id), String(frozen)], {
    env: { ELECTRON_RUN_AS_NODE: '1' }, timeout: 8000,
  }).catch(() => { throw Error('无法更改 Live Compact 状态，请稍后重试。') })
}
