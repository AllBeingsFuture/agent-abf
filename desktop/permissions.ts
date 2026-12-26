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

export function supportsCodexModeSwitch(t: Task) {
  // An incoming Issue must start with its read-only analysis.
  if (t.github?.kind === 'issue' && !t.cwd) return false
  return t.agent === 'codex' && t.role === 'worker' && !t.parent && !t.scheduleId
}

export function readOnlyTeam(root: Task) {
  return !!root.auto && root.agent === 'codex' && initialCodexMode(root) === 'read-only'
}

export function canWakeWorker(root: Task, target: Task) {
  return !readOnlyTeam(root) || (target.agent === 'codex' && initialCodexMode(target) === 'read-only')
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
  if (isCodexMode(previous)) return previous
  // A missing mode must never upgrade a read-only session or its workers.
  if (task.workflow?.codexMode === 'read-only' || previous === 'plan' || previous === 'read') return 'read-only'
  // Older sessions without mode metadata must not inherit a broader project default.
  if (task.session || previous) return 'workspace-write'
  return task.workflow?.codexMode ?? 'workspace-write'
}
