import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { SessionUpdate } from '@agentclientprotocol/sdk/unstable'
import type { Message, Task } from './shared.js'

type Cursor = { anchor: Message; after: boolean; allowed: boolean; token: string }
const stale = () => Error('回退位置已失效，请检查当前会话。')
export function rewindable(t: Task) {
  const w = t.workflow
  return t.role === 'worker' && !t.parent && !t.teamLog && !t.scheduleId && !t.competition && !t.autoReviewId &&
    !w?.autoReview && !w?.testCommand && !w?.autoCI && !w?.autoFeedback && !w?.autoConflict
}

// A cursor belongs to one connection. Neither a displayed array index nor a
// previously persisted provider ID alone is sufficient for a rewind request.
export class Timeline {
  private entities = new Map<string, Message>()
  private cursors = new Map<string, Cursor>()
  constructor(private task: Task) {}
  entity(kind: string, id: string | null | undefined, message?: Message) {
    if (id && id.length <= 512 && message) this.entities.set(kind + ':' + id, message)
  }
  cursor(u: Extract<SessionUpdate, { sessionUpdate: 'cursor_update' }>) {
    const { cursorId, anchor, capabilities } = u
    if (!cursorId || cursorId.length > 512) return
    let c = this.cursors.get(cursorId)
    if (!c) {
      if (!anchor || !['before', 'after'].includes(anchor.position as string)) return
      const id = 'messageId' in anchor ? anchor.messageId : 'toolCallId' in anchor ? anchor.toolCallId :
        'compactionId' in anchor ? anchor.compactionId : undefined
      if (typeof id !== 'string') return
      const message = this.entities.get(anchor.type + ':' + id)
      if (!message) return
      c = { anchor: message, after: anchor.position === 'after', allowed: false, token: randomUUID() }
      this.cursors.set(cursorId, c)
    }
    if (capabilities !== undefined) c.allowed = !!capabilities?.rewind
    this.publish()
  }
  private boundary(c: Cursor) {
    const index = this.task.messages.lastIndexOf(c.anchor)
    if (index < 0) return -1
    let start = index + Number(c.after)
    // Local markers aren't in the provider timeline. Keep earlier rewind
    // receipts outside the new cut so they remain independently accessible.
    while (this.task.messages[start]?.rewound) start++
    return start
  }
  publish() {
    const t = this.task
    const points = new Map<number, string>()
    for (const c of [...this.cursors.values()].reverse()) {
      if (!c.allowed) continue
      const from = this.boundary(c), m = t.messages[from]
      if (from > 0 && m?.role === 'user' && !m.steered && !points.has(from)) points.set(from, c.token)
      if (points.size >= 40) break
    }
    t.rewindPoints = points.size ? Array.from(points, ([index, token]) => ({ index, token })) : undefined
  }
  target(index: number, token: string) {
    this.publish()
    if (!this.task.rewindPoints?.some(p => p.index === index && p.token === token)) throw stale()
    for (const [id, c] of this.cursors) if (c.token === token && c.allowed && this.boundary(c) === index) return id
    throw stale()
  }
  apply(id: string, db: DatabaseSync) {
    const cursor = this.cursors.get(id)
    if (!cursor) throw stale()
    const t = this.task
    const index = this.boundary(cursor)
    if (index < 0 || index > t.messages.length) throw stale()
    const tail = t.messages.slice(index)
    // Persist the exact removed transcript before modifying the live copy.
    // Keep history out of all later prompts, mobile sharing and raw state IPC.
    if (tail.length) {
      const key = randomUUID()
      db.prepare('INSERT INTO rewind_history(task, id, at, body) VALUES(?,?,?,?)')
        .run(t.id, key, Date.now(), JSON.stringify(tail))
      t.messages.length = index
      t.messages.push({ role: 'system', text: '会话已回退 · 文件和 Git 提交未改变', rewound: { key, count: tail.length } })
    }
    const removed = new Set(tail)
    for (const [name, c] of this.cursors) if (name === id || removed.has(c.anchor)) this.cursors.delete(name)
    for (const [name, m] of this.entities) if (removed.has(m)) this.entities.delete(name)
    this.publish()
    t.agentNotices = t.suggestions = t.plans = t.progress = undefined
    t.contextUsage = t.turnUsage = undefined
    t.pending = ''
    t.updated = Date.now()
  }
}

// A lost acknowledgement is never a reason to submit a second rewind or
// silently continue a provider session with an ambiguous transcript.
export function uncertainRewind(t: Task) {
  delete t.rewindPending
  delete t.rewindPoints
  delete t.session
  t.contextUsage = t.turnUsage = undefined
  t.messages.push({ role: 'system', text: '无法核实回退结果。原对话保留，已断开旧会话。下次发送将使用新的上下文，请先检查工作区。' })
}

export function readRewind(db: DatabaseSync, id: string, key: string, offset = 0) {
  if (typeof key !== 'string' || !Number.isSafeInteger(offset) || offset < 0) throw stale()
  const row = db.prepare('SELECT at,body FROM rewind_history WHERE task=? AND id=?').get(id, key)
  if (!row) throw stale()
  const messages = JSON.parse(String(row.body)) as Message[]
  return { messages: messages.slice(offset, offset + 50), total: messages.length, at: Number(row.at) }
}
