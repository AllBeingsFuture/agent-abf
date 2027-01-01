export type Agent = { id: string; name: string }
export type CodexChannel = { id: string; name: string; baseUrl: string }
export type MemPalaceSettings = { enabled: boolean; autoSave: boolean }
export type MemoryScope = 'project' | 'chat' | 'global'
export function memoryScope(wing: string): MemoryScope {
  return wing === 'global' || wing === 'chat' ? wing : 'project'
}
export type MemoryEntry = {
  id: string; wing: string; room: string; content: string; source: string
  kind: 'note' | 'diary' | 'checkpoint' | 'file' | 'fact'
  created: number; updated: number; ended: number | null
}
export type MemoryPage = {
  rows: MemoryEntry[]; total: number; matches: number; rooms: string[]
  links: { a: string; b: string; label: string }[]
  indexed: number; semantic: boolean
}
export type LiveCompactSettings = { enabled: boolean; preset: 'latest' | 'paper-v1' | 'experimental' }
export const compactBudget = 2 * 1024 ** 3
export type LiveCompactStatus = { unavailable: string } | {
  archived: number; recalls: number; estimatedTokens: number; checkpoints: number; compactions: number; frozen: boolean
  rawBytes?: number; inlineBytes?: number
}
export type Workflow = {
  channel?: string
  // Claude's gateway uses the Messages API and a separate session store.
  claudeChannel?: 'magpie'
  // A nested member inherits an unset route. An empty string explicitly selects local Codex.
  workerChannel?: string
  codexMode?: import('./permissions.js').CodexMode
  planner?: string
  executor?: string
  baseBranch?: string
}
export function taskChannelId(task: Pick<Task, 'agent' | 'workflow'>, agent = task.agent) {
  if (agent === 'claude' && task.agent === 'claude') return task.workflow?.claudeChannel
  if (agent === 'codex') return task.workflow?.channel
}
export function workerChannelFor(task: Task, tasks: Task[]) {
  if (!task.agentPath && task.parent) return task.workflow?.workerChannel ?? task.workflow?.channel
  while (task.parent && task.workflow?.workerChannel == null) {
    const parent = tasks.find(t => t.id === task.parent)
    if (!parent) break
    task = parent
  }
  return task.workflow?.workerChannel
}

export type Project = {
  githubIntake?: import('./githubIntakeTypes.js').IntakeOptions
  hiddenBranches?: string[]
  removed?: boolean; pinned?: boolean; hidden?: boolean; id: string; name: string; path: string; base: string; workflow?: Workflow
}
export type Phase =
  | 'ready'
  | 'queued'
  | 'running'
  | 'waiting'
  | 'paused'
  | 'failed'
  | 'review'
  | 'done'
  | 'team'
