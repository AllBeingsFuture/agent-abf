import { setTimeout as delay } from 'node:timers/promises'

// A detached adapter or preview server can leave children after its own exit.
const stopping = new Set<Promise<void>>()

async function terminate(pid: number) {
  try {
    process.kill(-pid, 'SIGTERM')
    for (let n = 0; n < 18; n++) {
      await delay(50)
      process.kill(-pid, 0)
    }
    process.kill(-pid, 'SIGKILL')
  } catch { /* The process group has exited. */ }
}

export function stopGroup(pid?: number) {
  if (!pid) return
  const stop = terminate(pid)
  stopping.add(stop)
  void stop.finally(() => stopping.delete(stop))
}

export function pendingStops() {
  return stopping.size ? Promise.all(stopping) : undefined
}
