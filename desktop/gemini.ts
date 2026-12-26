import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { parse, type ParseError } from 'jsonc-parser'

// Gemini's system layer takes priority over workspace settings. Preserve any
// existing admin settings and defaults. Never write to the real configuration.
export function geminiWorkerSettings(env: NodeJS.ProcessEnv) {
  const file = env.GEMINI_CLI_SYSTEM_SETTINGS_PATH || (process.platform === 'darwin'
    ? '/Library/Application Support/GeminiCli/settings.json'
    : process.platform === 'win32' ? 'C:\\ProgramData\\gemini-cli\\settings.json' : '/etc/gemini-cli/settings.json')
  const errors: ParseError[] = []
  const config = existsSync(file) ? parse(readFileSync(file, 'utf8'), errors, { allowTrailingComma: true }) : {}
  if (errors.length || !config || typeof config !== 'object' || Array.isArray(config))
    throw Error('无法读取 Gemini 系统设置。')
  const dir = mkdtempSync(join(tmpdir(), 'abf-gemini-'))
  const cleanup = () => rmSync(dir, { recursive: true, force: true })
  try {
    env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH ??= join(dirname(file), 'system-defaults.json')
    env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = join(dir, 'settings.json')
    writeFileSync(env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, JSON.stringify({
      ...config, experimental: { ...config.experimental, enableAgents: false },
    }), { mode: 0o600 })
    return cleanup
  } catch (e) { cleanup(); throw e }
}
