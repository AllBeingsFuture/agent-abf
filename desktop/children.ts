import { execFile, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// A detached adapter or preview server can leave children after its own exit.
const stopping = new Set<Promise<void>>()

async function terminate(child: ChildProcess) {
  const pid = child.pid
  if (!pid) return
  if (process.platform === 'win32') {
    // Windows does not support negative process group IDs. Only target our live child.
    if (child.exitCode !== null || child.signalCode !== null) return
    const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
    await new Promise<void>(resolve => {
      execFile(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, error => {
        if (error && child.exitCode === null && child.signalCode === null) child.kill()
        resolve()
      })
    })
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

export function stopGroup(child?: ChildProcess) {
  if (!child?.pid) return
  const stop = terminate(child)
  stopping.add(stop)
  void stop.finally(() => stopping.delete(stop))
}

export function pendingStops() {
  return stopping.size ? Promise.all(stopping) : undefined
}
