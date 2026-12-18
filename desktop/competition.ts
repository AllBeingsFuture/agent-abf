import { prompts } from './prompts.js'
import { diff, git } from './git.js'
import type { Agent, Contender, PlanStep, Project, Task } from './shared.js'

export async function prepareCompetition(project: Project, agents: Agent[], input: unknown, text: string) {
  if (!project.base) throw Error('多模型竞技需要 Git 仓库，以便为各个方案建立独立工作区。')
  if (!Array.isArray(input) || input.length < 2 || input.length > 6)
    throw Error('请选择 2 至 6 个方案。')
  const candidates: Contender[] = []
  const steps: PlanStep[] = input.map((item, index) => {
    if (!agents.some(a => a.id === item?.agent)) throw Error('请选择有效的执行者。')
    if (item.model != null && (typeof item.model !== 'string' || item.model.length > 512))
      throw Error('模型 ID 无效。')
    const model = item.model?.trim() || undefined
    if (candidates.some(c => c.agent === item.agent && (!model || !c.model || c.model === model)))
      throw Error('同一执行者的多个方案需分别填写不同的模型 ID。')
    candidates.push({ agent: item.agent, model })
    return {
      title: '方案 ' + String.fromCharCode(65 + index),
      agent: item.agent,
      model,
      brief: text,
    }
  })
  const base = await git(project.path, 'rev-parse', '--verify', 'refs/heads/' + project.base)
  return { base, steps }
}

export function queueComparison(lead: Task) {
  lead.competition!.comparing = true
  lead.summary = true
  lead.phase = 'queued'
  lead.pending = prompts.compare
  lead.messages.push({ role: 'system', text: '正在评比各方案的代码差异和验证结果。' })
}

// Construct the comparison from disk just before evaluation. Never persist full
// diffs in the lead prompt, or pass the proposal agents' chat to each other.
export async function comparisonPrompt(lead: Task, tasks: Task[]) {
  const group = tasks.filter(t => t.parent === lead.id && !t.archived).reverse()
  const entries = await Promise.all(group.map(async c => {
    const patch = await diff(c).catch(() => prompts.unavailable)
    return {
      name: 'AG-' + c.seq,
      state: c.phase,
      report: c.messages.findLast(m => m.role === 'agent')?.text.slice(-2500) || prompts.noReport,
      patch: patch.length > 14000 ? patch.slice(0, 14000) + prompts.truncated : patch || prompts.noChanges,
    }
  }))
  return [
    prompts.comparison,
    prompts.original + lead.messages[0].text,
    prompts.candidates + JSON.stringify(entries),
  ].join('\n')
}
