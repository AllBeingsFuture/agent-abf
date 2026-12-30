import { lstatSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// codex-live-compact creates .lock before writing the PID and nonce. If the
// writer dies in between, upstream cannot identify the owner to reclaim it.
function abandonedLock(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat?.isFile() && stat.nlink === 1 && stat.size === 0 &&
      (!process.getuid || stat.uid === process.getuid()) && Date.now() - stat.mtimeMs >= 30_000) return stat
}

export function recoverCompactLocks(home: string) {
  const root = join(home, 'live-compact')
  for (const name of ['state', 'shadow']) {
    try {
      if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return
      const dir = join(root, name)
      if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue
      const lock = join(dir, '.lock')
      const before = abandonedLock(lock)
      if (!before) continue

      // Share upstream's exclusive recovery claim. A competing hook may have
      // recovered the lock and a new writer acquired it since the first stat.
      const claim = lock + '.reap'
      writeFileSync(claim, '', { flag: 'wx', mode: 0o600 })
      try {
        const current = abandonedLock(lock)
        if (current && current.dev === before.dev && current.ino === before.ino &&
            current.ctimeMs === before.ctimeMs) unlinkSync(lock)
      } finally {
        unlinkSync(claim)
      }
    } catch {
      // Concurrent recovery or inaccessible storage. Let the normal hook handle it.
    }
  }
}
