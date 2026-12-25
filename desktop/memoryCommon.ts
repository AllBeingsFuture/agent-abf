import type { DatabaseSync } from 'node:sqlite'

export function clean(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0'))
    throw Error('记忆字段为空或超出长度限制。')
  return value.trim()
}

export function atomic<T>(db: DatabaseSync, write: () => T): T {
  db.exec('SAVEPOINT memory_write')
  try {
    const result = write()
    db.exec('RELEASE memory_write')
    return result
  } catch (error) {
    db.exec('ROLLBACK TO memory_write; RELEASE memory_write')
    throw error
  }
}
