import type { SessionUpdate } from '@agentclientprotocol/sdk/unstable'
import type { Message, Task } from './shared.js'

type Progress = NonNullable<Task['progress']>
const steps = (entries: Progress) => entries.slice(0, 60).map(({ content, priority, status }) =>
  ({ content: content.slice(0, 600), priority, status }))
const limit = 16000

// These updates carry display data. They must never contribute to an
// assistant reply parsed as a plan, a team instruction, or a review result.
export class AgentActivity {
  private compactions = new Map<string, Message>()
  constructor(private task: Task) {}
  compaction(id: string) { return this.compactions.get(id) }
  update(u: SessionUpdate) {
    const t = this.task
    if (u.sessionUpdate === 'plan') {
      t.progress = steps(u.entries)
      return true
    }
    if (u.sessionUpdate === 'plan_update' || u.sessionUpdate === 'plan_removed') {
      const id = u.sessionUpdate === 'plan_update' ? u.plan.planId : u.planId
      if (!id || id.length > 512) return true
      const plans = t.plans ??= []
      const index = plans.findIndex(p => p.id === id)
      if (u.sessionUpdate === 'plan_removed') {
        if (index >= 0) plans.splice(index, 1)
      } else {
        const plan = u.plan.type === 'items' ? { id, entries: steps(u.plan.entries) } : { id, text: u.plan.content.slice(0, limit) }
        if (index >= 0) plans[index] = plan
        else { plans.push(plan); if (plans.length > 8) plans.shift() }
      }
      return true
    }
    if (u.sessionUpdate === 'notice') {
      const notices = t.agentNotices ??= []
      notices.push({ title: u.title.slice(0, 400), description: u.description?.slice(0, 1600),
        severity: u.severity === 'error' || u.severity === 'warning' ? u.severity : 'info' })
      if (notices.length > 4) notices.shift()
      return true
    }
    if (u.sessionUpdate === 'prompt_suggestions_update') {
      t.suggestions = []
      for (const { prompt } of u.suggestions.slice(0, 12)) {
        // Links are shown as literal draft text. Never fetch a URI on behalf
        // of the provider or hide a non-text part of a suggestion.
        if (!prompt.every(b => b.type === 'text' || b.type === 'resource_link')) continue
        const text = prompt.map(b => b.type === 'text' ? b.text : b.name + ' (' + b.uri + ')').join('').trim()
        if (text && text.length <= 4000 && !t.suggestions.includes(text)) t.suggestions.push(text)
        if (t.suggestions.length === 4) break
      }
      return true
    }
    if (u.sessionUpdate !== 'compaction_update' && u.sessionUpdate !== 'compaction_summary_chunk') return false
    if (!u.compactionId || u.compactionId.length > 512) return true
    let m = this.compactions.get(u.compactionId)
    if (!m || !t.messages.includes(m)) {
      m = { role: 'system', text: '正在压缩上下文', compact: { summary: '' } }
      this.compactions.set(u.compactionId, m)
      t.messages.push(m)
    }
    const c = m.compact!
    if (u.sessionUpdate === 'compaction_summary_chunk') {
      if (u.content.type === 'text') c.summary = (c.summary + u.content.text).slice(0, limit)
    } else {
      m.text = u.status === 'completed' ? '上下文已压缩' : u.status === 'failed' ? '上下文压缩失败' :
        u.status === 'cancelled' ? '已取消上下文压缩' : '正在压缩上下文'
      if (u.summary !== undefined) c.summary = (u.summary ?? []).map(b => b.type === 'text' ? b.text : '').join('').slice(0, limit)
      if (u.error !== undefined) c.error = u.error?.slice(0, 1500)
    }
    return true
  }
}
