import { teamInstructions } from './prompts.js'
import type { Task, State } from './shared.js'

export function roster(state: State, task: Task) {
  const root = task.parent ?? task.id
  return state.tasks.filter(t => !t.archived && (t.id === root || t.parent === root))
}

export function teamPrompt(state: State, task: Task, token: string) {
  const members = roster(state, task)
  const list = members.map(t => ({
    id: t.seq, title: t.title, role: t.role, phase: t.phase,
    progress: task.role === 'lead' && t.parent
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
