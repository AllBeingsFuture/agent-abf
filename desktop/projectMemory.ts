import { prompts } from './prompts.js'
import { randomUUID } from 'node:crypto'
import type { Engine } from './engine.js'

type Host = Pick<Engine, 'state' | 'db'>
type Request = {
  project: string
  action: 'read' | 'save' | 'delete'
  version?: string
  text?: string
  enabled?: boolean
}

const limit = 4000
const initialized = new WeakSet<Host['db']>()

// Keep notes out of the streaming task state, workspace files and message history.
function read(db: Host['db'], project: string) {
  if (!initialized.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS project_memory (
      project TEXT PRIMARY KEY, version TEXT NOT NULL, text TEXT NOT NULL, enabled INTEGER NOT NULL
    )`)
    initialized.add(db)
  }
  const row = db.prepare('SELECT version, text, enabled FROM project_memory WHERE project=?').get(project)
  return {
    version: String(row?.version ?? ''),
    text: String(row?.text ?? ''),
    enabled: row?.enabled === 1,
  }
}

export function projectMemory({ db, state }: Host, d: Request) {
  const owner = state.projects.find(p => p.id === d.project && !p.removed)
  if (!owner || owner.id === 'chat') throw Error('请先打开项目。')
  const before = read(db, owner.id)
  if (d.action === 'read') return { ...before, name: owner.name, limit }
  if (d.action !== 'save' && d.action !== 'delete') throw Error('未知的项目记忆操作。')
  const conflict = '项目记忆已更改，请复制草稿后重新打开。'
  if (d.version !== before.version) throw Error(conflict)
  if (d.action === 'delete') {
    if (!before.version) throw Error('暂无项目记忆。')
    if (!db.prepare('DELETE FROM project_memory WHERE project=? AND version=?')
      .run(owner.id, before.version).changes) throw Error(conflict)
    return
  }
  if (typeof d.text !== 'string' || !d.text.trim() || d.text.length > limit || d.text.includes('\0'))
    throw Error('请输入 1 至 ' + limit + ' 个字符。')
  if (typeof d.enabled !== 'boolean') throw Error('请选择是否将项目记忆发送给 Agent。')
  const next = [randomUUID(), d.text.trim(), Number(d.enabled), owner.id]
  const result = before.version
    ? db.prepare('UPDATE project_memory SET version=?, text=?, enabled=? WHERE project=? AND version=?')
      .run(...next, before.version)
    : db.prepare('INSERT OR IGNORE INTO project_memory(version, text, enabled, project) VALUES (?,?,?,?)')
      .run(...next)
  if (!result.changes) throw Error(conflict)
}

export function memoryContext({ db, state }: Host, project: string) {
  if (project === 'chat' || !state.projects.some(p => p.id === project && !p.removed)) return ''
  const memory = read(db, project)
  if (!memory.enabled || !memory.text) return ''
  return prompts.memory +
    JSON.stringify(memory.text.slice(0, limit)) + prompts.request
}
