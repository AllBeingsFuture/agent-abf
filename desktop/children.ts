import type { ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const stopping = new Set<Promise<boolean | void>>()
export const windowsJob = join(import.meta.dirname, 'abf-job.exe')

// Keep argv and stdio intact. The launcher joins a kill-on-close job before
// spawning the target; no PID lookup or post-exit process snapshot is needed.
export function groupFile(file: string, env: NodeJS.ProcessEnv, workspace = false) {
  if (process.platform !== 'win32') return file
  env.RELAY_JOB_FILE = file
  env.RELAY_JOB_PARENT = String(process.pid)
  if (workspace) env.RELAY_JOB_WORKSPACE = '1'
  return windowsJob
}

async function stopJob(child: ChildProcess) {
  const exited = () => child.exitCode !== null || child.signalCode !== null
  for (let attempt = 0; attempt < 2 && !exited(); attempt++) {
    let reason: string
    try {
      const sent = child.kill('SIGKILL')
      // A false return can also mean the OS exited just before Node's event.
      if (!exited()) await new Promise<void>(resolve => {
        const done = () => {
          clearTimeout(timer)
          child.off('exit', done)
          resolve()
        }
        const timer = setTimeout(done, sent ? 2000 : 100)
        child.once('exit', done)
      })
      if (exited()) return true
      reason = sent ? 'termination timed out' : 'termination failed'
    } catch (error) { reason = String(error) }
    console.warn(`Windows job ${child.pid}: ${reason}; ${attempt ? 'cleanup not confirmed' : 'retrying'}`)
  }
  return exited()
}

async function terminate(child: ChildProcess, grace: number) {
  const pid = child.pid
  if (!pid) return
  if (process.platform === 'win32') return stopJob(child)
  try {
    process.kill(-pid, 'SIGTERM')
    for (let n = 0; n < grace; n += 50) {
      await delay(50)
      process.kill(-pid, 0)
    }
    process.kill(-pid, 'SIGKILL')
  } catch { /* The process group has exited. */ }
}

export function stopGroup(child?: ChildProcess, grace = 900) {
  if (!child?.pid) return
  const stop = terminate(child, grace)
  stopping.add(stop)
  void stop.finally(() => stopping.delete(stop))
  return stop
}

export function pendingStops() {
  return stopping.size ? Promise.all(stopping) : undefined
}
