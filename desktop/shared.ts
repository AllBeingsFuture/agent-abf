export type Agent = { id: string; name: string; exe?: string; args?: string[] }
export type ProjectGroup = { id: string; name: string; projects: string[]; revision: number }
export type Workflow = {
  codexMode?: import('./permissions.js').CodexMode
  planner?: string
  executor?: string
  reviewer?: string
  model?: string
  plannerModel?: string
  reviewerModel?: string
  rules?: string
  plannerRules?: string
  workerRules?: string
  reviewerRules?: string
  baseBranch?: string
  setupCommand?: string
  autoReview?: boolean
  testCommand?: string
  autoCI?: boolean
  autoCILogs?: boolean
  autoFeedback?: boolean
  autoConflict?: boolean
  maxFixes?: number
}
export type Project = {
  githubIntake?: import('./githubIntakeTypes.js').IntakeOptions
  removed?: boolean; pinned?: boolean; hidden?: boolean; id: string; name: string; path: string; base: string; workflow?: Workflow
}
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
export type ReferenceList = { paths: string[]; truncated: boolean }
export type StoredImage = { id: string; preview: string }
export type Followup = { sender?: number; id: string; text: string; images?: StoredImage[] }
export type Message = {
  compact?: { summary: string; error?: string }; rewound?: { key: string; count: number }
  steered?: boolean; toolKind?: string; output?: string; images?: StoredImage[]; agent?: string
  role: 'user' | 'agent' | 'tool' | 'system'; text: string; key?: string
}
export type HistoryEntry = { key: string; title: string; updated?: number; imported?: boolean }
export type HistoryPreview = { key: string; token: string; title: string; messages: Message[]; clipped: boolean }
export type Choice = { id: string; name: string }
export type SessionControl = {
  key: string
  kind: 'mode' | 'reasoning' | 'model'
  value: string
  options: (Choice & { description?: string })[]
  legacy?: boolean
}
export type Approval = { id: string; title: string; detail: string; choices: Choice[]; fields?: import('./questions.js').QuestionField[] }
export type PlanStep = { title: string; brief: string; agent: string; after?: number; model?: string }
export type Contender = { agent: string; model?: string }
export type CommandRun = { status: 'running' | 'failed' | 'passed' | 'cancelled'; output: string; started: number; finished?: number }
export type CleanupRow = { id: string; status: 'ready' | 'skipped' | 'released'; reason?: string }
export type Pull = {
  url: string; number: number; state: string; checks: string; review: string
  ci?: 'passed' | 'pending' | 'failed' | 'none'
  failures?: string
  failedJob?: { runId: number; jobId: number }
  feedback?: string
  mergeable?: string
  mergeStateStatus?: string
  isDraft?: boolean
  headRefOid?: string
  checkedAt?: number
}
export type Task = {
  batch?: { id: string; group: string; head: string }
  mobilePending?: boolean
  steerTurn?: string
  rewindPoints?: { index: number; token: string }[]
  rewindPending?: string
  historyKey?: string
  scheduleId?: string
  scheduleMode?: string
  supportsResume?: boolean
  progress?: { content: string; status: 'pending' | 'in_progress' | 'completed'; priority: 'low' | 'medium' | 'high' }[]
  plans?: { id: string; entries?: Task['progress']; text?: string }[]
  agentNotices?: { title: string; description?: string; severity: 'warning' | 'info' | 'error' }[]
  suggestions?: string[]
  commands?: { name: string; description: string; hint?: string }[]
  forkOf?: { id: string; seq: number; index: number; head?: string }
  notifiedReady?: string
  github?: import('./githubTypes.js').GitHubSource
  legacyImport?: { sha?: string }
  startedAt?: number
  lastActivity?: number
  competition?: { base: string; winner?: string; comparing?: boolean }
  proposalBase?: string
  teamTemplate?: boolean
  auto?: { work?: string; verifying?: boolean }
  teamBase?: string
  coordinating?: boolean
  teamLog?: { from: number; to: number; text: string; time: number; key: string; status: 'queued' | 'sent' | 'cancelled' }[]
  workflow?: Workflow
  autoReviewId?: string
  reviewResult?: { issues: string[] }
  autoReviewRun?: boolean
  fixCount?: number
  setupRun?: CommandRun
  testRun?: CommandRun
  handledFeedback?: string[]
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
  prTracking?: 'linked' | 'watch'
  ignoredPull?: string
  archived?: boolean
  folded?: boolean
  pinned?: boolean
  origin?: string
  extra?: string
}
export type Notice = {
  id: string
  task: string
  at: number
  label: string
  kind: 'attention' | 'review' | 'ready' | 'closed' | 'done'
  pr?: number
  read?: boolean
}
export type State = {
  notices?: Notice[]; notifications?: boolean; schedules?: import('./schedules.js').Schedule[]
  lastSeq?: number; agents: Agent[]; projects: Project[]; projectGroups?: ProjectGroup[]; tasks: Task[]; gh: boolean
}
export type Probe = {
  name: string; version: string; auth: Choice[]
  load: boolean; images: boolean; history: boolean; steering: boolean; systemPrompt: boolean
}
export type Bridge = {
  onNotice: (f: (id: string) => void) => () => void
  onPreview: (f: (id: string, origin: string) => void) => () => void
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
  unverified?: boolean
  version?: string
  auth: 'in' | 'out' | 'external' | 'unknown'
  args?: string[]
}

export type DevServerState = {
  script?: { script: string; command: string }
  url?: string
  suggestion?: string
  starting?: boolean
  error?: string
}

export type Device = { platform: 'ios' | 'android'; serial: string; name: string }
export type DeviceList = { devices: Device[]; notes: string[] }
