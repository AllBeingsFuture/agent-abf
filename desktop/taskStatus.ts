import { lane, phases, type Task } from './shared.js'

export type ChangeStats = {
  files: number
  added: number
  removed: number
  untracked: number
  cleanHead?: string
  measured: number
}

export type Insights = {
  stats: Record<string, ChangeStats>
  overlaps: { path: string; ids: string[] }[]
  jobs: { id: string; key: string; kind: 'terminal' | 'devserver'; url?: string }[]
  partial: boolean
}

export type TaskStatus = {
  lane: number
  label: string
  issue?: boolean
  ready?: boolean
}

export function taskStatus(t: Task, stats?: ChangeStats, now = Date.now()): TaskStatus {
  if (t.phase === 'waiting' && t.approvals?.[0]?.fields) return { lane: 0, label: '等待回答' }
  const phase = { lane: lane(t.phase), label: phases[t.phase] }
  const issue = (label: string) => ({ lane: 0, label, issue: true })
  if (t.mobilePending && t.phase === 'paused') return { lane: 0, label: '确认手机任务' }
  if (t.phase === 'failed')
    return issue(/\b429\b|rate.?limit|quota|usage limit|额度|配额/i.test(t.error ?? '') ? '额度或速率受限' : '执行失败')
  if (phase.lane === 0 || t.phase === 'done') return phase
  if (t.phase === 'running' || t.phase === 'queued') {
    if (t.setupRun?.status === 'running') return { lane: 1, label: '初始化工作区' }
    if (t.testRun?.status === 'running') return { lane: 1, label: '测试中' }
    if (t.phase === 'running' && now - (t.lastActivity ?? t.startedAt ?? t.updated) >= 5 * 60000)
      return issue('疑似卡住')
    if (t.fixCount) return { lane: 1, label: '自动修复中 · 第 ' + t.fixCount + ' 轮' }
    if (t.phase === 'queued' && t.after) return { lane: 1, label: '等待前置任务' }
    return phase
  }
  if (t.autoReviewId) return { lane: 1, label: '自动审查中' }
  if (t.phase !== 'review') return phase
  if (t.testRun?.status === 'failed') return issue('本地测试失败')
  const pr = t.pr
  if (t.prTracking === 'watch' && pr) {
    if (pr.state === 'MERGED' || pr.state === 'CLOSED') return { lane: 2, label: pr.state === 'MERGED' ? '关注的 PR 已合并' : '关注的 PR 已关闭' }
    if (pr.ci === 'failed') return issue('关注的 PR 检查失败')
    return { lane: 2, label: '仅跟踪 PR' }
  }
  if (pr?.state !== 'OPEN') return phase
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') return issue('PR 合并冲突')
  if (pr.ci === 'failed') return issue('CI 失败')
  if (pr.review === 'CHANGES_REQUESTED' || pr.feedback) return issue('审查要求修改')
  if (pr.ci === 'pending') return { lane: 2, label: '等待 CI' }
  // Require positive, recent evidence from both the remote PR and its local worktree.
  if (pr.ci === 'passed' && pr.review === 'APPROVED' && pr.isDraft === false &&
      pr.mergeStateStatus === 'CLEAN' && pr.mergeable === 'MERGEABLE' &&
      pr.checkedAt && pr.checkedAt <= now && now - pr.checkedAt < 5 * 60000 &&
      stats?.cleanHead && stats.cleanHead === pr.headRefOid && stats.measured <= now &&
      now - stats.measured < 30000 && (t.testRun ? t.testRun.status === 'passed' : !t.workflow?.testCommand))
    return { lane: 2, label: '可合并', ready: true }
  return { lane: 2, label: pr.isDraft ? '草稿 PR' : '等待审查' }
}
