import { execFile, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// A detached adapter or preview server can leave children after its own exit.
const stopping = new Set<Promise<void>>()

type Lifetime = { started: number; exited?: number }

// taskkill /T cannot start from a dead launcher. Only target direct children
// born during its lifetime; never kill the old (possibly recycled) PID.
function stopOrphans(pid: number, { started, exited = Date.now() }: Lifetime) {
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = `
    Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}' | ForEach-Object {
      $child = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
      if ($child) {
        try {
          $null = $child.Handle
          $born = ([DateTimeOffset]$child.StartTime).ToUnixTimeMilliseconds()
          if ($born -ge ${started} -and $born -le ${exited} -and !$child.HasExited) {
            & "$env:SystemRoot\\System32\\taskkill.exe" /PID $child.Id /T /F
          }
        } finally { $child.Dispose() }
      }
    }`
  return new Promise<void>(resolve => {
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 5000 }, () => resolve())
  })
}

async function terminate(child: ChildProcess, lifetime?: Lifetime) {
  const pid = child.pid
  if (!pid) return
  if (process.platform === 'win32') {
    if (child.exitCode === null && child.signalCode === null) {
      const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
      const killed = await new Promise<boolean>(resolve => {
        execFile(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, error => resolve(!error))
      })
      if (killed) return
      if (child.exitCode === null && child.signalCode === null) child.kill()
    }
    // The launcher can also disappear before taskkill runs, ahead of Node's exit event.
    if (lifetime) await stopOrphans(pid, lifetime)
    return
  }
  try {
    process.kill(-pid, 'SIGTERM')
    for (let n = 0; n < 18; n++) {
      await delay(50)
      process.kill(-pid, 0)
    }
    process.kill(-pid, 'SIGKILL')
  } catch { /* The process group has exited. */ }
}

export function stopGroup(child?: ChildProcess, lifetime?: Lifetime) {
  if (!child?.pid) return
  const stop = terminate(child, lifetime)
  stopping.add(stop)
  void stop.finally(() => stopping.delete(stop))
  return stop
}

export function pendingStops() {
  return stopping.size ? Promise.all(stopping) : undefined
}