export type DraftImage = { preview: string; data: string }
export type ReferenceList = { paths: string[]; truncated: boolean }
export type StoredImage = { id: string; preview: string }
export type UserMessage = { mobileLimit?: import('./mobile/access.js').Limit; quotes?: string[]; role: 'user'; text: string; images?: StoredImage[]; sentAt?: number }
export type TeamMessage = { sender: number; id: string; text: string; passive?: boolean; content?: string }
export type TeamReport = { from: number; senderPath?: string; text: string; status: 'queued' | 'sent' | 'cancelled'; failure?: boolean }
export type TurnTiming = { started: number; finished?: number; interrupted?: boolean }
export type ModelActivity = { kind: 'waiting' | 'reasoning' | 'reply' | 'work'; at: number }
export type QueuedMessage = UserMessage & { draftText?: string; remote?: boolean }
export type Message = {
  mobileLimit?: import('./mobile/access.js').Limit
  memorySaved?: { scope: MemoryScope; duplicate: boolean }
  draftText?: string // Cancelled desktop follow-up, never an instruction to replay.
  quotes?: string[]
  sentAt?: number
  turn?: TurnTiming
  compact?: { summary: string; error?: string }; rewound?: { key: string; count: number }
  toolKind?: string; output?: string; images?: StoredImage[]; agent?: string
  toolArgs?: Record<string, string>; toolCwd?: string; toolProgress?: string; exitCode?: number
  toolEdits?: { path: string; stats?: { added: number; removed: number } }[]
  role: 'user' | 'agent' | 'tool' | 'system'; text: string; key?: string
}
export type Choice = { id: string; name: string }
export type SessionControl = {
  key: string
  kind: 'mode' | 'reasoning' | 'model'
  value: string
  options: (Choice & { description?: string })[]
  legacy?: boolean
}
export type QuestionRequest = { id: string } & import('./questions.js').QuestionForm
export type CleanupRow = { id: string; status: 'ready' | 'skipped' | 'released'; reason?: string }
export type Pull = {
  url: string; number: number; state: string; checks: string; review: string
  ci?: 'passed' | 'pending' | 'failed' | 'none'
  failures?: string
  feedback?: string
  mergeable?: string
  mergeStateStatus?: string
  isDraft?: boolean
  headRefOid?: string
  checkedAt?: number
}
export type Task = {
  mobileCreatedMode?: import('./mobile/access.js').Limit
  rewindPoints?: { index: number; token: string }[]
  rewindPending?: string
  scheduleId?: string
  scheduleMode?: string
  supportsResume?: boolean
  progress?: { content: string; status: 'pending' | 'in_progress' | 'completed'; priority: 'low' | 'medium' | 'high' }[]
  plans?: { id: string; entries?: Task['progress']; text?: string }[]
  agentNotices?: { title: string; description?: string; severity: 'warning' | 'info' | 'error' }[]
  suggestions?: string[]
  commands?: { name: string; description: string; hint?: string }[]
  forkOf?: { id: string; seq: number; index: number; head?: string }
  github?: import('./githubTypes.js').GitHubSource
  auto?: boolean
  agentPath?: string
  // Parent history boundary for a full fork, and its source session until first connection.
  agentFork?: { end: number; session?: string }
  agentRole?: { name: string; instructions?: string }
  spawnSettings?: { model?: string; effort?: string }
  teamBase?: string
  teamRoot?: string
  sharedWorkspace?: boolean
  teamStatus?: 'closed' | 'interrupted'
  // Shared only by turns interrupted together. Never restart these on launch.
  teamPause?: { id: string; unread?: number[]; needsAssignment?: boolean }
  teamLog?: { from: number; to: number; text: string; time: number; key: string; status: 'queued' | 'sent' | 'cancelled' }[]
  teamReports?: TeamReport[]
  workflow?: Workflow
  id: string
  seq: number
  project: string
  title: string
  agent: string
  role: 'lead' | 'worker'
  phase: Phase
  messages: Message[]
  updated: number
  cwd: string
  base: string
  branch: string
  checkoutPending?: boolean
  start: string
  pending: string
  pendingImages?: StoredImage[]
  outbox?: QueuedMessage[]
  teamInbox?: TeamMessage[]
  // Removed from the inbox while the current prompt owns delivery.
  pendingTeamMessages?: TeamMessage[]
  session?: string
  claudeMode?: import('./permissions.js').ClaudeMode
  compactSessions?: string[]
  sessionPolicyVersion?: number
  contextUsage?: { used: number; size: number }
  liveCompact?: LiveCompactStatus
  turnUsage?: { cacheHit?: number; tokensPerSecond?: number }
  model?: string
  models?: (Choice & { description?: string })[]
  controls?: SessionControl[]
  forkContext?: string
  questions: QuestionRequest[]
  parent?: string
  // Older worktrees can still be referenced by another task. Keep cleanup conservative.
  after?: string
  summary?: boolean
  error?: string
  pr?: Pull
  prTracking?: 'watch'
  ignoredPull?: string
  archived?: boolean
  folded?: boolean
  archivedAt?: number
  pinned?: boolean
}
export const archiveDays = [1, 7, 15, 30] as const
export type Snapshot<T> = { revision: string; data: T; checksum: string }
export type ResourceState<T> = {
  automatic?: boolean
  current?: Snapshot<T>
  previous?: Snapshot<T>
  checkedAt?: number
  result?: 'updated' | 'current' | 'failed' | 'incompatible' | 'recovered'
}

export type EnhancementResources = {
  updated: string
  models: Record<string, 'verify' | 'compatibility'>
}

