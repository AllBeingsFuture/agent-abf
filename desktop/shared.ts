export type Agent = { id: string; name: string; exe?: string; args?: string[] }
export type Workflow = {
  codexMode?: import('./permissions.js').CodexMode
  planner?: string
  executor?: string
  reviewer?: string
  model?: string
  rules?: string
  autoReview?: boolean
  maxFixes?: number
}
export type Project = { pinned?: boolean; hidden?: boolean; id: string; name: string; path: string; base: string; workflow?: Workflow }
export type Phase =
  | 'queued'
  | 'running'
  | 'waiting'
  | 'paused'
  | 'failed'
  | 'review'
  | 'done'
  | 'plan'
  | 'team'
export type DraftImage = { preview: string; data: string }
export type StoredImage = { id: string; preview: string }
export type Followup = { sender?: number; id: string; text: string; images?: StoredImage[] }
export type Message = { images?: StoredImage[]; agent?: string; role: 'user' | 'agent' | 'tool' | 'system'; text: string; key?: string }
export type Choice = { id: string; name: string }
export type SessionControl = {
  key: string
  kind: 'mode' | 'reasoning' | 'model'
  value: string
  options: (Choice & { description?: string })[]
  legacy?: boolean
}
export type Approval = { id: string; title: string; detail: string; choices: Choice[] }
export type PlanStep = { title: string; brief: string; agent: string; after?: number }
export type Pull = { url: string; number: number; state: string; checks: string; review: string }
export type Task = {
  coordinating?: boolean
  teamLog?: { from: number; to: number; text: string; time: number; key: string; status: 'queued' | 'sent' | 'cancelled' }[]
  workflow?: Workflow
  autoReviewId?: string
  fixCount?: number
  id: string
  seq: number
  project: string
  title: string
  agent: string
  role: 'lead' | 'worker' | 'reviewer'
  phase: Phase
  messages: Message[]
  updated: number
  cwd: string
  base: string
  branch: string
  start: string
  pending: string
  pendingImages?: StoredImage[]
  followups?: Followup[]
  session?: string
  contextUsage?: { used: number; size: number }
  turnUsage?: { cacheHit?: number; tokensPerSecond?: number }
  model?: string
  models?: (Choice & { description?: string })[]
  controls?: SessionControl[]
  handoff?: string
  approvals: Approval[]
  parent?: string
  after?: string
  steps?: PlanStep[]
  manual?: boolean
  summary?: boolean
  error?: string
  pr?: Pull
  archived?: boolean
  folded?: boolean
  pinned?: boolean
  origin?: string
  extra?: string
}
export type State = { notifications?: boolean; schedules?: import('./schedules.js').Schedule[]; lastSeq?: number; agents: Agent[]; projects: Project[]; tasks: Task[]; gh: boolean }
export type Probe = { name: string; version: string; load: boolean; auth: Choice[] }
export type Bridge = {
  call: <T = any>(op: string, data?: any) => Promise<T>
  on: (f: (s: State) => void) => () => void
}
export const phases: Record<Phase, string> = {
  queued: '排队中',
  running: '进行中',
  waiting: '等待授权',
  paused: '已暂停',
  failed: '需处理',
  review: '待审查',
  done: '已完成',
  plan: '确认计划',
  team: '协作中',
}
export function lane(s: Phase) {
  return ['waiting', 'failed', 'paused', 'plan'].includes(s)
    ? 0
    : s === 'review'
      ? 2
      : s === 'done'
        ? 3
        : 1
}

export type LocalCli = {
  id: string
  name: string
  path: string
  version?: string
  auth: 'in' | 'out' | 'external' | 'unknown'
  args?: string[]
}
