import type { Agent, Message, Project, Task, Workflow } from './shared.js'
import { browserReply } from './browserCompletion.js'
import { git } from './git.js'
import { chatMode, isCodexMode, type CodexMode } from './permissions.js'

type Source = { task: Task; project: Project }
type Query = { index: number; head?: string; chat: boolean; agent: string; text: string; mode?: CodexMode }

function ready(t: Task) {
  return !t.archived && !t.folded && ['review', 'done', 'paused', 'failed'].includes(t.phase)
}

export function forkHistory(t: Task, index: number) {
  if (!Number.isInteger(index) || !ready(t) || t.messages[index]?.role !== 'agent')
    throw Error('请选择空闲会话中的一条回复。')
  return recentConversation(t, index)
}

export function recentConversation(t: Task, index = t.messages.length - 1) {
  const history: Message[] = []
  let left = 16000
  for (let i = index; i >= 0 && history.length < 12 && left > 0; i--) {
    const m = t.messages[i]
    if (m.role !== 'user' && m.role !== 'agent') continue
    const text = browserReply(m).text.slice(-left)
    if (text) history.unshift({ role: m.role, text, agent: m.role === 'agent' ? m.agent ?? t.agent : undefined })
    left -= text.length
  }
  return history
}

// A full V2 fork carries the visible conversation, including inherited
// dialogue on nested forks. Keep local tool output and host credentials out.
export function agentConversation(t: Task, tasks: Task[], end = t.messages.length) {
  const history: string[] = []
  // Follow only full forks, and never include a parent's later turns on a nested follow-up.
  while (true) {
    const messages = t.messages.slice(0, end).filter(m => m.role === 'user' || m.role === 'agent')
    history.unshift(messages.map(m => m.role + ' ' + browserReply(m).text).join('\n'))
    if (t.forkContext) {
      history.unshift(t.forkContext)
      break
    }
    if (!t.agentFork || !t.parent) break
    const parent = tasks.find(c => c.id === t.parent)
    if (!parent) break
    end = t.agentFork.end
    t = parent
  }
  return history.filter(Boolean).join('\n')
}

export async function forkOptions({ task: t, project }: Source, index: number) {
  const history = forkHistory(t, index)
  if (t.project === 'chat' || project.removed || t.github?.sha || !project.base || !t.branch)
    return { history, head: '', dirty: false }
  const ref = 'refs/heads/' + t.branch
  const head = await git(project.path, 'rev-parse', '--verify', ref)
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) throw Error('无法读取任务分支。')
  const dirty = t.cwd && (
    (await git(t.cwd, 'symbolic-ref', '-q', 'HEAD').catch(() => '')) !== ref ||
    await git(t.cwd, '--no-optional-locks', 'status', '--porcelain').catch(() => 'unknown')
  )
  return { history, head, dirty: !!dirty }
}

export async function forkSession(engine: {
  project(id: string): Project
  agent(id: string): Agent
  taskChannel(task: Task): unknown
  create(project: string, agent: string, title: string, text: string, workflow: Workflow): Task
  quitting: boolean
  busy: Set<string>
  jobs: Set<string>
}, t: Task, query: Query) {
  const { index, mode, chat, agent } = query
  if (typeof query.text !== 'string' || !query.text.trim() || query.text.length > 24000 ||
      typeof chat !== 'boolean' || (mode != null && !isCodexMode(mode))) throw Error('请检查分支设置和新指令。')
  const project = engine.project(t.project)
  const text = query.text.trim()
  const revision = t.updated
  const { head, history } = chat ? { head: '', history: forkHistory(t, index) }
    : await forkOptions({ task: t, project }, index)
  if (!chat && (!head || head !== query.head)) throw Error('代码起点已变化，请重新打开分支窗口。')
  if (engine.quitting || project.removed || !ready(t) || t.updated !== revision ||
      engine.busy.has(t.id) || engine.jobs.has(t.id)) throw Error('会话状态已变化，请重试。')
  engine.agent(agent)
  const claudeChannel = agent === 'claude' && t.agent === 'claude' ? t.workflow?.claudeChannel : undefined
  if (claudeChannel) engine.taskChannel(t)
  const next = engine.create(chat ? 'chat' : t.project, agent, '分支 · ' + text, text, {
    channel: agent === 'codex' && t.agent === 'codex' ? t.workflow?.channel : undefined,
    claudeChannel,
    executor: agent, codexMode: chat ? chatMode(mode) : mode ?? 'workspace-write',
    baseBranch: chat ? undefined : t.base,
  })
  next.forkOf = { id: t.id, seq: t.seq, index, head: head || undefined }
  next.forkContext = history.map(m => m.role + ' ' + m.text).join('\n')
  next.messages.unshift(...history, {
    role: 'system', text: '分支自 AG-' + t.seq + ' · ' +
      (head ? '工作区基于 ' + head.slice(0, 8) : '独立聊天') + ' · 以上为交接的对话文本',
  })
  return next.id
}
