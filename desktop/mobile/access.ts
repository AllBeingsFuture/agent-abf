import type { Project, Task, Workflow } from '../shared.js'

export type Limit = 'read-only' | 'workspace-write' | 'agent-full-access'
export type Access = 'view' | 'control'
export type Grants = Record<string, Access>
function restricted(w?: Workflow) {
  return !w?.setupCommand && !w?.testCommand && !w?.autoCI && !w?.autoFeedback && !w?.autoConflict &&
    (!w?.executor || w.executor === 'codex')
}
export function createMode(project: Project, limit: Limit) {
  if (!restricted(project.workflow) || project.workflow?.baseBranch) return
  return limit
}
export function withinLimit(task: Task, limit: Limit, connected = false) {
  const modes = task.controls?.filter(c => c.kind === 'mode') ?? []
  if (modes.length > 1 || ((connected || task.session) && modes.length !== 1)) return false
  const mode = modes[0]?.value ?? task.workflow?.codexMode
  return mode === 'read-only' || (mode === 'workspace-write' && limit !== 'read-only') ||
    (mode === 'agent-full-access' && limit === 'agent-full-access' && createdWithFullAccess(task))
}
function createdWithFullAccess(t: Task) {
  return t.mobileCreatedMode === 'agent-full-access' && t.workflow?.codexMode === 'agent-full-access'
}
export function taskMode(t: Task, project: Project, limit: Limit) {
  if (t.role !== 'worker' || t.agent !== 'codex' || t.auto || t.teamTemplate || t.teamLog || t.steps ||
      t.scheduleId || t.github || t.pr || t.parent || !restricted(t.workflow) || !restricted(project.workflow)) return
  if (createdWithFullAccess(t) && limit === 'agent-full-access') return withinLimit(t, limit) ? limit : undefined
  const readOnly = [project.workflow?.codexMode, t.workflow?.codexMode, limit].includes('read-only')
  const cap = readOnly ? 'read-only' : 'workspace-write'
  if (withinLimit(t, cap)) return cap
}
