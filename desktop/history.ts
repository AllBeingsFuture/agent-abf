import { createHash, randomUUID } from 'node:crypto'
import { deadline, Link } from './acp.js'
import type { SessionUpdate } from '@agentclientprotocol/sdk/unstable'
import type { Engine } from './engine.js'
import type { HistoryEntry, HistoryPreview, Message } from './shared.js'

type Request = {
  action: 'list' | 'preview' | 'copy'
  project: string
  agent: string
  key?: string
  token?: string
  context?: boolean
}
type Preview = HistoryPreview & { agent: string; project: string; expires: number }
const previews = new WeakMap<Engine, Preview>()
const reading = new WeakSet<Engine>()

// Keep only the trailing conversation. Discard thoughts, approvals, tool output,
// attachments and system events, even if the source can replay them.
export function transcript(agent: string) {
  const messages: Message[] = []
  let clipped = false, size = 0
  return {
    update(u: SessionUpdate) {
      if ((u.sessionUpdate !== 'user_message_chunk' && u.sessionUpdate !== 'agent_message_chunk') ||
          u.content.type !== 'text' || !u.content.text) return
      const role = u.sessionUpdate === 'user_message_chunk' ? 'user' : 'agent'
      const last = messages.at(-1)
      if (last?.role === role) last.text += u.content.text
      else messages.push({ role, text: u.content.text, agent: role === 'agent' ? agent : undefined })
      size += u.content.text.length
      while (size > 64000 || messages.length > 100) {
        clipped = true
        if (messages[0].text.length > size - 64000 && messages.length <= 100) {
          messages[0].text = messages[0].text.slice(size - 64000)
          size = 64000
        } else size -= messages.shift()!.text.length
      }
    },
    result() {
      if (!messages.length) throw Error('该会话没有可导入的对话文本。')
      return { messages, clipped }
    },
  }
}

export async function sessionHistory(e: Engine, d: Request) {
  const p = e.project(d.project)
  const agent = e.agent(d.agent)
  if (p.removed || p.id === 'chat') throw Error('请选择已打开的本地项目。')
  const exists = (key: string) => e.state.tasks.some(t => t.historyKey === key)
  if (d.action === 'copy') {
    const preview = previews.get(e)
    if (!preview || preview.expires <= Date.now() || preview.token !== d.token || preview.key !== d.key ||
        preview.agent !== agent.id || preview.project !== p.id || typeof d.context !== 'boolean')
      throw Error('预览已过期，请重新选择历史会话。')
    if (exists(preview.key)) throw Error('已导入此会话。')
    previews.delete(e)
    const t = e.create(p.id, agent.id, preview.title, '', 'worker', {
      executor: agent.id, codexMode: 'workspace-write', rules: p.workflow?.rules,
      workerRules: p.workflow?.workerRules, reviewerRules: p.workflow?.reviewerRules,
      baseBranch: p.workflow?.baseBranch,
    })
    t.historyKey = preview.key
    t.messages = [...preview.messages, {
      role: 'system', text: '以上为导入的历史文本。原工作区和授权不会沿用。' +
        (d.context ? '下一条消息将携带最近的对话。' : '未启用历史交接。'),
    }]
    if (d.context) t.handoff = preview.messages.slice(-12).map(m => m.role + ' ' + m.text).join('\n').slice(-16000)
    t.phase = 'done'
    e.save()
    return t.id
  }
  if (!['list', 'preview'].includes(d.action)) throw Error('未知的历史会话操作。')
  if (reading.has(e)) throw Error('正在读取会话，请稍后重试。')
  const link = new Link(agent, p.path, e.root, e.host, { update() {}, ask: async () => null }, 'read-only')
  e.probes.add(link)
  reading.add(e)
  try {
    await link.init()
    if (!link.supportsHistory) throw Error('当前适配器没有提供 ACP 会话列表和只读历史接口。')
    const valid = () => !e.quitting && !p.removed && e.state.agents.includes(agent)
    const sessions = new Map<string, HistoryEntry & { source: string }>()
    let cursor: string | undefined
    for (let i = 0; i < 5 && valid() && sessions.size < 100; i++) {
      const result = await deadline(link.conn.agent.request('session/list', { cwd: p.path, cursor }), 15000, '获取会话')
      for (const entry of result.sessions) {
        if (!entry.sessionId || entry.cwd !== p.path || entry.archived || sessions.size >= 100) continue
        const key = createHash('sha256').update(JSON.stringify([p.id, agent.id, entry.sessionId])).digest('hex')
        const imported = exists(key) || e.state.tasks.some(t => t.agent === agent.id && t.session === entry.sessionId)
        const title = entry.title?.trim().slice(0, 100) || '未命名会话'
        sessions.set(key, { key, title, source: entry.sessionId, imported, updated: Date.parse(entry.updatedAt || '') || undefined })
      }
      if (!result.nextCursor || cursor === result.nextCursor) break
      cursor = result.nextCursor
    }
    if (!valid()) throw Error('项目或 Agent 已不可用。')
    if (d.action === 'list') return [...sessions.values()].map(({ source, ...row }) => row)
      .sort((a, b) => (b.updated || 0) - (a.updated || 0))
    const entry = sessions.get(d.key ?? '')
    if (!entry || entry.imported) throw Error('会话已导入或不可用，请刷新列表。')
    const copy = transcript(agent.id)
    await link.readHistory(p.path, entry.source, copy.update)
    if (!valid()) throw Error('项目或 Agent 已不可用。')
    const preview: HistoryPreview = { key: entry.key, title: entry.title, token: randomUUID(), ...copy.result() }
    previews.set(e, { ...preview, project: p.id, agent: agent.id, expires: Date.now() + 300000 })
    return preview
  } finally {
    link.close()
    e.probes.delete(link)
    reading.delete(e)
  }
}
