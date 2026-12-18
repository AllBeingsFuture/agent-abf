import type { Notice, State, Task } from './shared.js'
import { taskStatus, type ChangeStats } from './taskStatus.js'

const limit = 250
type Snapshot = { phase: Task['phase']; issue?: string; approval?: string; pr?: string; visible: boolean }

function add(state: State, t: Task, kind: Notice['kind'], label: string, at: number) {
  const notices = state.notices ??= []
  notices.unshift({ id: crypto.randomUUID(), at, kind, label, task: t.id, pr: t.pr?.number })
  if (notices.length > limit) notices.length = limit
}

// Track transitions, not every save. Streaming output, PR refreshes and restoring
// archived sessions must not replay alerts. Never copy a prompt or tool output here.
export class NoticeFeed {
  private previous = new Map<string, Snapshot>()

  constructor(state: State) {
    this.observe(state, Date.now(), true)
  }

  observe(state: State, now = Date.now(), seed = false) {
    const removed = new Set(state.projects.filter(p => p.removed).map(p => p.id))
    const current = new Map<string, Snapshot>()
    let changed = false
    for (const t of state.tasks) {
      const before = this.previous.get(t.id)
      const status = taskStatus(t, undefined, now)
      const issue = status.issue ? status.label : undefined
      const approval = t.approvals[0]?.id
      const pr = t.pr?.state
      const visible = !t.archived && !t.folded && !removed.has(t.project)
      current.set(t.id, { phase: t.phase, issue, approval, pr, visible })
      if (!visible || seed || before?.visible === false) continue
      if (pr !== before?.pr && before?.pr === 'OPEN' && (pr === 'MERGED' || pr === 'CLOSED'))
        add(state, t, 'closed', pr === 'MERGED' ? 'PR 已合并' : 'PR 已关闭', now)
      else if (issue && issue !== before?.issue)
        add(state, t, 'attention', issue, now)
      else if (t.phase === 'waiting' && (before?.phase !== 'waiting' || approval !== before.approval))
        add(state, t, 'attention', t.approvals[0]?.fields ? '等待回答' : '需要授权', now)
      else if (t.phase === 'plan' && before?.phase !== 'plan')
        add(state, t, 'attention', '确认计划', now)
      else if (t.phase === 'paused' && !before && t.github?.kind === 'issue')
        add(state, t, 'attention', '收到新 Issue', now)
      else if (t.mobilePending && t.phase === 'paused' && !before)
        add(state, t, 'attention', status.label, now)
      else if (t.phase === 'review' && before?.phase !== 'review' && !issue && !t.followups?.length)
        add(state, t, 'review', '等待验收', now)
      else if (t.phase === 'done' && before?.phase !== 'done')
        add(state, t, 'done', '任务完成', now)
      else continue
      changed = true
    }
    this.previous = current
    if (state.notices?.some(n => !current.has(n.task))) {
      state.notices = state.notices.filter(n => current.has(n.task))
      changed = true
    }
    return changed
  }

  ready(state: State, stats: Record<string, ChangeStats>, now = Date.now()) {
    let changed = false
    for (const t of state.tasks) {
      if (t.archived || t.folded || !t.pr?.headRefOid || !stats[t.id] ||
          !taskStatus(t, stats[t.id], now).ready || state.projects.some(p => p.id === t.project && p.removed)) continue
      const key = t.pr.number + ':' + t.pr.headRefOid
      if (t.notifiedReady === key) continue
      t.notifiedReady = key
      add(state, t, 'ready', '可合并', now)
      changed = true
    }
    return changed
  }
}

// Always act on the IDs the user saw, even when a new notice arrives mid-click.
export function editNotices(state: State, { action, ids }: { action: string; ids: string[] }) {
  if (!['read', 'dismiss'].includes(action) || !Array.isArray(ids) ||
      ids.length > limit || ids.some(id => typeof id !== 'string')) throw Error('无效的通知操作。')
  const selected = new Set(ids)
  if (action === 'dismiss') state.notices = state.notices?.filter(n => !selected.has(n.id))
  else for (const n of state.notices ?? []) if (selected.has(n.id)) n.read = true
}
