import { prompts, teamInstructions } from './prompts.js'
import type { Task, State, Agent, PlanStep, TeamReport } from './shared.js'
import { PromptBudget, tokenExcerpt } from './promptContext.js'

export function parsePlan(raw: string, agents: Agent[]): PlanStep[] {
  const json = raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)
  let items: unknown
  try { items = JSON.parse(json).tasks } catch {}
  return validateSteps(items, agents, 'model')
}

export function validateSteps(items: unknown, agents: Agent[], source: 'model' | 'user', limit = 6): PlanStep[] {
  if (!Array.isArray(items) || !items.length || items.length > limit)
    throw Error('主助手没有返回有效的任务列表，请重试。')
  return items.map((s, i) => {
    if (
      typeof s?.brief !== 'string' ||
      !s.brief.trim() ||
      typeof s.title !== 'string' ||
      !s.title.trim() ||
      !agents.some((a) => a.id === s.agent) ||
      (s.after != null && (!Number.isInteger(s.after) || s.after < 1 || s.after > i))
    )
      throw Error('任务内容、依赖或 Agent 无效，请重试。')
    return {
      title: s.title.slice(0, 100),
      // A confirmed template includes the original request as well as the role brief.
      brief: source === 'user' ? s.brief : s.brief.slice(0, 24000),
      agent: s.agent,
      after: s.after || undefined,
    }
  })
}

export function roster(state: State, task: Task) {
  const root = task.teamRoot ?? task.parent ?? task.id
  return state.tasks.filter(t => !t.archived && (t.id === root || (t.teamRoot ?? t.parent) === root))
}

export function teamPrompt(state: State, task: Task, token: string, budget: PromptBudget) {
  const members = roster(state, task)
  const list = members.map(t => ({
    id: t.seq, title: t.title, role: t.auto && !t.parent ? 'lead' : t.role, phase: t.phase,
    parent: members.find(m => m.id === t.parent)?.seq,
    status: t.teamStatus, progress: undefined as string | undefined,
  }))
  const parent = members.find(t => t.id === task.parent)
  const header = () => teamInstructions(task.seq, task.role === 'lead', JSON.stringify(list), token, parent?.seq, task.summary)
  const required = header()
  if (!budget.include(required)) {
    budget.remaining = 0
    return required
  }
  if (task.summary) {
    // A resumed session may no longer remember which reviewer owns each finding.
    for (const [index, member] of members.entries()) {
      if (!member.parent || (member.phase !== 'review' && !member.teamStatus)) continue
      const owner = members.find(c => c.id === member.parent)
      const report = task.teamReports?.findLast(r => r.from === member.seq && r.status === 'sent')
        ?? owner?.teamReports?.findLast(r => r.from === member.seq && r.status === 'sent')
      if (!report) continue
      const progress = tokenExcerpt(report.text, 300)
      if (budget.include(',"progress":' + JSON.stringify(progress))) list[index].progress = progress
    }
  } else if (task.role === 'lead' || task.auto) {
    for (const [index, member] of members.entries()) {
      if (!member.parent || member.phase !== 'running') continue
      const progress = member.messages.findLast(m => m.role === 'agent')?.text.slice(-600)
      if (progress && budget.include(',"progress":' + JSON.stringify(progress))) list[index].progress = progress
    }
  }
  return header()
}

export function outgoing(reply: string, token: string, limit = 2) {
  const lines = reply.trimEnd().split('\n')
  const messages: { to: number; text: string; action?: 'send_message' | 'followup_task' | 'stop_agent' | 'interrupt_agent' }[] = []
  while (lines.length && messages.length < limit) {
    const line = lines.at(-1)!.trim()
    if (!line.startsWith(token + ' ')) break
    try {
      const value = JSON.parse(line.slice(token.length))
      if (!Number.isSafeInteger(value.to)) break
      const action = value.action
      if (action === 'stop_agent' || action === 'interrupt_agent') {
        messages.unshift({ to: value.to, action, text: '' })
      } else {
        if (action !== undefined && action !== 'send_message' && action !== 'followup_task') break
        if (typeof value.text !== 'string' || !value.text.trim() || value.text.length > 2000) break
        messages.unshift({ to: value.to, text: value.text.trim(), ...(action && { action }) })
      }
      lines.pop()
    } catch { break }
  }
  return { body: lines.join('\n').trimEnd(), messages }
}

// Accept only an explicit final line for this turn. Ordinary answers (including JSON) stay intact.
export function assignment(reply: string, token: string, agents: Agent[], limit = 6) {
  const lines = reply.trimEnd().split('\n')
  const last = lines.at(-1)!.trim()
  if (!last.startsWith(token + ' ')) return
  let value: { tasks?: unknown; work?: unknown }
  try { value = JSON.parse(last.slice(token.length + 1)) } catch { throw Error('分派指令格式无效。') }
  const steps = validateSteps(value?.tasks, agents, 'model', limit)
  const work = value.work
  if (steps.some(step => step.after) || (work != null && (typeof work !== 'string' || work.length > 24000)))
    throw Error('请只分派独立任务，并检查主助手的工作说明。')
  return { steps, work: work?.trim(), body: lines.slice(0, -1).join('\n').trimEnd() }
}

// Keep the conclusion and the latest evidence within the per-worker context budget.
export function boundedReport(text: string) {
  const limit = 5000
  const gap = '\n[…]\n'
  return text.length <= limit ? text : text.slice(0, limit / 2) + gap + text.slice(gap.length - limit / 2)
}

function reportHistory(reports: TeamReport[], delivered?: WeakSet<TeamReport>) {
  const seen = new Set<string>()
  const parts: string[] = []
  // Only confirmed repeats in this live context get the smaller replay budget.
  // Keep distinct corrections in order and retain the original per-worker cap.
  for (const report of reports.reverse()) {
    if (seen.has(report.text)) continue
    seen.add(report.text)
    parts.unshift(report.status === 'sent' && delivered?.has(report) ? tokenExcerpt(report.text, 200) : report.text)
  }
  return boundedReport(parts.join('\n\n')) || prompts.noReport
}

export function teamResults(state: State, task: Task, delivered?: WeakSet<TeamReport>) {
  return roster(state, task).filter(t => t.parent === task.id ||
    (t.teamRoot === task.id && task.teamReports?.some(r => r.from === t.seq))).map(c => {
    const reports = task.teamReports?.filter(r => r.from === c.seq && !r.failure && r.status !== 'cancelled') ?? []
    return {
      id: c.seq, title: c.title, branch: c.branch, phase: c.phase,
      error: c.phase === 'paused' ? prompts.stopped : c.phase === 'failed' ? prompts.failed + (c.error || prompts.noReport) : undefined,
      report: reportHistory(reports, delivered),
      tests: c.testRun?.status,
    }
  })
}
