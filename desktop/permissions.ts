import type { SessionControl, Task } from './shared.js'

export const defaultTaskMode = 'agent-full-access'
export const codexModes = {
  'agent-full-access': { name: '完全访问', detail: '可联网并读写工作目录外的文件，执行命令无需审批。仅用于可信任务。' },
  agent: { name: '自动审核', detail: '允许工作区写入，由 Codex 自动审核额外权限请求。' },
  'workspace-write': { name: '工作区访问', detail: '允许工作区写入，需额外授权的操作会被拒绝。' },
  'read-only': { name: '只读', detail: '只读访问，需额外授权的操作会被拒绝。' },
}
export type CodexMode = keyof typeof codexModes
export const defaultChatMode = 'agent'
export const chatModes = {
  agent: { name: '自动审核', detail: '由 Codex 自动审核文件修改等额外权限请求。' },
  'workspace-write': { name: '工作区访问', detail: '仅可写入沙盒允许的目录，拖入文件夹不会授予写入权限。' },
  'read-only': codexModes['read-only'],
  'agent-full-access': codexModes['agent-full-access'],
}

export function chatMode(mode: unknown = defaultChatMode) {
  if (!isCodexMode(mode)) throw Error('独立聊天的 Codex 权限模式无效。')
  return mode
}

export const claudeModes = {
  default: { name: '手动确认', detail: 'Claude 要求确认时，abf 会拒绝该操作。' },
  acceptEdits: { name: '接受编辑', detail: '自动接受文件编辑，其他操作遵循 Claude 的权限设置。' },
  plan: { name: '计划模式', detail: '先分析并制定计划，暂不修改文件。' },
  auto: { name: '自动审核', detail: '由 Claude 自动审核操作。' },
  bypassPermissions: { name: '完全访问', detail: 'Claude 可直接读写本机文件、运行命令和联网，无需逐次审批。仅用于可信任务。' },
}
export type ClaudeMode = keyof typeof claudeModes
export function isClaudeMode(value: unknown): value is ClaudeMode {
  return typeof value === 'string' && Object.hasOwn(claudeModes, value)
}

export function supportsModeSwitch(t: Task) {
  // An incoming Issue must start with its read-only analysis.
  if (t.github?.kind === 'issue' && !t.cwd) return false
  return (t.agent === 'codex' || t.agent === 'claude') && t.role === 'worker' && !t.parent && !t.scheduleId
}

export function readOnlyTeam(root: Task) {
  return !!root.auto && root.agent === 'codex' && initialCodexMode(root) === 'read-only'
}

// Automatic review can approve additional access; workspace-write cannot.
const access: Record<CodexMode, number> = { 'read-only': 0, 'workspace-write': 1, agent: 2, 'agent-full-access': 3 }

export function withinCodexMode(value: string, limit: CodexMode) {
  if (value === 'plan' || value === 'read') return true
  return isCodexMode(value) && access[value] <= access[limit]
}

export function canWakeWorker(root: Task, target: Task) {
  if (root === target || !root.auto || root.agent !== 'codex') return true
  const limit = initialCodexMode(root)
  if (target.agent !== 'codex') return limit !== 'read-only'
  // A live worker can still have its original permissions after the owner changes mode.
  const reported = target.controls?.find(c => c.kind === 'mode')?.value
  return limit === 'agent-full-access' || withinCodexMode(reported ?? target.workflow?.codexMode ?? initialCodexMode(target), limit)
}

export function readMode(mode: SessionControl) {
  return ['read-only', 'plan', 'read'].find(id => mode.options.some(o => o.id === id))
}
export function isCodexMode(value: unknown): value is CodexMode {
  return typeof value === 'string' && Object.hasOwn(codexModes, value)
}

export function initialCodexMode(task: Pick<Task, 'role' | 'controls' | 'session' | 'workflow'>): CodexMode {
  if (task.role !== 'worker') return 'read-only'
  const previous = task.controls?.find(c => c.kind === 'mode')?.value
  // A stale or missing mode must never upgrade a read-only session or its workers.
  if (task.workflow?.codexMode === 'read-only' || previous === 'plan' || previous === 'read') return 'read-only'
  if (isCodexMode(previous)) return previous
  // Older sessions without mode metadata must not inherit a broader project default.
  if (task.session || previous) return 'workspace-write'
  return task.workflow?.codexMode ?? 'workspace-write'
}
