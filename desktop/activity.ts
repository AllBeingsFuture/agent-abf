import type { SessionUpdate, ToolCallUpdate } from '@agentclientprotocol/sdk/unstable'
import { diffLines } from 'diff'
import type { Message, Task } from './shared.js'

// One edit may contain several hunks per file. Keep only display metadata,
// never the source text, and bound the work done on the main thread.
export function updateToolEdits(message: Message, update: ToolCallUpdate) {
  const diffs = update.content?.filter(c => c.type === 'diff') ?? []
  const paths = new Set(diffs.length ? diffs.map(d => d.path) : update.locations?.map(l => l.path))
  if (!paths.size || paths.size > 100 || [...paths].some(path => path.length > 1024)) return
  const files = new Map([...paths].map(path => [path, { added: 0, removed: 0 }]))
  let remaining = 256 * 1024
  const deadline = Date.now() + 10
  for (const { path, oldText, newText } of diffs) {
    const stats = files.get(path)
    if (!stats) continue
    remaining -= (oldText?.length ?? 0) + newText.length
    const timeout = deadline - Date.now()
    const changes = remaining >= 0 && timeout > 0 && diffLines(oldText ?? '', newText, { timeout })
    if (!changes) { files.delete(path); continue }
    for (const change of changes) {
      if (change.added) stats.added += change.count
      if (change.removed) stats.removed += change.count
    }
  }
  // Some adapters send only locations on completion, after the diff.
  message.toolEdits = [...paths].map(path => ({
    path, stats: diffs.length ? files.get(path) : message.toolEdits?.find(file => file.path === path)?.stats,
  }))
}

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
      // context-mode tells Codex which tool to retry. Keep policy blocks and hook failures visible.
      if (t.agent === 'codex' && u.severity === 'warning' && u.title === 'PreToolUse hook blocked the tool call' &&
          /^context-mode: .+ sends its body into the conversation\.(?:\r?\n|$)/.test(u.description ?? '')) return true
      // The Claude ACP adapter forwards this CLI migration banner on every turn.
      // Keep operational warnings, including actual failures of the safety check.
      if (t.agent === 'claude' && u.severity === 'warning' &&
          u.description?.startsWith('Starting February 16, 2027, auto mode will require server-side safety checks') &&
          u.description.includes('CLAUDE_CODE_AUTO_MODE_SERVER=0')) return true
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