export type ScheduleRun = {
  at: number; task?: string; note?: string; manual?: boolean; continued?: boolean; phase?: Phase
  round?: number; checking?: boolean; exitCode?: number
}
export type ScheduleLoop = {
  intervalMinutes: number; maxRuns?: number; stopWhen?: string
  stallLimit?: number; checkCommand?: string
}
export type Schedule = {
  id: string
  title: string
  project: string
  agent: string
  auto?: boolean
  // Older schedules can be pinned to the channel configured when they were created.
  channel?: string
  text: string
  time: string
  day: number // -1 daily, -2 weekdays, -3 chosen days, 0-6 day of week in the selected time zone
  weekdays?: number[]
  enabled: boolean
  loop?: ScheduleLoop
  // Standalone manual runs can replace the most recent history entry while paused.
  loopRuns?: number
  loopFinishedAt?: number
  stalled?: number
  lastResult?: string
  pauseReason?: string
  // An enabled loop has no due time while its current round is in progress.
  next: number
  zone: string
  fixedZone?: boolean
  continueLast?: boolean
  readOnly?: boolean
  history: ScheduleRun[]
  lastTask?: string
}

export type State = {
  codexChannels?: CodexChannel[]
  enhancementUpdates?: ResourceState<EnhancementResources>
  modelEnhancement?: import('./modelEnhancement.js').ModelEnhancement
  chatModelDefaults?: Record<string, string>
  reasoningDefaults?: Record<string, Pick<SessionControl, 'key' | 'value'>[]>
  notifications?: { enabled: boolean; sound: boolean }
  liveCompact?: LiveCompactSettings
  memPalace?: MemPalaceSettings
  archiveRetention?: { days: typeof archiveDays[number]; enabledAt: number }
  schedules?: Schedule[]
  lastSeq?: number; agents: Agent[]; projects: Project[]; tasks: Task[]; gh: boolean
}

export function archiveExpiry(t: Task, policy: State['archiveRetention']) {
  if (!policy || !archiveDays.includes(policy.days) || (!t.archived && !t.folded)) return
  // Give existing archives a full retention period when the user opts in.
  return Math.max(t.archivedAt ?? policy.enabledAt, policy.enabledAt) + policy.days * 86400000
}

export function archivedBranches(project: Project, tasks: Task[]) {
  const hidden = new Set(project.hiddenBranches)
  const visible = new Set([project.base])
  for (const t of tasks) {
    if (t.project !== project.id || !t.branch) continue
    if (t.archived || t.folded) hidden.add(t.branch)
    else visible.add(t.branch)
  }
  for (const name of visible) hidden.delete(name)
  return hidden
}

export type Probe = {
  version: string
  load: boolean; images: boolean; systemPrompt: boolean
}
export type Bridge = {
  mobileAvailable?: boolean
  getPathForFile: (file: File) => string
  platform: string
  onSpeech: (f: (id: string, pcm: Uint8Array) => void) => () => void
  onPreview: (f: (id: string, origin: string) => void) => () => void
  call: <T = any>(op: string, data?: any) => Promise<T>
  on: (f: (s: State) => void) => () => void
}
export const phases: Record<Phase, string> = {
  ready: '待输入',
  queued: '排队中',
  running: '进行中',
  waiting: '等待回答',
  paused: '已暂停',
  failed: '需处理',
  review: '待验收',
  done: '已完成',
  team: '协作中',
}
export type LocalCli = {
  id: string
  name: string
  path: string
  unverified?: boolean
  version?: string
  auth: 'in' | 'out' | 'external' | 'unknown'
}

export type DevServerState = {
  script?: { script: string; command: string }
  url?: string
  starting?: boolean
  error?: string
}

export function validateQuotes(quotes?: string[]) {
  if (quotes === undefined) return
  if (!Array.isArray(quotes) || quotes.length > 20 ||
      quotes.some(q => typeof q !== 'string' || !q.trim()) ||
      quotes.reduce((total, q) => total + q.length, 0) > 64000)
    throw Error('每条消息最多添加 20 条非空注释，合计不超过 64000 字。')
}
