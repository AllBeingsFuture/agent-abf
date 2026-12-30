import { lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { locked, session } from 'codex-live-compact/src/shadow.js'

const archiveFile = /^(ingress|compact|fold)-[a-f0-9]{32}\.(txt|json)$/

function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && !stat.isDirectory()) throw Error('Unsafe Live Compact directory')
  return !!stat
}

function removeFile(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.nlink !== 1) throw Error('Unsafe Live Compact file')
  unlinkSync(path)
}

// Match the hook's state -> shadow lock order. Leave unrelated files intact
// and report only completed sessions so an interrupted cleanup is retryable.
export function removeCompactSessions(home: string, ids: string[]) {
  const base = join(home, 'live-compact')
  if (!directory(base)) return ids
  const state = join(base, 'state'), shadow = join(base, 'shadow')
  const completed: string[] = []
  const withLock = (path: string, fn: () => void) => directory(path) ? locked(path, fn) : fn()
  withLock(state, () => withLock(shadow, () => {
    for (const id of ids) {
      try {
        const dir = join(shadow, session(id))
        if (directory(dir)) {
          for (const file of readdirSync(dir)) {
            if (archiveFile.test(file)) removeFile(join(dir, file))
          }
          if (!readdirSync(dir).length) rmdirSync(dir)
        }
        removeFile(join(state, id + '.json'))
        completed.push(id)
      } catch { /* Retry this session on the next archive sweep. */ }
    }
  }))
  return completed
}
