import { diff } from './git.js'
import { teamInstructions, verificationPrompt, prompts } from './prompts.js'
import type { Task, State, Agent, PlanStep } from './shared.js'

export function parsePlan(raw: string, agents: Agent[]): PlanStep[] {
  const json = raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)
  let items: unknown
  try { items = JSON.parse(json).tasks } catch {}
  return validateSteps(items, agents)
}

function validateSteps(items: unknown, agents: Agent[]): PlanStep[] {
  if (!Array.isArray(items) || !items.length || items.length > 6)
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
      brief: s.brief.slice(0, 24000),
      agent: s.agent,
      after: s.after || undefined,
    }
  })
}

export function roster(state: State, task: Task) {
  const root = task.parent ?? task.id
  return state.tasks.filter(t => !t.archived && (t.id === root || t.parent === root))
}

export function teamPrompt(state: State, task: Task, token: string) {
  const members = roster(state, task)
  const list = members.map(t => ({
    id: t.seq, title: t.title, role: t.auto ? 'lead' : t.role, phase: t.phase,
    progress: (task.role === 'lead' || task.auto) && t.parent
      ? t.messages.filter(m => m.role === 'agent').at(-1)?.text.slice(-600) : undefined,
  }))
  return teamInstructions(task.seq, task.role === 'lead', JSON.stringify(list), token)
}

export function outgoing(reply: string, token: string) {
  const lines = reply.trimEnd().split('\n')
  const messages: { to: number; text: string }[] = []
  while (lines.length && messages.length < 2) {
    const line = lines.at(-1)!.trim()
    if (!line.startsWith(token + ' ')) break
    try {
      const value = JSON.parse(line.slice(token.length))
      if (!Number.isSafeInteger(value.to) || typeof value.text !== 'string' ||
          !value.text.trim() || value.text.length > 2000) break
      messages.unshift({ to: value.to, text: value.text.trim() })
      lines.pop()
    } catch { break }
  }
  return { body: lines.join('\n').trimEnd(), messages }
}

// Accept only an explicit final line for this turn. Ordinary answers (including JSON) stay intact.
export function assignment(reply: string, token: string, agents: Agent[]) {
  const lines = reply.trimEnd().split('\n')
  const last = lines.at(-1)!.trim()
  if (!last.startsWith(token + ' ')) return
  let value: { tasks?: unknown; work?: unknown }
  try { value = JSON.parse(last.slice(token.length + 1)) } catch { throw Error('分派指令格式无效。') }
  const steps = validateSteps(value?.tasks, agents)
  const work = value.work
  if (steps.some(step => step.after) || (work != null && (typeof work !== 'string' || work.length > 24000)))
    throw Error('请只分派独立任务，并检查主助手的工作说明。')
  return { steps, work: work?.trim(), body: lines.slice(0, -1).join('\n').trimEnd() }
}

export async function teamVerification(state: State, task: Task) {
  const group = roster(state, task).filter(t => t.parent)
  const results = await Promise.all(group.map(async c => {
    const patch = c.branch && c.cwd ? await diff(c).catch(() => prompts.unavailable) : undefined
    return {
      id: c.seq, title: c.title, branch: c.branch, phase: c.phase, error: c.error,
      report: c.messages.findLast(m => m.role === 'agent')?.text.slice(-5000),
      tests: c.testRun?.status,
      review: c.workflow?.autoReview && c.messages.at(-1)?.role === 'system' ? c.messages.at(-1)!.text.slice(-2000) : undefined,
      patch: patch && patch.length > 14000 ? patch.slice(0, 14000) + prompts.truncated : patch,
    }
  }))
  return verificationPrompt(results)
}
