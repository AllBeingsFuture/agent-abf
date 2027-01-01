import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { groupFile, stopGroup } from './children.js'
import { macPath } from './discovery.js'

type CheckResult = { code: number | null; error?: string }
const cancelled = '验收命令已取消。'
const startError = '验收命令启动失败，请检查任务目录和系统 Shell。'

function launch(command: string, cwd: string) {
  // Only pass workspace essentials. Do not copy the app's credentials or runtime flags.
  const env: NodeJS.ProcessEnv = { PATH: macPath(), GIT_TERMINAL_PROMPT: '0' }
  for (const key of [
    'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
    'SystemRoot', 'SystemDrive', 'ComSpec', 'PATHEXT', 'WINDIR', 'TEMP', 'TMP', 'USERNAME',
    'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData',
    'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432',
  ]) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  const windows = process.platform === 'win32'
  const shell = windows ? join(env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe') : '/bin/sh'
  const args = windows ? ['/d', '/s', '/c', '"' + command + '"'] : ['-c', command]
  return spawn(groupFile(shell, env), args, {
    cwd, env, detached: !windows, windowsHide: true, stdio: 'ignore',
    // Keep cmd's quoting intact even when the job launcher's path contains spaces.
    windowsVerbatimArguments: windows, argv0: windows ? 'abf-job.exe' : undefined,
  })
}

export async function runScheduleCheck(command: string, cwd: string, signal: AbortSignal, timeoutMs = 600_000): Promise<CheckResult> {
  if (signal.aborted) return { code: null, error: cancelled }
  if (!cwd || !command.trim()) return { code: null, error: startError }
  let child: ReturnType<typeof launch>
  try { child = launch(command, cwd) } catch { return { code: null, error: startError } }

  return new Promise<CheckResult>(resolve => {
    let finished = false
    const abort = () => finish({ code: null, error: cancelled })
    const timer = setTimeout(() => finish({ code: null, error: '验收命令执行超时。' }), timeoutMs)
    function finish(result: CheckResult) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      // Register synchronously for will-quit, including children that outlive the shell.
      const stop = stopGroup(child)
      child.unref()
      resolve(stop ? stop.then(() => result) : result)
    }
    signal.addEventListener('abort', abort, { once: true })
    child.once('error', () => finish({ code: null, error: startError }))
    child.once('exit', code => finish(code === null ? { code, error: '验收命令异常中止。' } : { code }))
  })
}
