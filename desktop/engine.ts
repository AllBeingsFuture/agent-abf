import { withinLimit, type Limit } from './mobile/access.js'
import { resolveWorker, roleInstructions } from './agentRoles.js'
import { agentCompletion, AgentWaits, dispatchAgentTool } from './codexAgents.js'
import { collaborationPolicy, forkAssignment, withQuotes, autoPrompt, parallelPrompt, planPrompt, prompts, reportPrompt, sessionPolicyVersion, teamMessage, verificationPrompt, workerPolicy, workerProviders, worktreePolicy } from './prompts.js'
import { enhancementInstructions, updateEnhancement } from './modelEnhancement.js'
import { PromptBudget } from './promptContext.js'
import { MemPalace } from './memPalace.js'
import { ResourceUpdater } from './resourceUpdates.js'
import { enhancementSource } from './enhancementResources.js'
import { projectGroup } from './projectGroups.js'
import { questionForm, validateAnswer, type AnswerResult } from './questions.js'
import { AgentActivity, updateToolEdits } from './activity.js'
import { Timeline, rewindable, uncertainRewind, readRewind } from './rewind.js'
import { sidechat, closeSidechat, closeSidechats, activeSidechat } from './sidechat.js'
import { devserver, closeDevServer, closeDevServers, activeDevServer } from './devserver.js'
import { canWakeWorker, chatMode, defaultTaskMode, initialCodexMode, isClaudeMode, isCodexMode, readMode, readOnlyTeam, supportsModeSwitch, withinCodexMode, type CodexMode } from './permissions.js'
import { roster, teamPrompt, outgoing, parsePlan, validateSteps, assignment, boundedReport, teamResults } from './team.js'
import { Attachments } from './attachments.js'
import { Drafts } from './drafts.js'
import { agentConversation, forkOptions, forkSession, recentConversation } from './forks.js'
import { automationOptions, routeFeedback, WorkspaceCommands } from './automation.js'
import type { PreviewAgent } from './previewAgent.js'
import { files } from './files.js'
import { archivedWorkspaces } from './archive.js'
import { extensions } from './extensions.js'
import { issues } from './issues.js'
import { github, prepareGitHubTask } from './github.js'
import { githubIntake } from './githubIntake.js'
import { githubRepos } from './githubRepos.js'
import { githubWrite } from './githubWrite.js'
import { editSchedule, runSchedule, scheduleChannel } from './schedules.js'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { CodexChannels } from './channels.js'
import { randomUUID } from 'node:crypto'
import { delimiter, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, existsSync, lstatSync, readFileSync } from 'node:fs'
import { Link, macPath, deadline, isSlashCommand, ToolInterruption } from './acp.js'
import { cleanupCompact, compactHome, compactSettings, compactStatus, compactTitle, freezeCompact } from './liveCompact.js'
import { cliPath, CodexAgentLimits, codexPreferences, discover } from './discovery.js'
import { project, workspace, pull, localBranches, localHead } from './git.js'
import { archiveDays, archiveExpiry, archivedBranches, validateQuotes, workerChannelFor } from './shared.js'
import type { Workflow, State, Task, Phase, Project, Message, TeamMessage, TeamReport, UserMessage, QueuedMessage, PlanStep } from './shared.js'

export { parsePlan } from './team.js'
const message = (e: any) => String(e?.message || e).slice(0, 1200)
const active = (p: Phase) => ['running', 'waiting', 'queued'].includes(p)
// A follow-up can be queued while the interrupted turn is still unwinding.
const interruptible = (t: Task) => active(t.phase) || t.phase === 'team' ||
  !!(t.agentPath && t.phase === 'review' && t.teamInbox?.some(m => !m.passive))
const independentTask = (t: Task) => !t.parent && !t.scheduleId
// ACP requires an absolute launch directory. Never make the home folder or app data a writable chat root.
const chatLaunchDir = process.platform === 'darwin' ? '/var/empty' : tmpdir()
const emptyTaskTitle = (seq: number) => '新任务 ' + seq

// Worktree paths and branch prefixes do not identify the project.
function isAbfSource(cwd: string) {
  if (!cwd || !existsSync(join(cwd, 'desktop/prompts.ts'))) return false
  try {
    const file = join(cwd, 'package.json')
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > 512 * 1024) return false
    const pkg = JSON.parse(readFileSync(file, 'utf8'))
    return pkg?.name === 'abf' && pkg.productName === 'abf'
  } catch { return false }
}

type Submission = { item: UserMessage; draftVersion?: string }
type LivePrompt = {
  link: Link
  sending?: Promise<Error | undefined>
  reports?: TeamReport[]
  steeringItem?: string
  steeringReports?: Set<TeamReport>
}
type SentContext = { policy: string; memories: Set<string>; reports: WeakSet<TeamReport> }
export class Engine {
  db: DatabaseSync
  private channels: CodexChannels
  private attachments: Attachments
  private drafts: Drafts
  private commands = new WorkspaceCommands()
  state: State
  readonly memPalace: MemPalace
  readonly enhancementUpdates = new ResourceUpdater(enhancementSource,
    () => this.state.enhancementUpdates ?? {},
    enhancementUpdates => {
      // Publish only after SQLite accepts both slots in the same state write.
      this.writeState({ ...this.state, enhancementUpdates })
      this.state.enhancementUpdates = enhancementUpdates
      this.emit(this.state)
    },
    () => this.state.modelEnhancement?.enabled === true)
  links = new Map<string, Link>()
  private waits = new AgentWaits()
  // A native snapshot is valid only while the spawning tool holds its source turn.
  private pendingForks = new Map<string, { source: string; done: () => void }>()
  private reportsInPrompt = new WeakSet<TeamReport>()
  private livePrompts = new Map<string, LivePrompt>()
  private replyIds = new WeakMap<Link, string | undefined>()
  private timelines = new WeakMap<Link, Timeline>()
  private sentContext = new WeakMap<Link, SentContext>()
  jobs = new Set<string>()
  private compactCleanup?: Promise<void>
  private readonly agentLimits = new CodexAgentLimits()
  private workerOverride?: number
  private get maxWorkers(): number { return this.workerOverride ?? this.agentLimits.current.maxWorkers ?? 3 }
  private set maxWorkers(value: number | undefined) { this.workerOverride = value }
  private questions = new Map<string, (answer: AnswerResult) => void>()
  timer?: NodeJS.Timeout
  quitting = false
  busy = new Set<string>()
  cleaning = new Set<string>()
  logins = new Set<ReturnType<typeof spawn>>()
  scan?: ReturnType<typeof discover>
  probes = new Set<Link>()
  constructor(
    public dir: string,
    public root: string,
    public host: string,
    public emit: (s: State) => void,
    private preview?: PreviewAgent,
    private onComplete?: (task: Task, sound: boolean) => void,
  ) {
    this.db = new DatabaseSync(join(dir, 'relay.db'))
    this.channels = new CodexChannels(this.db)
    this.attachments = new Attachments(this.db)
    this.drafts = new Drafts(this.db, this.attachments)
    this.db.exec(
      'PRAGMA journal_mode=WAL;CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, data TEXT)',
    )
    this.db.exec('CREATE TABLE IF NOT EXISTS rewind_history(task TEXT, id TEXT, at INTEGER, body TEXT, PRIMARY KEY(task,id))')
    this.db.exec('CREATE TABLE IF NOT EXISTS compact_cleanup(home TEXT, session TEXT, PRIMARY KEY(home,session))')
    // Session deletion can roll back. Keep schema creation outside that transaction.
    this.db.exec('CREATE TABLE IF NOT EXISTS sidechat (id INTEGER PRIMARY KEY, task TEXT, data TEXT);' +
      'CREATE INDEX IF NOT EXISTS sidechat_task ON sidechat(task)')
    const row = this.db.prepare('SELECT data FROM state WHERE id=1').get()
    const agents = [{ id: 'codex', name: 'Codex' }, { id: 'claude', name: 'Claude Code' }]
    this.state = row ? JSON.parse(row.data as string) : { agents, projects: [], tasks: [], gh: false }
    this.state.memPalace ??= { enabled: true, autoSave: false }
    this.memPalace = new MemPalace(this.db, join(root, 'build', 'memory-model'), () => this.state.memPalace)
    this.state.agents = agents
    this.state.codexChannels = this.channels.list()
    const supported = (id: string) => agents.some(a => a.id === id)
    for (const schedule of this.state.schedules ?? []) {
      if (!supported(schedule.agent)) { schedule.enabled = false; schedule.next = 0 }
    }
    this.state.gh = macPath()
      .split(delimiter)
      .some((p) => existsSync(join(p, process.platform === 'win32' ? 'gh.exe' : 'gh')))
    for (const p of this.state.projects) {
      if (p.workflow?.executor && !supported(p.workflow.executor)) {
        delete p.workflow.executor
        delete p.workflow.model
      }
      if (p.workflow?.planner && !supported(p.workflow.planner)) {
        delete p.workflow.planner
        delete p.workflow.plannerModel
      }
    }
    for (const t of this.state.tasks) {
      // Older sidebar archives only hid the task. Keep their original retention clock.
      if (t.folded) t.archived = true
      delete t.folded
      // Detach legacy chat folders without moving or deleting any of their files.
      if (t.project === 'chat') t.cwd = ''
      t.questions = []
      if (t.phase !== 'plan' && !(t.phase === 'ready' && t.teamTemplate)) delete t.steps
      for (const key of ['setupRun', 'testRun'] as const) {
        const run = t[key]
        if (run) t[key] = run.status === 'failed' ? { status: 'failed', output: run.output } : { status: run.status }
      }
      delete t.rewindPoints
      if (t.rewindPending) uncertainRewind(t)
      delete t.suggestions
      delete t.agentNotices
      delete t.liveCompact
      this.interrupt(t)
    }
    this.enhancementUpdates.recover()
    this.db.exec('DROP TABLE IF EXISTS usage_daily')
    this.save()
  }
  private writeState(state: State) {
    this.db.prepare('INSERT OR REPLACE INTO state VALUES (1,?)').run(JSON.stringify(state))
  }
  save() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.writeState(this.state)
    this.emit(this.state)
  }
  notify() {
    if (!this.timer) this.timer = setTimeout(() => this.save(), 75)
  }
  agent(id: string) {
    const a = this.state.agents.find((x) => x.id === id)
    if (!a) throw Error('未找到 Agent')
    return a
  }
  task(id: string) {
    const t = this.state.tasks.find((x) => x.id === id)
    if (!t) throw Error('未找到任务')
    return t
  }
  project(id: string): State['projects'][number] {
    if (id === 'chat') return { id, name: '独立聊天', path: '', base: '' }
    const p = this.state.projects.find((x) => x.id === id)
    if (!p) throw Error('请先选择项目')
    return p
  }
  private canUpgrade(p: Project) {
    return !p.base && !this.state.tasks.some(t => t.project === p.id &&
      (active(t.phase) || t.phase === 'team' || this.jobs.has(t.id) || this.busy.has(t.id)))
  }
  // A saved folder may have become a repository since it was first opened.
  // Keep its identity, settings and existing task workspaces intact.
  private async detectGit(p: Project) {
    if (p.base || p.removed || p.id === 'chat') return
    const detected = await project(p.path)
    if (this.quitting || p.removed || p.base) return
    if (detected.path !== p.path) throw Error('项目路径已变化，请重新打开仓库根目录。')
    if (!detected.base) throw Error('当前目录未检测到 Git 仓库，请打开仓库根目录。')
    if (!this.canUpgrade(p)) throw Error('已检测到 Git 仓库，请等当前项目的任务结束后重新检测。')
    p.base = detected.base
    this.save()
  }
  async detectRepositories() {
    for (const p of this.state.projects) {
      if (this.quitting) break
      if (p.removed || p.hidden || p.base || !existsSync(join(p.path, '.git'))) continue
      // The GitHub page can retry and present errors for the selected folder.
      await this.detectGit(p).catch(() => {})
    }
  }
  private workflow(value: Workflow = {}, defaults: Workflow = {}): Workflow {
    const { codexMode, channel, workerChannel, planner, executor, rules, plannerRules, workerRules,
      baseBranch, maxFixes = 1 } = { ...defaults, ...value }
    if (codexMode !== undefined && !isCodexMode(codexMode)) throw Error('Codex 权限模式无效。')
    if (planner) this.agent(planner)
    if (executor && !(executor === 'gemini' && defaults.executor === executor)) this.agent(executor)
    const model = value.model ?? (defaults.executor === executor ? defaults.model : undefined)
    const plannerModel = value.plannerModel ?? (defaults.planner === planner ? defaults.plannerModel : undefined)
    if (!Number.isInteger(maxFixes) || maxFixes < 0 || maxFixes > 3)
      throw Error('自动修复次数必须为 0 到 3。')
    if ([rules, plannerRules, workerRules].some(v =>
      v != null && (typeof v !== 'string' || v.length > 12000)))
      throw Error('每组规则最多 12000 个字符。')
    if ([model, plannerModel].some(v => v != null && (typeof v !== 'string' || v.length > 512)))
      throw Error('模型名称无效。')
    if (baseBranch != null && (typeof baseBranch !== 'string' || baseBranch.length > 1024))
      throw Error('请选择有效的本地分支。')
    return {
      codexMode,
      channel,
      workerChannel,
      planner: planner || undefined,
      executor: executor || undefined,
      rules: rules?.trim() || undefined,
      plannerRules: plannerRules?.trim() || undefined,
      workerRules: workerRules?.trim() || undefined,
      baseBranch: baseBranch || undefined,
      model: model?.trim() || undefined,
      plannerModel: plannerModel?.trim() || undefined,
      ...automationOptions({ ...defaults, ...value }),
      maxFixes,
    }
  }
  create(
    project: string,
    agent: string,
    title: string,
    text: string,
    role: Task['role'] = 'worker',
    workflow?: Workflow,
    agentPath?: string,
    batch?: Task[],
  ) {
    const owner = this.project(project)
    if (!(agentPath && agent === 'gemini')) this.agent(agent)
    const seq = (batch?.at(-1)?.seq ?? this.state.lastSeq ?? this.state.tasks[0]?.seq ?? 0) + 1
    const t: Task = {
      id: randomUUID(),
      archived: owner.removed || undefined,
      archivedAt: owner.removed ? Date.now() : undefined,
      seq,
      agentPath,
      project,
      agent,
      title: title.trim().slice(0, 100) || text.slice(0, 40) || emptyTaskTitle(seq),
      role,
      workflow,
      model: role === 'lead' ? workflow?.plannerModel
        : !workflow?.executor || workflow.executor === agent ? workflow?.model : undefined,
      phase: text ? (owner.removed ? 'paused' : 'queued') : 'ready',
      pending: text,
      updated: Date.now(),
      messages: text ? [{ role: 'user', text }] : [],
      questions: [],
      cwd: '',
      branch: '',
      base: '',
      start: '',
    }
    if (batch) batch.push(t)
    else {
      this.state.lastSeq = t.seq
      this.state.tasks.unshift(t)
    }
    return t
  }
  codexChannel(t: Task) {
    return t.workflow?.channel ? this.channels.get(t.workflow.channel) : undefined
  }
  private sessionInstructions(t: Task) {
    const policy = t.agentPath ? collaborationPolicy(t.agentPath) : t.auto && prompts.autoPolicy
    const roles = t.agentPath && roleInstructions(t, this.state)
    if (t.project === 'chat') return [prompts.chat, roles, policy].filter(Boolean).join('\n\n')
    const roleRules = t.role === 'lead' ? t.workflow?.plannerRules : t.workflow?.workerRules
    return [
      t.workflow?.rules && prompts.projectRules + t.workflow.rules,
      t.auto && !t.parent && t.workflow?.plannerRules && prompts.roleRules + t.workflow.plannerRules,
      roleRules && prompts.roleRules + roleRules,
      roles,
      policy,
      t.scheduleId && t.workflow?.codexMode === 'read-only' &&
        prompts.scheduled,
      t.role === 'worker' ? workerPolicy : prompts.host,
      isAbfSource(t.cwd) && prompts.abfDevelopment,
      t.sharedWorkspace && prompts.sharedWorker,
      t.role === 'worker' && !t.sharedWorkspace && t.branch && t.base && !t.scheduleId && !t.github?.sha &&
        t.workflow?.codexMode !== 'read-only' && initialCodexMode(t) !== 'read-only' && worktreePolicy(t.branch, t.base),
    ].filter(Boolean).join('\n\n')
  }
  hasLiveSession(t: Task) {
    const link = this.links.get(t.id)
    return !!link && !!link.session && link.session === t.session && !link.closed && !link.conn.signal.aborted
  }
  private unloadedWorker(t: Task) {
    return !!t.parent && !!t.agentPath && t.phase === 'review' && !this.hasLiveSession(t) && !interruptible(t)
  }
  private reserveWorkerSlot(t: Task) {
    // Jobs reserve a slot before checkout. A control-only connection publishes
    // its link before init. Count each worker once across both stages.
    const occupied = roster(this.state, t).filter(c => {
      if (!c.parent || c.id === t.id) return false
      const link = this.links.get(c.id)
      return this.jobs.has(c.id) || (link && !link.closed && !link.conn.signal.aborted)
    })
    const needed = occupied.length + 1 - this.maxWorkers
    if (needed <= 0) return true
    // A queued turn and its inbox already live on the task. After a limit
    // reduction its previous session must not block other queued residents.
    const idle = occupied.filter(c => this.hasLiveSession(c) && !this.jobs.has(c.id) && !this.busy.has(c.id) &&
      (c.phase === 'queued' || (!active(c.phase) && !c.teamInbox?.some(m => !m.passive))))
      .sort((a, b) => Number(a.phase === 'queued') - Number(b.phase === 'queued') || a.updated - b.updated)
    if (idle.length < needed) return false
    // A limit reduction can require several evictions. Keep the paths and
    // saved sessions so follow-ups can reload the same workers.
    for (const c of idle.slice(0, needed)) this.release(c.id)
    return true
  }
  private async confirmCodexMode(t: Task, link: Link, mode: CodexMode, advertised = false) {
    if (t.agent !== 'codex' || (mode !== 'read-only' && !(t.agentPath && t.parent))) return
    const current = () => t.controls?.find(c => c.kind === 'mode')
    const control = current()
    // Old adapters can honor INITIAL_AGENT_MODE without exposing controls. A fork
    // may inherit a different mode, so it always needs explicit confirmation.
    if (!control && !advertised && !link.forked) return
    // Do not broaden a session that resumed with fewer permissions. Native
    // forks still require the exact requested mode (or a read-only alias).
    const allowed = control && withinCodexMode(control.value, mode)
    if (allowed && (!link.forked || mode === 'read-only')) return
    const expected = control && mode === 'read-only' ? readMode(control) : mode
    try {
      if (control && expected && !allowed) Object.assign(t, await link.setControl(control, expected))
      if (!expected || current()?.value !== expected)
        throw Error(t.parent ? '无法确认 Codex 子任务权限。' : '无法确认 Codex 会话权限。')
    } catch (error) {
      if (link.forked) t.session = undefined
      t.controls = t.controls?.filter(c => c.kind !== 'mode')
      this.release(t.id)
      throw error
    }
  }
  private async setPermission(t: Task, link: Link, value: string) {
    const mode = t.controls?.find(c => c.kind === 'mode')
    const expected = mode && value === 'read-only' ? readMode(mode) ?? value : value
    if (!mode?.options.some(o => o.id === expected)) throw Error('此权限模式已不可用。')
    if (mode.value !== expected) Object.assign(t, await link.setControl(mode, expected))
    if (!t.controls?.some(c => c.kind === 'mode' && c.value === expected))
      throw Error((t.agent === 'claude' ? 'Claude' : 'Codex') + ' 未确认权限切换，请检查当前权限。')
  }
  async connect(t: Task, configuring: boolean | 'switchMode' = false) {
    if ((t.agentPath || t.auto) && (configuring || !t.parent)) {
      await this.agentLimits.refresh()
      if (this.quitting || t.archived || (!configuring && !active(t.phase))) throw Error('已取消')
    }
    const requestedMode = t.parent && t.agent === 'codex' && readOnlyTeam(this.task(t.teamRoot ?? t.parent))
      ? 'read-only' : initialCodexMode(t)
    const old = this.links.get(t.id)
    if (old?.session && !old.closed && !old.conn.signal.aborted) {
      await this.confirmCodexMode(t, old, requestedMode)
      return old
    }
    old?.close()
    // Established abf teams and explicitly confirmed plans keep their own protocol.
    // Select the runtime before session/new, including connections made to configure a blank task.
    if (t.auto && !t.manual && !t.parent && !t.teamLog && !t.steps) t.agentPath = '/root'
    if (t.agentPath && t.parent && !this.jobs.has(t.id) && !this.reserveWorkerSlot(t))
      throw Error('子助手并发名额不足。')
    const activity = new AgentActivity(t)
    delete t.rewindPoints
    const timeline = rewindable(t) ? new Timeline(t) : undefined
    let lastCompactRead = 0
    const cwd = t.project === 'chat' ? chatLaunchDir : t.cwd
    const link = new Link(
      t.agentPath && t.agent === 'gemini' ? { id: 'gemini', name: 'Gemini CLI' } : this.agent(t.agent),
      cwd,
      this.root,
      this.host,
      {
        cursors: !!timeline,
        team: t.agentPath ? async (name, args, signal) => {
          await this.agentLimits.refresh()
          if (signal.aborted || this.links.get(t.id) !== link || this.quitting || t.archived || t.phase !== 'running' || !this.jobs.has(t.id))
            throw Error('Inactive team session.')
          return this.collaborate(t, name, args, signal)
        } : undefined,
        turnInstructions: model => enhancementInstructions(this.state, t.agent, model),
        update: (u) => {
          if (this.links.get(t.id) !== link) return
          if (u.sessionUpdate === 'session_rewound' || u.sessionUpdate === 'compaction_update') {
            const context = this.sentContext.get(link)
            if (context) this.sentContext.set(link, { policy: context.policy, memories: new Set(), reports: new WeakSet() })
          }
          if (link.compact?.home && link.session && Date.now() - lastCompactRead > 1000 &&
              (u.sessionUpdate === 'usage_update' || u.sessionUpdate === 'compaction_update' ||
                (u.sessionUpdate === 'tool_call_update' && u.status === 'completed'))) {
            t.liveCompact = compactStatus(link.compact, link.session)
            lastCompactRead = Date.now()
          }
          if (u.sessionUpdate === 'cursor_update') {
            timeline?.cursor(u)
            this.notify()
            return
          }
          if (u.sessionUpdate === 'session_rewound' && timeline) {
            try {
              // A provider may rewind on its own. During a local request,
              // however, only the exact confirmed position may trim history.
              if (t.session !== link.session || (t.rewindPending && t.rewindPending !== u.cursorId))
                throw Error('回退位置不匹配。')
              timeline.apply(u.cursorId, this.db)
              if (t.rewindPending === u.cursorId) delete t.rewindPending
              this.replyIds.delete(link)
            } catch {
              this.interrupt(t)
              this.release(t.id)
              uncertainRewind(t)
            }
            this.save()
            return
          }
          if (u.sessionUpdate === 'available_commands_update') {
            const seen = new Set<string>()
            t.commands = u.availableCommands.flatMap(c => {
              const name = c.name.replace(/^\//, '')
              if (!/^[\p{L}\p{N}_.:-]{1,100}$/u.test(name) || seen.has(name)) return []
              seen.add(name)
              return [{ name, description: c.description.slice(0, 300), hint: c.input?.hint.slice(0, 150) }]
            }).slice(0, 100)
            this.notify()
            return
          }
          if (u.sessionUpdate === 'config_option_update') {
            Object.assign(t, link.configure(u.configOptions))
            this.notify()
            return
          }
          if (u.sessionUpdate === 'current_mode_update') {
            const mode = t.controls?.find((c) => c.kind === 'mode')
            if (mode) mode.value = u.currentModeId
            this.notify()
            return
          }
          if (activity.update(u)) {
            if (u.sessionUpdate === 'compaction_update' || u.sessionUpdate === 'compaction_summary_chunk')
              timeline?.entity('compaction', u.compactionId, activity.compaction(u.compactionId))
            this.notify()
            return
          }
          if (!active(t.phase)) return
          if (u.sessionUpdate === 'usage_update') {
            t.contextUsage = { used: u.used, size: u.size }
          } else if (u.sessionUpdate === 'user_message_chunk' && u.content.type === 'text') {
            const user = t.messages.findLast(m => m.role === 'user')
            if (user?.text === t.pending && user.text && u.content.text.endsWith(user.text))
              timeline?.entity('user_message', u.messageId, user)
          } else if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text') {
            const text = this.preview?.chunk(t.id, u.content.text) ?? u.content.text
            if (!text) return
            const last = t.messages.at(-1)
            const prior = this.replyIds.get(link)
            if (last?.role === 'agent' && this.replyIds.has(link) && (!u.messageId || !prior || u.messageId === prior)) {
              last.text += text
              if (u.messageId) this.replyIds.set(link, u.messageId)
            } else {
              t.messages.push({ role: 'agent', agent: t.agent, text })
              this.replyIds.set(link, u.messageId ?? undefined)
            }
            timeline?.entity('agent_message', u.messageId, t.messages.at(-1))
          } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
            const key = u.toolCallId
            const old = t.messages.findLast(m => m.role === 'tool' && m.key === key)
            const message: Task['messages'][number] = old ?? { key, role: 'tool', text: '' }
            const split = message.text.lastIndexOf(' · ')
            const title = u.title && t.agent === 'codex' && link.compact?.home
              ? compactTitle(this.host, link.compact.home, link.session, u.title)
              : u.title || message.text.slice(0, split) || '工具'
            const status = u.status
              ? { failed: '失败', completed: '完成', pending: '准备中', in_progress: '执行中' }[u.status]
              : split < 0 ? '准备中' : message.text.slice(split + 3)
            const clip = (text: string) => text.length > 8192 ? text.slice(0, 8192) + '\n…（已截断）' : text
            message.text = clip(title) + ' · ' + status
            message.toolKind = u.kind ?? message.toolKind
            if (message.toolKind === 'edit') updateToolEdits(message, u)
            const output = u.content?.flatMap(c =>
              c.type === 'content' && c.content.type === 'text' ? [c.content.text] : []
            ).join('\n')
            if (output) message.output = clip(output)
            if (!old) t.messages.push(message)
            timeline?.entity('tool_call', u.toolCallId, message)
          }
          this.notify()
        },
        question: async (request, signal) => {
          if (this.quitting || !active(t.phase) || this.links.get(t.id) !== link || signal.aborted || t.questions.length >= 12)
            return { action: 'cancel' }
          let form
          try { form = questionForm(request) }
          catch (e) {
            t.messages.push({ role: 'system', text: message(e) })
            this.notify()
            return { action: 'decline' }
          }
          const id = randomUUID()
          t.questions.push({ ...form, id })
          t.phase = 'waiting'
          return new Promise<AnswerResult>(resolve => {
            const abort = () => {
              if (!this.questions.has(id)) return
              this.finishQuestion(t, id, { action: 'cancel' })
              if (!this.quitting) this.save()
            }
            this.questions.set(id, value => {
              signal.removeEventListener('abort', abort)
              resolve(value)
            })
            signal.addEventListener('abort', abort, { once: true })
            this.save()
          })
        },
      },
      requestedMode,
      this.state.liveCompact,
      t.agent === 'codex' ? this.codexChannel(t) : undefined,
      t.id,
    )
    this.links.set(t.id, link)
    if (timeline) {
      this.timelines.set(link, timeline)
      link.conn.signal.addEventListener('abort', () => {
        if (this.links.get(t.id) !== link || !t.rewindPoints?.length) return
        delete t.rewindPoints
        if (!this.quitting) this.notify()
      }, { once: true })
    }
    await link.init()
    if ((!configuring && !active(t.phase)) || this.quitting) throw Error('已取消')
    if (t.agentPath && t.session && !link.load) {
      // Some third-party ACP providers do not implement session/load.
      t.forkContext = agentConversation(t, this.state.tasks, t.messages.length - 1)
      t.session = undefined
    }
    const requested = t.spawnSettings
    const wanted = requested?.model ?? t.model
    // Claude can leave full access during a turn (for example, when entering
    // plan mode). Never reinstate a stale full-access choice on reconnect.
    if (t.session && t.claudeMode === 'bypassPermissions') {
      const last = t.controls?.find(c => c.kind === 'mode')?.value
      t.claudeMode = isClaudeMode(last) ? last : undefined
    }
    const newChat = !t.session && !t.controls && independentTask(t)
    const efforts = newChat ? this.state.reasoningDefaults?.[t.agent]
      : t.controls?.filter(c => c.kind === 'reasoning')
    const instructions = this.sessionInstructions(t)
    const fork = this.pendingForks.get(t.id)
    const info = await link.start(cwd, t.session, instructions, t.sessionPolicyVersion !== sessionPolicyVersion,
      fork?.source).finally(() => fork?.done())
    const policy = link.compact?.server ? instructions + '\n\n' + prompts.liveCompact : instructions
    this.sentContext.set(link, { policy, memories: new Set(), reports: new WeakSet() })
    Object.assign(t, info)
    t.liveCompact = link.compact && compactStatus(link.compact, link.session)
    const archiveId = link.compact?.claude?.id ?? link.session
    if (link.compact?.home && archiveId && !t.compactSessions?.includes(archiveId))
      (t.compactSessions ??= []).push(archiveId)
    t.supportsResume = link.load
    const offered = (id?: string) => info.models.find(m => m.id === id)?.id
    let model = offered(wanted)
    if (!wanted && newChat && info.models.length) {
      model = offered(this.state.chatModelDefaults?.[t.agent])
      // Without a saved choice, let the project adapter honor workspace-specific defaults.
      if (!model && t.project === 'chat' && t.agent === 'codex') model = offered(codexPreferences().model)
    }
    if (model && model !== t.model) Object.assign(t, await link.setModel(model))
    if (requested?.model && t.model !== requested.model)
      throw Error('子任务适配器不支持指定模型 ' + requested.model)
    if (!configuring && wanted && wanted !== t.model) {
      t.messages.push({ role: 'system', text: '适配器未提供模型 ' + wanted +
        '，本次使用' + (t.model ? ' ' + t.model : '适配器默认模型') + '。' })
    }
    const mode = t.controls?.find(c => c.kind === 'mode')
    if (t.agent !== 'codex' && mode && (t.role !== 'worker' || (t.scheduleId && t.workflow?.codexMode === 'read-only'))) {
      const safe = readMode(mode)
      if (safe && mode.value !== safe) Object.assign(t, await link.setControl(mode, safe))
    }
    if (requested?.effort) {
      // The adapter can return different effort options after switching models.
      const control = t.controls?.find(c => c.kind === 'reasoning' && c.options.some(o => o.id === requested.effort))
      if (!control) throw Error('子任务模型不支持指定思考强度 ' + requested.effort)
      if (control.value !== requested.effort) Object.assign(t, await link.setControl(control, requested.effort))
      if (!t.controls?.some(c => c.kind === 'reasoning' && c.key === control.key && c.value === requested.effort))
        throw Error('适配器未确认子任务思考强度。')
    } else if (efforts && (newChat || t.model === wanted)) {
      for (const prior of efforts) {
        const control = t.controls?.find(c => c.kind === 'reasoning' && c.key === prior.key)
        if (control && control.value !== prior.value && control.options.some(o => o.id === prior.value))
          Object.assign(t, await link.setControl(control, prior.value))
      }
    }
    await this.confirmCodexMode(t, link, requestedMode, !!mode || info.controls.some(c => c.kind === 'mode'))
    if (configuring !== 'switchMode' && t.agent === 'claude' && supportsModeSwitch(t) && t.claudeMode) {
      try { await this.setPermission(t, link, t.claudeMode) }
      catch (error) { this.release(t.id); throw error }
    }
    if (t.scheduleId) t.scheduleMode ??= t.controls?.find(c => c.kind === 'mode')?.value ?? ''
    if (link.forked) {
      // Discard fallback data only after confirming the fork's model and permissions.
      delete t.forkContext
      delete t.pendingImages
    }
    if (t.agentFork) delete t.agentFork.session
    delete t.spawnSettings
    this.save()
    return link
  }
  private finishQuestion(t: Task, id: string, result: AnswerResult) {
    const resolve = this.questions.get(id)
    if (!resolve) throw Error('此问题已过期，请刷新。')
    this.questions.delete(id)
    t.questions = t.questions.filter(q => q.id !== id)
    resolve(result)
    if (!t.questions.length && t.phase === 'waiting') {
      t.phase = 'running'
      this.flushOutbox(t)
    }
  }
  clear(t: Task) {
    for (const q of t.questions) {
      this.questions.get(q.id)?.({ action: 'cancel' })
      this.questions.delete(q.id)
    }
    t.questions = []
  }
  private setTeamMessageStatus(t: Task, item: TeamMessage, status: 'sent' | 'cancelled') {
    const lead = t.parent ? this.state.tasks.find(c => c.id === (t.teamRoot ?? t.parent)) : t
    const entry = lead?.teamLog?.find(m => m.key === item.id)
    if (entry) entry.status = status
  }
  private cancelTeamMessages(t: Task, keepMail = false) {
    if (!keepMail) {
      for (const report of t.teamReports ?? []) {
        if (report.status === 'queued') report.status = 'cancelled'
      }
    }
    // A disconnect or restart can precede even the first ACP request. Recover
    // these notes ahead of newer mail, but never replay an old assignment.
    if (t.pendingTeamMessages) {
      t.teamInbox = t.pendingTeamMessages.concat(t.teamInbox ?? [])
      delete t.pendingTeamMessages
    }
    if (!t.teamInbox?.length) return
    for (const item of t.teamInbox) {
      if (keepMail && item.passive) continue
      this.setTeamMessageStatus(t, item, 'cancelled')
    }
    if (keepMail) t.teamInbox = t.teamInbox.filter(item => item.passive)
    if (!keepMail || !t.teamInbox.length) delete t.teamInbox
  }
  private interrupt(t: Task, stoppedAt?: number, turnOnly = false) {
    this.cancelOutbox(t)
    // A failed coordinator can still receive reports. Preserve them across restart.
    if (t.phase === 'failed' && t.teamLog && !t.summary) {
      if (stoppedAt == null) {
        this.cancelTeamMessages(t, true)
        return false
      }
      t.summary = true
    }
    const pending = interruptible(t)
    // A V2 interruption cancels work, but its owner can still receive results.
    // Preserve unread V2 results and notes over restarts, but never replay queued work.
    const keepMail = turnOnly || (stoppedAt == null && !!t.agentPath && !t.archived)
    this.cancelTeamMessages(t, keepMail)
    if (!pending) return false
    const turn = t.messages.findLast(m => m.turn)?.turn
    if (turn && turn.finished == null) {
      turn.interrupted = true
      // Recovery after a crash has no reliable stop time.
      if (stoppedAt != null || this.quitting) turn.finished = stoppedAt ?? Date.now()
    }
    this.commands.stop(t)
    this.preview?.stop(t)
    this.clear(t)
    t.phase = 'paused'
    if (t.teamLog) t.summary = !turnOnly
    delete t.coordinating
    delete t.rewindPoints
    return true
  }
  mobileBusy(t: Task) {
    return this.busy.has(t.id) || this.cleaning.has(t.id) || !!this.preview?.hasGrant(t.id)
  }
  stopTask(t: Task) {
    if (this.quitting || this.cleaning.has(t.id) || t.archived || !interruptible(t))
      throw Error('任务当前未在执行。')
    this.stop(t)
    this.save()
    this.pump()
    return true
  }
  private stop(t: Task, scope: 'tree' | 'descendants' | 'turn' = 'tree') {
    const now = Date.now()
    const group = [t]
    for (const task of group) {
      // A V2 follow-up can address a descendant directly through an idle owner.
      if (scope !== 'turn' && task.teamLog && (task.agentPath || !task.summary))
        group.push(...this.state.tasks.filter(c => c.parent === task.id))
      if (scope === 'descendants' && (task === t || !interruptible(task))) continue
      // A member waiting between turns can still have undelivered messages.
      const stoppingCommand = process.platform === 'win32' &&
        (task.setupRun?.status === 'running' || task.testRun?.status === 'running')
      if (this.interrupt(task, now, scope === 'turn')) {
        this.links.get(task.id)?.cancel()
        // An explicit UI stop unblocks a waiting dispatcher. A tool interrupt
        // already returns the target's status and is not mailbox activity.
        if (scope === 'tree' && task === t && t.agentPath && t.parent) this.waits.wake(t.parent)
        task.updated = now
        task.messages.push({ role: 'system', text: stoppingCommand ? '任务已暂停，正在停止本地命令。' : '任务已停止。' })
      } else if (task !== t) continue
      this.release(task.id)
    }
    return group
  }
  private archive(t: Task) {
    if (t.archived) return
    const group = this.stop(t)
    // V2 paths are hierarchical. Hiding an owner must also hide its descendants.
    for (const member of t.agentPath ? group : [t]) {
      if (member.archived) continue
      member.archived = true
      member.archivedAt ??= Date.now()
      member.pinned = false
      this.release(member.id)
      if (member.sharedWorkspace) member.cwd = ''
      closeDevServer(member.id)
      closeSidechat(this, member.id)
    }
  }
  private restore(t: Task) {
    const group = [t]
    if (t.agentPath && t.parent) {
      // Validate the entire chain before exposing any of its paths to the registry.
      const team = roster(this.state, t)
      for (const member of group) {
        if (team.some(c => c !== member && c.agentPath === member.agentPath))
          throw Error('无法恢复，团队中已有同名成员 ' + member.agentPath + '。请先归档同名成员。')
        if (!member.parent) break
        const parent = this.task(member.parent)
        if (this.cleaning.has(parent.id)) throw Error('上级会话的工作区正在清理，请稍后重试。')
        group.push(parent)
      }
    }
    const owner = t.sharedWorkspace && t.parent ? this.task(t.teamRoot ?? t.parent) : undefined
    if (owner && this.cleaning.has(owner.id)) throw Error('主助手的工作区正在清理，请稍后重试。')
    for (const member of group) {
      if (member !== t && !member.archived && !member.folded) continue
      if (owner && member.sharedWorkspace) member.cwd = owner.cwd
      member.archived = false
      delete member.folded
      delete member.archivedAt
    }
    if (t.project !== 'chat') this.project(t.project).removed = false
  }
  private inactiveOwner(t: Task) {
    for (let owner = t; owner.parent; ) {
      owner = this.task(owner.parent)
      if (owner.archived || owner.phase === 'paused' || owner.phase === 'failed') return owner
    }
  }
  plan(t: Task) {
    const executor = t.workflow?.executor
    const list = executor ? [executor] : this.state.agents.map(a => a.id)
    return planPrompt(executor || t.agent, list, t.pending)
  }
  private slots(t: Task) {
    const root = t.teamRoot ?? t.parent ?? t.id
    const limit = this.task(root).auto ? this.maxWorkers : 6
    return Math.max(0, limit - this.state.tasks.filter(c =>
      (c.teamRoot ?? c.parent) === root && !c.archived && c.teamStatus !== 'closed').length)
  }
  // Model-generated plans never get to choose where a task's context is sent.
  private userSteps(items: PlanStep[], limit = 6) {
    const steps = validateSteps(items, this.state.agents, 'user', limit)
    for (const [i, step] of steps.entries()) {
      const id = items[i].channel
      if (step.agent === 'codex' && id != null) step.channel = this.channels.selection(id) ?? ''
    }
    return steps
  }
  private memberWorkflow(t: Task, step: Pick<PlanStep, 'agent' | 'channel'>): Workflow {
    const root = this.task(t.teamRoot ?? t.parent ?? t.id)
    if (readOnlyTeam(root) && step.agent !== 'codex') throw Error('只读 Codex 主助手仅可分派给只读 Codex 成员。')
    const channel = step.agent === 'codex' ? this.channels.selection(step.channel ?? workerChannelFor(t, this.state.tasks)) : undefined
    const workflow = { ...t.workflow, channel, workerChannel: undefined }
    if (t.auto) {
      // Run checkout setup and the configured project test once, on the owner.
      workflow.setupCommand = workflow.testCommand = undefined
      if (t.agent === 'codex' && step.agent === 'codex') workflow.codexMode = initialCodexMode(t)
    }
    // An intermediary on another provider may retain a workflow from before the owner changed modes.
    if (root.auto && root.agent === 'codex' && step.agent === 'codex') {
      const limit = initialCodexMode(root)
      if (!withinCodexMode(workflow.codexMode ?? 'workspace-write', limit)) workflow.codexMode = limit
    }
    return workflow
  }
  private attachMember(lead: Task, child: Task) {
    child.parent = lead.id
    if (!lead.auto) return
    if (lead.parent) child.teamRoot = lead.teamRoot ?? lead.parent
    if (child.agent === lead.agent) {
      child.model ??= lead.model
      // connect applies the preference only if the worker adapter offers it.
      if (child.model === lead.model)
        child.controls = lead.controls?.filter(c => c.kind === 'reasoning')
    }
    if (!lead.cwd) return
    child.sharedWorkspace = true
    child.cwd = lead.cwd
    child.branch = lead.branch
    child.base = lead.base
    child.start = lead.start
  }
  private prepareTemplate(t: Task) {
    if (!t.teamTemplate || !t.steps) return
    t.steps = t.steps.map(step => ({ ...step, brief: step.brief + prompts.original + t.pending }))
    t.phase = 'plan'
    if (!t.manual) this.launch(t)
  }
  private publishMembers(lead: Task, members: Task[], copyImages: boolean) {
    // Publish only after all copies succeed, including the last image of a batch.
    const originals = lead.pendingImages
    if (copyImages && originals?.length) {
      const images = this.attachments.load(lead.id, originals).map((data, i) => ({ data, preview: originals[i].preview }))
      this.db.exec('SAVEPOINT member_images')
      try {
        for (const child of members)
          child.pendingImages = child.messages[0].images = this.attachments.store(child.id, images)
        this.db.exec('RELEASE member_images')
      } catch (error) {
        this.db.exec('ROLLBACK TO member_images; RELEASE member_images')
        throw error
      }
    }
    for (const child of members) {
      this.state.lastSeq = child.seq
      this.state.tasks.unshift(child)
    }
  }
  launch(t: Task, steps = t.steps) {
    if (!steps?.length || t.phase !== 'plan') throw Error('计划已执行或为空。')
    this.agent(t.agent)
    if (t.agent === 'codex') this.channels.selection(t.workflow?.channel)
    if (steps.length > this.slots(t)) throw Error('团队剩余名额不足。')
    if (t.auto && steps.some(s => s.after)) throw Error('自动编排只支持独立分派。')
    const assignments = steps.map(step => {
      this.agent(step.agent)
      return { step, workflow: this.memberWorkflow(t, step) }
    })
    const made: Task[] = []
    for (const { step, workflow } of assignments) {
      const child = this.create(t.project, step.agent, step.title, step.brief, 'worker', workflow, undefined, made)
      this.attachMember(t, child)
      if (step.after) child.after = made[step.after - 1].id
    }
    this.publishMembers(t, made, true)
    this.beginTurn(t)
    t.phase = 'team'
    t.teamLog ??= []
    t.teamReports ??= []
    // Only a template skips the planning turn, so its lead still needs the images.
    if (!t.teamTemplate) t.pendingImages = undefined
    if (t.auto) {
      delete t.rewindPoints
      t.summary = false
      t.auto.verifying = false
      t.messages.push({ role: 'system', text: '已分派给 ' + made.map(c => 'AG-' + c.seq).join('、') + (t.auto.work ? '，主助手继续并行处理。' : '。') })
      if (t.auto.work) {
        t.pending = parallelPrompt(t.auto.work)
        t.phase = 'queued'
        delete t.auto.work
      }
    }
    delete t.steps
    this.save()
  }
  private release(id: string) {
    this.pendingForks.get(id)?.done()
    const task = this.state.tasks.find(t => t.id === id)
    if (task) {
      delete task.rewindPoints
      delete task.liveCompact
    }
    this.links.get(id)?.close()
    this.links.delete(id)
  }
  private async finishWorker(t: Task) {
    if (t.workflow?.testCommand) {
      const passed = await this.commands.run(t, () => this.save())
      // The last prompt is over, but a child can be reassigned during project tests.
      // A failed test also sets review; neither result may hide newly queued work.
      if (t.agentPath && t.teamLog && (t.phase === 'running' || t.phase === 'review') &&
          (this.hasOutstanding(t) || t.teamReports?.some(r => r.status === 'queued'))) {
        t.summary = false
        t.phase = 'team'
        return
      }
      if (!passed) return
    }
    if (!active(t.phase)) return
    t.phase = 'review'
    // An after-reply cursor can arrive before the next prompt is known.
    const link = this.links.get(t.id)
    if (link && this.hasLiveSession(t) && rewindable(t)) this.timelines.get(link)?.publish()
    return true
  }
  private providers(t: Task) {
    const root = this.task(t.teamRoot ?? t.parent ?? t.id)
    if (readOnlyTeam(root)) return ['codex']
    if (t.workflow?.executor) return [t.workflow.executor]
    const ids = this.state.agents.map(a => a.id)
    if (cliPath('gemini')) ids.push('gemini')
    return ids
  }
  private hasOutstanding(t: Task): boolean {
    // A dispatcher interrupted by a tool can still have running descendants.
    return this.state.tasks.some(c => c.parent === t.id && !c.archived &&
      (active(c.phase) || c.phase === 'team' || c.teamInbox?.some(m => !m.passive) ||
        (c.phase === 'paused' && c.teamLog && this.hasOutstanding(c))))
  }
  private async collaborate(t: Task, name: string, args: unknown, signal: AbortSignal) {
    const group = roster(this.state, t).filter(c => c.agentPath)
    const root = this.task(t.teamRoot ?? t.parent ?? t.id)
    const limit = this.maxWorkers
    const { waitTimeout } = this.agentLimits.current
    // Keep unloaded paths reserved and addressable while listing only live workers.
    const visible = name === 'list_agents' ? group.filter(c => !this.unloadedWorker(c)) : group
    const action = dispatchAgentTool(t, visible, limit, name, args, undefined, waitTimeout)
    if (action.timeout != null) {
      // A provider may defer acknowledging a steer until this MCP call returns.
      // Do not wait on it here or duplicate mail already owned by that request.
      const unread = (r: TeamReport) => r.status === 'queued' && !this.reportsInPrompt.has(r)
      const pending = () => t.teamInbox?.length || t.teamReports?.some(unread)
      const outcome = pending() ? 'MailboxActivity' : t.outbox?.length ? 'Steered'
        : await this.waits.wait(t.id, action.timeout, signal)
      if (signal.aborted || t.phase !== 'running') throw Error('Wait cancelled.')
      const live = this.livePrompts.get(t.id)
      const messages: string[] = []
      while (t.teamInbox?.length && t.teamInbox[0].id !== live?.steeringItem) {
        const item = this.takeTeamMessage(t, 'sent')
        messages.push(item.content ?? teamMessage(item.sender, item.text))
      }
      for (const report of t.teamReports ?? []) if (unread(report) && !live?.steeringReports?.has(report)) {
        messages.push(agentCompletion(report))
        report.status = 'sent'
      }
      this.save()
      const { result } = dispatchAgentTool(t, [], limit, name, args, outcome, waitTimeout)
      return messages.length && typeof result === 'object' ? { ...result, messages } : result
    }
    if (name === 'list_agents') return action.result
    let forkReady: Promise<void> | undefined
    if (name === 'spawn_agent') {
      const { provider, role, settings } = resolveWorker(t, this.state, action, this.providers(t))
      const workflow = this.memberWorkflow(t, { agent: provider })
      if (provider === t.agent && workflow.channel === t.workflow?.channel) {
        if (settings?.model && t.models?.length && !t.models.some(m => m.id === settings.model))
          throw Error('Unavailable worker model: ' + settings.model)
        const levels = t.controls?.filter(c => c.kind === 'reasoning')
        if (settings?.effort && (settings.model ?? workflow.model ?? t.model) === t.model &&
            levels?.length && !levels.some(c => c.options.some(o => o.id === settings.effort)))
          throw Error('Unsupported reasoning_effort: ' + settings.effort)
      }
      const made: Task[] = []
      const child = this.create(t.project, provider, action.path.split('/').at(-1)!, action.message, 'worker', workflow, action.path, made)
      child.agentRole = role
      child.spawnSettings = settings
      if (settings?.model) child.model = settings.model
      this.attachMember(t, child)
      if (settings?.model) child.controls = undefined
      child.auto = {}
      if (action.full) {
        child.agentFork = { end: t.messages.length }
        child.forkContext = agentConversation(t, this.state.tasks)
      }
      this.publishMembers(t, made, action.full)
      const source = t.session
      if (action.full && source && t.agent === 'codex' && child.agent === 'codex' && this.links.get(t.id)?.supportsFork &&
          t.workflow?.channel === workflow.channel && initialCodexMode(t) === initialCodexMode(child)) {
        // Keep the source at the tool call; retries use only the captured visible history.
        forkReady = new Promise<void>(resolve => {
          const done = () => {
            this.pendingForks.delete(child.id)
            signal.removeEventListener('abort', done)
            resolve()
          }
          this.pendingForks.set(child.id, { source, done })
          signal.addEventListener('abort', done, { once: true })
        })
      }
      t.teamLog ??= []
      t.teamReports ??= []
      t.summary = false
      delete t.rewindPoints
    } else {
      const target = group.find(c => c.agentPath === action.path)
      if (!target || target.archived) throw Error('Worker unavailable.')
      if (name === 'interrupt_agent') {
        if (this.unloadedWorker(target)) return { previous_status: 'not_found' }
        if (interruptible(target)) {
          this.stop(target, 'turn')
          target.teamStatus = 'interrupted'
        }
      } else {
        if (action.trigger && !target.parent) throw Error('A follow-up must target a worker, not the root.')
        if (target === t) throw Error('An agent cannot send a message to itself.')
        const inactive = action.trigger && this.inactiveOwner(target)
        if (inactive) throw Error('Resume the parent agent ' + inactive.agentPath + ' before assigning work to its children.')
        if (action.trigger && !canWakeWorker(root, target))
          throw Error('Cannot wake a worker with broader permissions than the team owner.')
        if (action.trigger && (target.phase === 'failed' || target.phase === 'paused')) {
          target.phase = 'review'
          target.error = undefined
        }
        this.queueTeamMessage(root, t, target, action.message, !action.trigger, action.content)
      }
    }
    this.save()
    this.pump()
    if (forkReady) await forkReady
    return action.result
  }
  private queueTeamMessage(leader: Task, sender: Task, target: Task, text: string, passive: boolean, content?: string) {
    const key = randomUUID()
    if (!passive) {
      leader.summary = false
      if (target.teamStatus) {
        delete target.teamStatus
        target.phase = 'review'
      }
    }
    leader.teamLog!.push({ from: sender.seq, to: target.seq, text, time: Date.now(), key, status: 'queued' })
    ;(target.teamInbox ??= []).push({ id: key, sender: sender.seq, text, passive, content })
    sender.messages.push({ role: 'system', text: '已发往 AG-' + target.seq + ' · ' + text })
    if (leader.auto && !this.waits.wake(target.id)) void this.flushOutbox(target)
  }
  private teamReply(t: Task, leader: Task, turn: Message[], last: Message, token: string) {
    if (!leader.teamLog || (leader.summary && t !== leader)) return
    const { body, messages } = outgoing(last.text, token, leader.auto ? Infinity : 2)
    if (!messages.length) return body
    last.text = body || '已处理协作请求。'
    const members = roster(this.state, t)
    const resuming = leader.summary
    for (const { to, text, action } of messages) {
      const target = members.find(m => m.seq === to)
      const passive = action === 'send_message' && target !== leader && target?.phase !== 'team'
      const manages = t === leader || target?.parent === t.id
      const resume = target?.teamStatus && manages && !passive
      if (!target || target === t || this.busy.has(target.id) ||
          (!resume && (['done', 'failed', 'paused'].includes(target.phase) || (resuming && target.phase !== 'review'))) ||
          (resume && this.jobs.has(target.id)) ||
          (target.teamStatus === 'closed' && !passive && (!resume || this.slots(leader) < 1)) ||
          (!leader.auto && (leader.teamLog.length >= 24 || (target.teamInbox?.length ?? 0) >= 12))) {
        t.messages.push({ role: 'system', text: '未投递给 AG-' + to + '，目标不可用或已达到通信上限。' })
        continue
      }
      if (action === 'stop_agent' || action === 'interrupt_agent') {
        if (!manages || !leader.auto || target.outbox?.length || target.teamInbox?.length) continue
        const close = action === 'stop_agent'
        if (active(target.phase)) this.stop(target)
        else if (close) this.release(target.id)
        else continue
        target.teamStatus = close ? 'closed' : 'interrupted'
        t.messages.push({ role: 'system', text: (close ? '已关闭' : '已中断') + ' AG-' + to })
        continue
      }
      if (!passive && !canWakeWorker(leader, target)) {
        const scope = readOnlyTeam(leader) ? '只读模式' : '当前权限'
        t.messages.push({ role: 'system', text: scope + '下无法续派给权限更大的成员 AG-' + to + '。' })
        continue
      }
      if (target.parent === t.id && !passive) t.summary = false
      this.queueTeamMessage(leader, t, target, text, passive)
    }
    // Some adapters put the routing lines in a separate message after the answer.
    const previous = turn[turn.lastIndexOf(last) - 1]
    const answer = previous?.role === 'agent' && !previous.text.includes(token) ? previous.text : ''
    return body || answer || messages.filter(m => m.to === leader.seq && !m.action).map(m => m.text).join('\n')
  }
  private reportToLead(leader: Task, worker: Task, text: string) {
    // A root follow-up can directly address a descendant whose parent already finished.
    if (!worker.agentPath && leader.summary && worker.teamRoot) leader = this.task(worker.teamRoot)
    if (worker.agentPath && leader.phase === 'review') {
      leader.summary = false
      leader.phase = 'team'
    }
    if (leader.summary || (!worker.agentPath && !text.trim())) return
    const failure = worker.phase === 'failed'
    const report: TeamReport = {
      from: worker.seq, status: 'queued', ...(failure && { failure }),
      ...(worker.agentPath ? { senderPath: worker.agentPath, text } : { text: boundedReport(text.trim()) }),
    }
    // A successful live delivery consumes the queue entry. Otherwise pump wakes an idle
    // auto lead. Both paths retain the report for final verification.
    ;(leader.teamReports ??= []).push(report)
    if (leader.phase === 'paused' || this.waits.wake(leader.id)) return
    const turn = this.livePrompts.get(leader.id)
    if (turn) {
      ;(turn.reports ??= []).push(report)
      void this.flushOutbox(leader)
    }
  }
  private separateCoordinator(t: Task) {
    if (this.project(t.project).base || !t.coordinating) return
    const path = join(this.dir, 'coordinators', t.id)
    if (path === t.cwd) return
    mkdirSync(path, { recursive: true, mode: 0o700 })
    this.release(t.id)
    t.session = undefined
    t.cwd = path
    t.contextUsage = t.turnUsage = undefined
  }
  // Team prompts and live follow-ups share the initiating message's clock.
  private beginTurn(t: Task): import('./shared.js').TurnTiming {
    const current = t.messages.findLast(m => m.turn)?.turn
    if (current && current.finished == null && !current.interrupted) return current
    const turn = { started: Date.now() }
    t.messages.at(-1)!.turn = turn
    return turn
  }
  async run(t: Task, assessReports = false) {
    // Mail, reports and user input can wake a parent without a new tool call.
    // Recheck after I/O because a concurrent pump may already own this turn.
    const worker = t.agentPath && t.parent
    if (worker) {
      const phase = t.phase
      await this.agentLimits.refresh()
      if (this.quitting || t.archived || t.phase !== phase || this.jobs.has(t.id) || this.busy.has(t.id)) return
      if (this.maxWorkers > 0 && !this.reserveWorkerSlot(t)) return
      // At zero there is no future slot to wait for. Drain existing children
      // before failing their owner, since owner failure stops its descendants.
      if (!this.maxWorkers && this.hasOutstanding(t)) return
    }
    this.jobs.add(t.id)
    // summary also closes a stopped or failed team. Only a completed turn can resume it.
    const followUp = !t.parent && t.summary && !t.fixCount && t.messages.at(-1)?.role === 'user' &&
      !t.messages.findLast(m => m.turn)?.turn?.interrupted &&
      this.teamReady(t) && roster(this.state, t).some(c => c.parent && (c.phase === 'review' || c.teamStatus))
    const turn = this.beginTurn(t)
    t.phase = 'running'
    t.progress = undefined
    t.plans = undefined
    t.suggestions = undefined
    t.agentNotices = undefined
    t.error = undefined
    t.updated = Date.now()
    this.save()
    try {
      if (worker && !this.maxWorkers) throw Error('当前 Codex 并发设置不允许启动子助手。')
      if (process.platform === 'win32') {
        await this.commands.retryCleanup(t.id)
        if (!active(t.phase)) return
      }
      if (t.project !== 'chat') {
        this.separateCoordinator(t)
        if (t.sharedWorkspace && t.parent) {
          const owner = this.task(t.teamRoot ?? t.parent)
          if (this.cleaning.has(owner.id)) throw Error('主助手的工作区正在清理，请稍后重试。')
          if (!owner.cwd) await workspace(owner, this.project(t.project), this.dir, undefined,
            () => this.writeState(this.state))
          t.cwd = owner.cwd
        }
        await workspace(t, this.project(t.project), this.dir, t.after ? this.task(t.after) : undefined,
          () => this.writeState(this.state))
      }
      if (!active(t.phase)) return
      // Setup belongs to a worker checkout, never to a planner or imported PR.
      if (t.role === 'worker' && t.branch && !t.github && t.workflow?.setupCommand && t.setupRun?.status !== 'passed') {
        if (!await this.commands.run(t, () => this.save(), 'setup') || !active(t.phase)) return
        await workspace(t, this.project(t.project), '')
        if (!active(t.phase)) return
        this.save()
      }
      const link = await this.connect(t)
      if (!active(t.phase)) return
      let from = t.messages.length
      let text = t.pending
      const plan = t.role === 'lead' && !t.teamLog && !t.summary && !t.coordinating
      const leader = t.parent ? this.task(t.teamRoot ?? t.parent) : t
      if (leader.auto) leader.auto.maxWorkers = this.maxWorkers
      const token = !t.agentPath && leader.teamLog && (followUp || (!leader.summary && (t.coordinating || t.parent || t.auto)))
        ? 'ABF-' + randomUUID() : ''
      const canDelegate = t.parent ? token && leader.auto && !leader.manual : t.auto
      const autoToken = !t.agentPath && canDelegate && !t.fixCount ? 'ABF_AUTO_' + randomUUID() : ''
      const restricted = readOnlyTeam(leader)
      const executor = restricted ? 'codex' : t.workflow?.executor
      const available = this.state.agents.filter(a => !executor || a.id === executor)
      const reports = t.teamReports?.filter(r => r.status === 'queued') ?? []
      const context = this.sentContext.get(link)
      if (t.agentPath) {
        const mail = reports.map(agentCompletion)
        if (assessReports) text = prompts.continueTeam
        text = [...mail, text].join('\n\n')
      } else if (assessReports && t.auto) {
        // More workers can finish while the lead reconnects. Use one final verification
        // instead of sending an interim prompt when the whole team is already ready.
        t.auto.verifying = this.teamReady(t)
        if (!t.auto.verifying) {
          text = prompts.assessReports
          t.messages.push({ role: 'system', text: '主助手正在检查 ' + reports.map(r => 'AG-' + r.from).join('、') + ' 的报告。' })
        } else {
          t.messages.push({ role: 'system', text: '子任务已结束，主助手正在检查结果。' })
        }
      }
      if (!t.agentPath && t.auto?.verifying) text = verificationPrompt(teamResults(this.state, t, context?.reports))
      if (plan) text = this.plan(t)
      t.turnUsage = undefined
      if (t.forkContext)
        text = prompts.forkContext +
          t.forkContext + prompts.request + text
      if (token) {
        const request = leader.messages.findLast(m => m.role === 'user')
        const incoming = reports.length && !t.auto?.verifying ? reportPrompt(reports) : ''
        const original = (request || leader.messages[0]).text
        // A template already appends the full request to each editable brief.
        const included = text === original || text.endsWith(prompts.original + original)
        text = incoming + (included ? '' : prompts.original + original.slice(0, 4000)) + prompts.request + text
      }
      // A permission change can alter the allowed providers without reconnecting.
      let controls = t.agentPath && !isSlashCommand(text)
        ? workerProviders(this.providers(t), this.maxWorkers,
          roster(this.state, t).filter(c => this.unloadedWorker(c)).map(c => c.agentPath!)) : ''
      // Codex can preserve the parent's developer message verbatim in the fork.
      // Identify the child on its first input even when the adapter accepts a new system prompt.
      if (link.forked && t.agentPath && !t.sessionPolicyVersion)
        controls = forkAssignment(t.agentPath, t.agentRole) + controls
      if (autoToken) {
        const scope = t.project === 'chat' ? 'chat' : t.branch ? 'worktree' : 'folder'
        controls = autoPrompt(autoToken, available.map(a => a.id), this.slots(t), scope, !!token, !!t.parent) + prompts.task
      }
      const question = t.messages.findLast(m => m.role === 'user')?.text
      const budget = new PromptBudget([context?.policy ?? this.sessionInstructions(t), controls, text,
        enhancementInstructions(this.state, t.agent, t.model ?? '')].join('\n\n'), t.contextUsage)
      text = controls + (token ? teamPrompt(this.state, t, token, budget) : '') + text
      const selected = new Set<string>()
      text = await this.memPalace.prepare(t, text, question, { budget, known: context?.memories, selected })
      if (!active(t.phase)) return
      if (t.messages.at(-1)?.memorySaved) this.notify()
      const images = this.attachments.load(t.id, t.pendingImages)
      let usage
      if (t.agentPath) for (const report of reports) this.reportsInPrompt.add(report)
      try {
        usage = await this.sendPrompt(t, link, text, images)
      } catch (e) {
        if (!(e instanceof ToolInterruption) || this.quitting || t.phase !== 'running' ||
            this.links.get(t.id) !== link || !this.hasLiveSession(t)) throw e
        // Continue once in the same session. Never replay the request or act on a partial plan.
        t.messages.push({ role: 'system', text: e.reason === 'permission'
          ? '未授予额外权限，正在按现有权限继续。' : '工具执行失败后任务中断，正在继续。' })
        from = t.messages.length
        this.notify()
        usage = await this.sendPrompt(t, link, prompts.continueAfterFailure, [])
      } finally {
        for (const report of reports) this.reportsInPrompt.delete(report)
      }
      t.sessionPolicyVersion = sessionPolicyVersion
      // Only acknowledged sends suppress later injection. A compaction or rewind
      // during this turn invalidates the old set, even if the prompt succeeds.
      if (!active(t.phase)) return
      for (const item of t.pendingTeamMessages ?? []) this.setTeamMessageStatus(t, item, 'sent')
      delete t.pendingTeamMessages
      if (context) {
        for (const content of selected) context.memories.add(content)
        while (context.memories.size > 128) context.memories.delete(context.memories.values().next().value!)
      }
      for (const report of reports) {
        report.status = 'sent'
        context?.reports.add(report)
      }
      t.forkContext = undefined
      t.turnUsage = usage
      if (link.compact) t.liveCompact = compactStatus(link.compact, link.session)
      const updates = t.messages.slice(from)
      const last = updates.findLast(m => m.role === 'agent' && m.text.trim())
      if (autoToken && last) {
        const next = assignment(last.text, autoToken, restricted ? this.state.agents : available, this.maxWorkers)
        if (next) {
          // Older planners may still propose a mixed team. Show the actual providers before approval.
          if (restricted) for (const step of next.steps) step.agent = 'codex'
          if (next.steps.length > this.slots(t)) throw Error('团队剩余名额不足。')
          last.text = next.body || '已拟定分工。'
          t.steps = next.steps
          t.auto ??= {}
          t.auto.work = next.work
          t.auto.verifying = false
          t.phase = 'plan'
          if (!t.manual) this.launch(t)
          return
        }
      }
      if (!plan) t.pendingImages = undefined
      // The V2 controller executes tools during the turn. A provider without
      // steering can also end a turn before delegated results arrive.
      if (t.agentPath && t.teamLog) {
        if (this.hasOutstanding(t) || t.teamReports?.some(r => r.status === 'queued')) {
          t.phase = 'team'
          return
        }
        t.summary = true
      }
      const report = token && last && this.teamReply(t, leader, updates, last, token)
      if (t.auto && token && !t.summary) {
        const verified = t.auto.verifying && this.teamReady(t) && !t.teamInbox?.some(m => !m.passive)
        t.auto.verifying = false
        if (!verified) {
          t.phase = 'team'
          return
        }
        t.summary = true
      }
      if (t.coordinating || (followUp && !t.summary)) {
        t.coordinating = false
        t.phase = 'team'
      } else if (plan) {
        t.steps = parsePlan(updates.filter(m => m.role === 'agent').map(m => m.text).join(''), this.state.agents)
        if (t.workflow?.executor) for (const step of t.steps) step.agent = t.workflow.executor
        t.messages = t.messages.filter((m, i) => i < from || m.role !== 'agent')
        t.messages.push({ role: 'system', text: '已拆分为 ' + t.steps.length + ' 个任务。' })
        t.phase = 'plan'
        if (!t.manual) this.launch(t)
      } else if (t.role === 'worker') {
        const completed = await this.finishWorker(t)
        if (completed && question && last) {
          void this.memPalace.checkpoint(t, question, last.text, context?.memories).catch(() => {
            if (this.quitting) return
            t.messages.push({ role: 'system', text: '本轮未能保存到记忆库。' })
            this.notify()
          })
        }
        if (completed && t.parent && (report || t.agentPath))
          this.reportToLead(this.task(t.parent), t, report || last?.text || '')
      } else {
        if (t.teamLog) t.summary = true
        t.phase = 'done'
      }
    } catch (e: any) {
      this.preview?.stop(t)
      if (active(t.phase)) {
        t.phase = 'failed'
        t.error = message(e) + (e.code === -32000 ? ' · 请在 Agent 管理中检查登录。' : '')
        t.messages.push({ role: 'system', text: t.error })
      }
      this.release(t.id)
    } finally {
      if (t.phase === 'failed') {
        // A failed dispatcher can no longer supervise changes in the shared
        // checkout. Stop its own descendants before notifying its parent.
        if (t.agentPath && t.teamLog) this.stop(t, 'descendants')
        const parent = t.parent && this.task(t.parent)
        if (parent && parent.auto) this.reportToLead(parent, t, (t.agentPath ? '' : prompts.failed) + (t.error || prompts.noReport))
        this.cancelOutbox(t)
        // Failed dispatchers cannot consume follow-ups. Leaving them queued
        // blocks both the parent's completion and future worker reservations.
        this.cancelTeamMessages(t, !!t.agentPath || (!!t.teamLog && !t.summary))
        delete t.coordinating
      }
      this.clear(t)
      this.jobs.delete(t.id)
      t.updated = Date.now()
      if (['review', 'done', 'failed'].includes(t.phase)) {
        turn.finished = t.updated
        if (t.phase === 'failed') turn.interrupted = true
      }
      this.save()
      this.pump()
      // A queued follow-up may have started immediately after this reply.
      const settings = this.state.notifications
      if (!this.quitting && !t.parent && !t.archived && !turn.interrupted && !t.outbox?.length &&
          ['review', 'done'].includes(t.phase) && settings?.enabled !== false)
        this.onComplete?.(t, settings?.sound !== false)
    }
  }
  private async sendPrompt(t: Task, link: Link, text: string, images: string[]) {
    const limit = t.messages.findLast(m => m.role === 'user')?.mobileLimit
    if (limit && !withinLimit(t, limit, true)) throw Error('未能确认移动端任务的执行权限。')
    // Automatic report prompts have no intervening user message, and ACP message IDs are optional.
    this.replyIds.delete(link)
    const reply = this.preview && !limit
      ? this.preview.send(t, link, text, images, () => this.notify())
      : link.send(text, images)
    if (!link.supportsSteering) return reply
    const turn: LivePrompt = { link }
    this.livePrompts.set(t.id, turn)
    this.flushOutbox(t)
    try {
      return await reply
    } finally {
      // A prompt can finish before the adapter acknowledges the last message.
      this.livePrompts.delete(t.id)
      await turn.sending
    }
  }
  private flushOutbox(t: Task, submitted?: Submission) {
    const turn = this.livePrompts.get(t.id)
    if (!turn || turn.sending || (!t.outbox?.length && !turn.reports?.length && !t.teamInbox?.length)) return
    turn.sending = this.injectMessages(t, turn, submitted).finally(() => { delete turn.sending })
    return turn.sending
  }
  private async injectMessages(t: Task, turn: LivePrompt, submitted?: Submission) {
    const { link } = turn
    while (t.phase === 'running' && this.livePrompts.get(t.id) === turn) {
      if (!t.outbox?.length) {
        const item = t.teamInbox?.[0]
        if (item && (t.auto || (t.parent && this.task(t.parent).auto))) {
          turn.steeringItem = item.id
          const sent = await link.steer(item.content ?? teamMessage(item.sender, item.text), []).catch(() => false)
          delete turn.steeringItem
          if (!sent || link.closed || !active(t.phase) || t.teamInbox?.[0] !== item) return
          this.takeTeamMessage(t, 'sent')
          this.save()
          continue
        }
        if (!turn.reports?.length) return
        // wait_agent may have consumed reports while an earlier steer was pending.
        const batch = turn.reports.splice(0).filter(report => report.status === 'queued')
        if (!batch.length) return
        const context = this.sentContext.get(link)
        // A rejected or late injection leaves the reports pending for the next lead prompt.
        const content = t.agentPath ? batch.map(agentCompletion).join('\n\n') : reportPrompt(batch)
        turn.steeringReports = new Set(batch)
        const sent = await link.steer(content, []).catch(() => false)
        delete turn.steeringReports
        if (sent && !link.closed && active(t.phase)) {
          for (const report of batch) {
            if (report.status === 'queued') {
              report.status = 'sent'
              context?.reports.add(report)
            }
          }
          this.save()
        }
        continue
      }
      const item = t.outbox[0]
      let injected = false
      let failure: Error | undefined
      let index = t.messages.length
      try {
        const text = withQuotes(item.text, item.quotes)
        const current = () => t.outbox?.[0] === item && this.livePrompts.get(t.id) === turn && t.phase === 'running'
        const saved = await this.memPalace.capture(t, item, text, current)
        // A completed prompt leaves the message queued; a stop cancels the send.
        if (!current()) return submitted && t.outbox?.[0] !== item ? Error('未确认送达 · 任务已停止。') : undefined
        index = t.messages.length
        if (item.mobileLimit && !withinLimit(t, item.mobileLimit, true)) throw Error('当前权限不允许移动端操作。')
        injected = await link.steer(saved ?? text, this.attachments.load(t.id, item.images))
      } catch (error) {
        // Never replay an unacknowledged request, even if the connection recovers.
        failure = Error('未确认送达 · ' + message(error))
      }
      // Stop or archive can cancel the outbox while steer is pending. A late
      // response must not acknowledge the cancelled send and clear its draft.
      if (t.outbox?.[0] !== item) return submitted ? Error('未确认送达 · 任务已停止。') : undefined
      if (failure) {
        // The editor can change while the adapter is deciding whether to accept this send.
        const inEditor = submitted?.draftVersion && this.drafts.hasVersion(t.id, submitted.draftVersion)
        if (item !== submitted?.item || (!item.remote && !inEditor))
          this.recordUnsent(t, item, failure.message + '\n')
        else this.attachments.remove(t.id, item.images)
      } else if (!injected) {
        this.livePrompts.delete(t.id)
        return
      } else {
        const { draftText, remote, ...sent } = item
        t.messages.splice(index, 0, sent)
      }
      t.outbox.shift()
      if (!t.outbox.length) delete t.outbox
      this.save()
      if (failure && item === submitted?.item) return failure
    }
  }
  private recordUnsent(t: Task, { remote, ...item }: QueuedMessage, prefix: string) {
    // Older mobile queues carry only mobileLimit. A missing draftText alone
    // does not identify a remote send: legacy desktop drafts lack it too.
    if (remote || item.mobileLimit) this.attachments.remove(t.id, item.images)
    else item.draftText ??= item.images?.length && item.text === prompts.image ? '' : item.text
    t.messages.push({ ...item, role: 'system', text: prefix + item.text })
  }
  private cancelOutbox(t: Task) {
    for (const item of t.outbox ?? []) this.recordUnsent(t, item, '未发送 · ')
    delete t.outbox
  }
  private sendMessage(t: Task, d: { mobileLimit?: Limit; text?: string; quotes?: string[]; images?: import('./shared.js').DraftImage[] }, desktop: boolean) {
    const images = this.attachments.validate(d.images)
    const text = d.text?.trim() || (images.length ? prompts.image : '')
    if (!text) throw Error('请输入消息。')
    if (images.length && this.links.get(t.id)?.supportsImages === false && t.session)
      throw Error('当前 Agent 不支持图片。')
    validateQuotes(d.quotes)
    const item: UserMessage = { ...(d.quotes?.length && { quotes: d.quotes }), role: 'user', text, images: this.attachments.store(t.id, images) }
    if (!desktop && d.mobileLimit) item.mobileLimit = d.mobileLimit
    if (t.phase === 'running') {
      const queued = desktop ? { ...item, draftText: d.text ?? '' } : { ...item, remote: true }
      ;(t.outbox ??= []).push(queued)
      // A new edit can replace the draft while capture or steering is pending.
      // Persist the queue first so crash recovery can offer the original without replay.
      try {
        this.writeState(this.state)
      } catch (error) {
        t.outbox.pop()
        if (!t.outbox.length) delete t.outbox
        this.attachments.remove(t.id, item.images)
        throw error
      }
      this.waits.wake(t.id, 'Steered')
      return queued
    }
    if (desktop) this.preview?.authorize(t)
    this.deliverUserMessage(t, item)
  }
  private deliverUserMessage(t: Task, { draftText, remote, ...item }: QueuedMessage) {
    const first = t.phase === 'ready'
    const resumeTeam = t.phase === 'failed' && t.teamLog && !t.summary
    delete t.teamStatus
    if (first && t.title === emptyTaskTitle(t.seq)) t.title = item.text.slice(0, 40)
    t.pendingImages = item.images
    const notes = this.takeTeamNotes(t)
    t.messages.push(item)
    this.startTurn(t, [...notes, withQuotes(item.text, item.quotes)].join('\n'))
    if (resumeTeam && t.role === 'lead') t.coordinating = true
    if (first) this.prepareTemplate(t)
  }
  private takeTeamMessage(t: Task, delivery: 'prompt' | 'sent') {
    const item = t.teamInbox!.shift()!
    if (delivery === 'prompt') (t.pendingTeamMessages ??= []).push(item)
    else this.setTeamMessageStatus(t, item, 'sent')
    t.messages.push({ role: 'system', text: 'AG-' + item.sender + ' → ' + item.text })
    return item
  }
  private takeTeamNotes(t: Task) {
    const notes: string[] = []
    while (t.teamInbox?.[0]?.passive) {
      const note = this.takeTeamMessage(t, 'prompt')
      notes.push(note.content ?? teamMessage(note.sender, note.text))
    }
    return notes
  }
  private deliverTeamMessage(t: Task) {
    const leader = t.parent ? this.task(t.parent) : t
    const notes = this.takeTeamNotes(t)
    const item = this.takeTeamMessage(t, 'prompt')
    const prior = item.sender === leader.seq
      ? leader.teamReports?.findLast(r => r.from === t.seq && r.status === 'sent') : undefined
    this.startTurn(t, [...notes, item.content ?? teamMessage(item.sender, item.text, prior?.text)].join('\n'))
  }
  private startTurn(t: Task, text: string) {
    if (t.agentPath) {
      t.summary = false
      for (let owner = t; owner.parent; ) {
        owner = this.task(owner.parent)
        owner.summary = false
        if (owner.phase === 'review') owner.phase = 'team'
      }
    }
    if (t.auto) {
      delete t.auto.verifying
      delete t.auto.work
      delete t.steps
    }
    t.pending = text
    t.error = undefined
    t.fixCount = 0
    t.testRun = undefined
    t.phase = 'queued'
  }
  private teamReady(t: Task) {
    return this.state.tasks.every(c => (c.parent !== t.id && c.teamRoot !== t.id) || c.archived ||
      (!this.jobs.has(c.id) && !this.busy.has(c.id) && (c.phase === 'failed' || c.phase === 'paused' ||
        (!c.teamInbox?.some(m => !m.passive) && ['review', 'done'].includes(c.phase)))))
  }
  pump() {
    if (this.quitting) return
    // Dependencies only point to earlier assignments. Propagate failure before summarizing.
    for (const t of [...this.state.tasks].reverse()) {
      if (t.archived || t.phase !== 'queued' || !t.after) continue
      const previous = this.task(t.after)
      if (!['failed', 'paused'].includes(previous.phase)) continue
      t.phase = 'failed'
      t.error = '前置任务 AG-' + previous.seq + ' 未完成，当前任务未启动。'
      t.messages.push({ role: 'system', text: t.error })
      this.cancelOutbox(t)
      this.cancelTeamMessages(t)
    }
    for (const t of this.state.tasks) {
      if (t.outbox?.length && ['review', 'done', 'team'].includes(t.phase) &&
          !t.archived && !this.jobs.has(t.id) && !this.busy.has(t.id)) {
        if (t.role === 'lead' && t.phase === 'team') t.coordinating = !t.summary
        this.deliverUserMessage(t, t.outbox.shift()!)
        if (!t.outbox.length) delete t.outbox
      }
    }
    for (const t of this.state.tasks) {
      if (t.phase === 'review' && t.role === 'worker' && t.teamInbox?.some(m => !m.passive) &&
          !t.archived && !this.jobs.has(t.id) && !this.busy.has(t.id))
        this.deliverTeamMessage(t)
    }
    for (const t of this.state.tasks) {
      if (t.auto && t.phase === 'team' && !t.archived && !this.jobs.has(t.id) && !this.busy.has(t.id)) {
        if (t.teamInbox?.some(m => !m.passive)) this.deliverTeamMessage(t)
        else if (t.agentPath && t.teamInbox?.length)
          this.startTurn(t, this.takeTeamNotes(t).join('\n'))
        else if ((t.agentPath ? !this.hasOutstanding(t) : this.teamReady(t)) || t.teamReports?.some(r => r.status === 'queued'))
          void this.run(t, true)
        continue
      }
      if (t.archived || t.role !== 'lead' || this.jobs.has(t.id) || this.busy.has(t.id)) continue
      if (t.phase === 'team' && t.teamInbox?.length) {
        t.coordinating = !t.summary
        this.deliverTeamMessage(t)
        continue
      }
      if (t.phase !== 'team') continue
      const group = this.state.tasks.filter((c) => c.parent === t.id)
      if (!group.length || !this.teamReady(t)) continue
      t.phase = 'queued'
      const request = t.messages.findLast(m => m.role === 'user')
      t.pending =
        prompts.summary +
        (request && request !== t.messages[0] ? prompts.request + request.text : t.teamTemplate ? prompts.original + t.messages[0].text : '') +
        prompts.members + JSON.stringify(teamResults(this.state, t))
      t.messages.push({ role: 'system', text: '各项任务均已返回，正在汇总。' })
    }
    for (const t of [...this.state.tasks].reverse()) {
      if (t.archived || t.phase !== 'queued' || this.jobs.has(t.id) || this.busy.has(t.id)) continue
      if (
        t.after &&
        (!['done', 'review'].includes(this.task(t.after).phase) || this.busy.has(t.after))
      )
        continue
      void this.run(t)
    }
  }
  private deleteBlocker(t: Task) {
    if (active(t.phase) || t.phase === 'team' || this.jobs.has(t.id) || this.busy.has(t.id) || this.cleaning.has(t.id))
      return '请等待当前任务结束。'
    if (t.parent && !this.state.tasks.find(p => p.id === t.parent)?.summary)
      return '请等协作任务结束。'
    if (this.state.tasks.some(c => c.after === t.id || c.parent === t.id))
      return '仍有关联会话，请先处理关联会话。'
  }
  private deleteSessions(tasks: Task[]) {
    const removing = new Set(tasks)
    const branches = new Map<Project, Set<string>>()
    // Keep deleted sessions' branches out of the picker without touching Git or worktrees.
    for (const t of tasks) {
      if (!t.branch || t.sharedWorkspace) continue
      const project = this.state.projects.find(p => p.id === t.project)
      if (!project) continue
      const names = branches.get(project) ?? new Set(project.hiddenBranches)
      branches.set(project, names.add(t.branch))
    }
    const remaining = this.state.tasks.filter(t => !removing.has(t))
    // Older records only have the current Codex session. A channel switch can
    // leave several underlying sessions attached to a single conversation.
    const sessions = (t: Task) => [...(t.compactSessions ?? []), ...(t.agent === 'codex' && t.session ? [t.session] : [])]
    const retained = new Set(remaining.flatMap(sessions))
    const lastSeq = this.state.lastSeq ?? this.state.tasks[0].seq
    this.db.exec('BEGIN')
    try {
      const enqueue = this.db.prepare('INSERT OR IGNORE INTO compact_cleanup VALUES (?,?)')
      for (const t of tasks) {
        for (const id of sessions(t)) if (!retained.has(id)) enqueue.run(compactHome(), id)
        this.db.prepare('DELETE FROM attachments WHERE task=?').run(t.id)
        this.db.prepare('DELETE FROM rewind_history WHERE task=?').run(t.id)
        this.drafts.remove(t.id)
        this.drafts.remove('side:' + t.id)
        closeSidechat(this, t.id, true)
      }
      this.writeState({ ...this.state, tasks: remaining, lastSeq, projects: this.state.projects.map(p =>
        branches.has(p) ? { ...p, hiddenBranches: [...branches.get(p)!] } : p) })
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.state.tasks = remaining
    this.state.lastSeq = lastSeq
    for (const [project, names] of branches) project.hiddenBranches = [...names]
    for (const t of tasks) {
      closeDevServer(t.id)
      this.release(t.id)
    }
    this.emit(this.state)
  }
  // Queue deletion in the same transaction as the chat. Do filesystem work
  // after commit, outside Electron, and retry after a lock timeout or restart.
  private async flushCompactCleanup() {
    while (this.compactCleanup) await this.compactCleanup
    if (this.quitting) return
    const home = compactHome()
    const pending = this.db.prepare('SELECT session FROM compact_cleanup WHERE home=? LIMIT 500').all(home)
    if (!pending.length) return
    const retained = new Set(this.state.tasks.flatMap(t => [t.session, ...(t.compactSessions ?? [])]))
    const ids = pending.map(row => String(row.session)).filter(id => !retained.has(id))
    if (!ids.length) return
    this.compactCleanup = cleanupCompact(this.host, home, ids).then(done => {
      if (this.quitting) return
      const clear = this.db.prepare('DELETE FROM compact_cleanup WHERE home=? AND session=?')
      for (const id of done) clear.run(home, id)
      if (done.length < ids.length) console.warn('Some Live Compact files are pending cleanup.')
    }).catch(() => console.warn('Live Compact cleanup deferred.')).finally(() => { this.compactCleanup = undefined })
    await this.compactCleanup
  }
  expireArchives(now = Date.now()) {
    if (this.quitting) return
    if (!this.state.archiveRetention) return this.flushCompactCleanup()
    const expired = this.state.tasks.filter(t => {
      const expiry = archiveExpiry(t, this.state.archiveRetention)
      return expiry !== undefined && now >= expiry && !t.pinned && !t.questions.length &&
        !t.teamInbox?.length && !t.outbox?.length && !activeDevServer(t.id) && !activeSidechat(this, t.id) &&
        !this.deleteBlocker(t)
    })
    if (expired.length) this.deleteSessions(expired)
    return this.flushCompactCleanup()
  }
  async command(op: string, d: any = {}, desktop = false): Promise<any> {
    if (this.quitting) throw Error('程序正在退出')
    if (op === 'discover') {
      this.scan ??= discover().finally(() => { this.scan = undefined })
      return this.scan
    }
    if (op === 'state') return this.state
    if (desktop && op === 'modelActivity') return this.links.get(d.id)?.modelActivity
    if (desktop && op === 'codexChannels') {
      if (d.action === 'test') return this.channels.test(d)
      if (d.action !== 'save' && d.action !== 'delete') throw Error('未知的渠道操作。')
      const affected = d.id ? this.state.tasks.filter(t =>
        t.workflow?.channel === d.id || t.workflow?.workerChannel === d.id || t.steps?.some(s => s.channel === d.id)) : []
      if (affected.some(t => active(t.phase) || t.phase === 'team' || this.jobs.has(t.id) || this.busy.has(t.id) || activeSidechat(this, t.id)))
        throw Error('该渠道有任务正在执行，请结束后再修改。')
      if (d.action === 'delete' && d.id) {
        const pending = affected.find(t => !t.archived && !t.folded &&
          (t.phase === 'plan' || (t.phase === 'ready' && t.teamTemplate)))
        if (pending) throw Error('AG-' + pending.seq + ' 的分工仍在使用该渠道，请先完成或归档任务。')
        const schedule = this.state.schedules?.find(s => s.enabled && scheduleChannel(this.state, s) === d.id)
        if (schedule) throw Error('定时任务「' + schedule.title + '」正在使用该渠道，请先暂停定时任务或更改项目默认渠道。')
      }
      const id = d.action === 'save' ? this.channels.save(d) : this.channels.remove(d.id)
      for (const t of affected) if (t.workflow?.channel === d.id) {
        this.release(t.id)
        t.models = undefined
      }
      this.state.codexChannels = this.channels.list()
      this.save()
      return id ?? true
    }
    if (desktop && op === 'projectGroup') return projectGroup(this, d)
    if (desktop && op === 'enhancementUpdates') {
      if (d.action === 'check') await this.enhancementUpdates.check()
      else if (d.action === 'automatic') this.enhancementUpdates.setAutomatic(d.enabled)
      else throw Error('未知的资源更新操作。')
      return true
    }
    if (desktop && op === 'modelEnhancement') {
      const modelEnhancement = updateEnhancement(this.state, d)
      this.writeState({ ...this.state, modelEnhancement })
      this.state.modelEnhancement = modelEnhancement
      this.emit(this.state)
      this.enhancementUpdates.poll()
      return true
    }
    if (desktop && op === 'memPalace') {
      const memory = this.memPalace
      switch (d.action) {
        case 'settings': {
          if (typeof d.enabled !== 'boolean' || typeof d.autoSave !== 'boolean') throw Error('记忆设置无效。')
          const memPalace = { enabled: d.enabled, autoSave: d.autoSave }
          this.writeState({ ...this.state, memPalace })
          this.state.memPalace = memPalace
          if (!memPalace.enabled) memory.pause()
          this.emit(this.state)
          return true
        }
        case 'graph':
        case 'team':
        case 'mine': {
          if (d.wing !== 'global') this.project(d.wing)
          if (d.action === 'team' && !this.state.memPalace?.enabled && d.op !== 'status' && d.op !== 'stop')
            throw Error('请先启用本地记忆。')
          return memory.manage(d, this.state.tasks)
        }
        case 'list': return memory.list(d)
        case 'save':
          if (d.wing !== 'global') this.project(d.wing)
          return memory.save(d)
        case 'remove': memory.remove(d.ids); return true
        case 'expire': memory.expire(d.id); return true
        case 'link': memory.link(d.a, d.b, d.label); return true
        case 'unlink': memory.unlink(d.a, d.b); return true
        case 'related': return memory.related(d.id)
        default: throw Error('未知的记忆操作。')
      }
    }
    if (desktop && op === 'liveCompact') {
      const liveCompact = compactSettings(d)
      this.writeState({ ...this.state, liveCompact })
      this.state.liveCompact = liveCompact
      this.emit(this.state)
      return true
    }
    if (desktop && op === 'freezeCompact') {
      const t = this.task(d.id)
      const link = this.links.get(t.id)
      if (!link?.compact || !this.hasLiveSession(t)) throw Error('当前会话未连接 Live Compact。')
      await freezeCompact(this.host, link.compact, link.session, d.frozen)
      if (this.links.get(t.id) === link) {
        t.liveCompact = compactStatus(link.compact, link.session)
        this.emit(this.state)
      }
      return true
    }
    if (desktop && op === 'notifications') {
      if ((d.key !== 'enabled' && d.key !== 'sound') || typeof d.value !== 'boolean')
        throw Error('无效的通知设置。')
      const notifications = { enabled: true, sound: true, ...this.state.notifications, [d.key]: d.value }
      this.writeState({ ...this.state, notifications })
      this.state.notifications = notifications
      this.emit(this.state)
      return true
    }
    if (desktop && op === 'archiveRetention') {
      if (d.days !== 0 && !archiveDays.includes(d.days)) throw Error('请选择有效的归档保留时间。')
      const archiveRetention = d.days ? {
        days: d.days, enabledAt: this.state.archiveRetention?.enabledAt ?? Date.now(),
      } : undefined
      this.writeState({ ...this.state, archiveRetention })
      this.state.archiveRetention = archiveRetention
      this.emit(this.state)
      return true
    }
    if (desktop && op === 'archiveWorkspaces')
      return archivedWorkspaces(this, d, id => this.release(id))
    if (desktop && op === 'localBranches') {
      const p = this.project(d.project)
      const branches = await localBranches(p)
      const hidden = archivedBranches(p, this.state.tasks)
      return branches.filter(b => !hidden.has(b.name))
    }
    if (desktop && op === 'draft') {
      if (d.id !== 'new-chat' && this.task(d.id).archived) throw Error('请先恢复已归档的会话。')
      if (d.action === 'load') {
        const main = this.drafts.load(d.id)
        return d.includeSide ? { ...main, side: this.drafts.load('side:' + d.id) } : main
      }
      if (d.action === 'save') return this.drafts.save(d.side ? 'side:' + d.id : d.id, d)
      throw Error('未知草稿操作。')
    }
    if (op === 'sidechat') {
      const result = await sidechat(this, d)
      if (desktop && d.action === 'send' && typeof d.draftVersion === 'string')
        this.drafts.remove('side:' + d.id, d.draftVersion)
      return result
    }
    if (op === 'issues') return issues(this.project(d.project))
    if (desktop && op === 'github') {
      const p = this.project(d.project)
      if (d.action === 'repo') await this.detectGit(p)
      return github(p, d)
    }
    if (desktop && op === 'githubRepos') return githubRepos(this, d)
    if (desktop && op === 'githubIntake') return githubIntake(this, d)
    if (desktop && op === 'githubWrite') return githubWrite(this.project(d.project), d)
    if (op === 'extensions') {
      if (d.scope === 'global') {
        if (!desktop) throw Error('请在应用设置中管理全局配置。')
        return extensions(undefined, d)
      }
      return extensions(this.project(d.project), d)
    }
    if (op === 'schedule') {
      if (d.action === 'run') return runSchedule(this, d.id)
      const id = editSchedule(this.state, d)
      this.save()
      return id
    }
    if (op === 'chat') {
      if (d.claudeMode !== undefined && (!desktop || d.agent !== 'claude' || !isClaudeMode(d.claudeMode)))
        throw Error('Claude 权限模式无效。')
      const images = this.attachments.validate(d.images)
      const text = d.text?.trim() || (images.length ? prompts.image : '')
      if (!text) throw Error('请输入消息。')
      const chat = this.create('chat', d.agent, '', text, 'worker', {
        codexMode: chatMode(d.mode),
        channel: d.agent === 'codex' ? this.channels.selection(d.channel) : undefined,
        workerChannel: d.auto ? this.channels.selection(d.workerChannel) : undefined,
      })
      chat.claudeMode = d.claudeMode
      if (d.auto) {
        chat.auto = {}
        chat.manual = !!d.manual
      }
      chat.pendingImages = chat.messages[0].images = this.attachments.store(chat.id, images)
      this.save()
      if (desktop && typeof d.draftVersion === 'string') this.drafts.remove('new-chat', d.draftVersion)
      this.pump()
      return chat.id
    }
    if (op === 'manageProject') {
      const p = this.state.projects.find(item => item.id === d.id)
      if (!p) throw Error('项目不存在。')
      if (d.action === 'rename') {
        const name = typeof d.name === 'string' ? d.name.trim() : ''
        if (!name || name.length > 80) throw Error('请输入 1 至 80 个字符的项目名称。')
        p.name = name
      } else if (d.action === 'pin') p.pinned = !p.pinned
      else if (d.action === 'hide' || d.action === 'restore') p.hidden = d.action === 'hide'
      else if (d.action === 'remove') {
        p.removed = true
        p.hidden = p.pinned = false
        for (const task of this.state.tasks) if (task.project === p.id) this.archive(task)
      } else throw Error('未知项目操作。')
      this.save()
      return true
    }
    if (op === 'add') {
      const p = await project(d.path)
      const known = this.state.projects.find((q) => q.path === p.path)
      if (known) {
        const upgrade = p.base && this.canUpgrade(known)
        if (known.removed || known.hidden || upgrade) {
          if (upgrade) known.base = p.base
          known.removed = false
          known.hidden = false
          this.save()
        }
        return known.id
      }
      this.state.projects.push(p)
      this.save()
      return p.id
    }
    if (op === 'claudeLogin') {
      if (this.logins.size) throw Error('登录已在进行中。')
      const file = cliPath('claude') || join(
        this.root,
        'node_modules',
        '@anthropic-ai',
        'claude-agent-sdk-' + process.platform + '-' + process.arch,
        process.platform === 'win32' ? 'claude.exe' : 'claude',
      )
      const child = spawn(file, ['auth', 'login'], {
        cwd: this.dir,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env, PATH: dirname(file) + delimiter + macPath() },
      })
      this.logins.add(child)
      try {
        await deadline(
          new Promise<void>((resolve, reject) => {
            child.on('error', reject)
            child.on('exit', (code) =>
              code === 0 ? resolve() : reject(Error('Claude 登录未完成，请检查浏览器授权。')),
            )
          }),
          180000,
          'Claude 登录',
        )
      } finally {
        child.kill()
        this.logins.delete(child)
      }
      return true
    }
    if (op === 'probe' || op === 'codexLogin') {
      const link = new Link(this.agent(op === 'codexLogin' ? 'codex' : d.id), this.dir, this.root, this.host, {
        update: () => {},
      })
      this.probes.add(link)
      try {
        return await link.init(op === 'codexLogin' ? 'chat-gpt' : undefined)
      } finally {
        link.close()
        this.probes.delete(link)
      }
    }
    if (op === 'workflow') {
      const p = this.project(d.project)
      if (p.id === 'chat') throw Error('请选择项目。')
      const workflow = this.workflow(d.workflow)
      if (!p.base && workflow.setupCommand) throw Error('工作区初始化需要 Git 仓库。')
      if (workflow.baseBranch) await localHead(p, workflow.baseBranch)
      if (this.quitting || p.removed) throw Error('项目不可用。')
      workflow.channel = this.channels.selection(workflow.channel)
      workflow.workerChannel = this.channels.selection(workflow.workerChannel)
      p.workflow = workflow
      this.save()
      return
    }
    if (op === 'create') {
      if (d.project === 'chat') throw Error('请选择项目。')
      const p = this.project(d.project)
      if (d.text !== undefined && typeof d.text !== 'string') throw Error('任务描述无效。')
      if (d.github && (!desktop || d.team || d.auto || d.template))
        throw Error('GitHub 导入请使用桌面端单 Agent 任务。')
      if (d.template && (!d.team || d.auto)) throw Error('不支持的任务模式。')
      const workflow = this.workflow(d.workflow, d.github ? {
        rules: p.workflow?.rules, workerRules: p.workflow?.workerRules,
        codexMode: 'read-only',
      } : p.workflow)
      if (d.github) {
        workflow.setupCommand = undefined
        workflow.baseBranch = undefined
      }
      if (!p.base && workflow.setupCommand) throw Error('工作区初始化需要 Git 仓库。')
      if (workflow.baseBranch) await localHead(p, workflow.baseBranch)
      const imported = d.github ? await prepareGitHubTask(p, d.github) : undefined
      if (this.quitting || p.removed) throw Error('项目不可用。')
      const template = d.template ? this.userSteps(d.template) : undefined
      if (template) {
        workflow.executor = undefined
        workflow.model = undefined
      }
      const leadOnly = d.team && !d.auto
      const agent = (d.team || d.auto ? workflow.planner : workflow.executor) || d.agent
      if (d.claudeMode !== undefined && (!desktop || agent !== 'claude' || leadOnly || d.github || !isClaudeMode(d.claudeMode)))
        throw Error('Claude 权限模式无效。')
      if (d.auto && agent === 'codex' && workflow.codexMode === 'read-only' && workflow.executor && workflow.executor !== 'codex') {
        workflow.executor = 'codex'
        workflow.model = undefined
      }
      if (d.geminiWorker) {
        if (!d.auto || d.manual || !cliPath('gemini') || (agent === 'codex' && workflow.codexMode === 'read-only'))
          throw Error('当前任务无法使用 Gemini CLI 执行子任务。')
        workflow.executor = 'gemini'
        workflow.model = undefined
      }
      workflow.channel = agent === 'codex' ? this.channels.selection(workflow.channel) : undefined
      const codexWorkers = template ? template.some(step => step.agent === 'codex')
        : (d.team || d.auto) && (!workflow.executor || workflow.executor === 'codex')
      workflow.workerChannel = codexWorkers ? this.channels.selection(workflow.workerChannel) : undefined
      if (((d.team || d.auto) && !workflow.executor) || (!leadOnly && agent === 'codex') || workflow.executor === 'codex')
        workflow.codexMode ??= defaultTaskMode
      const images = this.attachments.validate(d.images)
      const text = d.text?.trim() || (images.length ? prompts.image : '')
      const t = this.create(p.id, agent, d.title || '', text, leadOnly ? 'lead' : 'worker', workflow)
      t.claudeMode = d.claudeMode
      if (d.auto) {
        t.auto = {}
        t.model = workflow.plannerModel
      }
      if (imported) {
        t.github = imported.source
        t.pr = imported.pull
      }
      t.manual = !!d.manual
      if (template) {
        t.teamTemplate = true
        t.steps = template
      }
      if (text) {
        if (!desktop && d.mobileLimit) {
          t.mobileCreatedMode = d.mobileLimit
          t.messages[0].mobileLimit = d.mobileLimit
        }
        t.pendingImages = t.messages[0].images = this.attachments.store(t.id, images)
        this.prepareTemplate(t)
      } else {
        // Open the selected checkout now, but wait for a request before running setup or an agent.
        this.busy.add(t.id)
        try {
          await workspace(t, p, this.dir, undefined, () => this.writeState(this.state))
        } catch (error) {
          if (!t.checkoutPending) {
            this.state.tasks = this.state.tasks.filter(task => task !== t)
            this.save()
            throw error
          }
          // Keep the blank task and its template. The first send retries this checkout.
          t.error = message(error)
        } finally {
          this.busy.delete(t.id)
        }
      }
      this.save()
      this.pump()
      return t.id
    }
    const t = this.task(d.id)
    if (this.cleaning.has(t.id)) throw Error('工作区正在清理，请稍后重试。')
    if (op === 'session') {
      const archiving = d.action === 'archive' || d.action === 'fold'
      if (d.action === 'rename') {
        const title = typeof d.title === 'string' ? d.title.trim() : ''
        if (!title || title.length > 100) throw Error('会话名称应为 1 到 100 个字符。')
        t.title = title
      } else if (d.action === 'pin') {
        if (t.archived) throw Error('请先恢复已归档的会话。')
        t.pinned = !t.pinned
      } else if (archiving) {
        this.archive(t)
        // Completed teams still own their members, even after coordination stops.
        if (!t.parent) {
          for (const member of this.state.tasks) if ((member.teamRoot ?? member.parent) === t.id) this.archive(member)
        }
      } else if (d.action === 'restore') {
        this.restore(t)
      } else if (d.action === 'delete') {
        const blocker = this.deleteBlocker(t)
        if (blocker) throw Error(blocker)
        if (!t.archived || d.confirm !== t.id) throw Error('请先归档，再确认删除会话。')
        this.deleteSessions([t])
        await this.flushCompactCleanup()
        return true
      } else throw Error('未知会话操作。')
      this.save()
      if (archiving) this.pump()
      return true
    }
    if (op === 'refresh' && (t.archived || t.folded)) return
    if (t.archived && op !== 'path') throw Error('请先恢复已归档的会话。')
    if (desktop && op === 'stop') return this.stopTask(t)
    if (desktop && op === 'messageImage') return this.attachments.get(t.id, d.imageId)
    if (desktop && op === 'rewindHistory') return readRewind(this.db, t.id, d.key, d.offset)
    if (desktop && op === 'forkOptions')
      return forkOptions({ task: t, project: this.project(t.project) }, d.index)
    if (desktop && op === 'fork') {
      const id = await forkSession(this, t, d)
      this.save()
      this.pump()
      return id
    }
    if (op === 'devserver') return devserver(t, d)
    if (desktop && op === 'fileReferences') return files(op, t, {})
    if (desktop && op === 'replyPath') return files(op, t, d)
    if (['fileList', 'fileArtifacts', 'fileRead', 'fileSave', 'filePath'].includes(op))
      return files(op, t, d)
    if (op === 'teamAdd') {
      if (t.agentPath) throw Error('请向主助手发送补充要求来分派工作。')
      if ((!t.auto && t.role !== 'lead') || t.summary || !(t.phase === 'team' || t.coordinating))
        throw Error('仅可向协作中的团队添加成员。')
      if (!this.slots(t)) throw Error('团队剩余名额不足。')
      if (typeof d.text !== 'string' || !d.text.trim() || d.text.length > 24000) throw Error('请输入任务说明。')
      const child = this.create(t.project, d.agent, '', d.text.trim(), 'worker', this.memberWorkflow(t, d))
      this.attachMember(t, child)
      t.messages.push({role: 'system', text: '已添加 AG-' + child.seq + ' · ' + child.title})
      this.save()
      this.pump()
      return child.id
    }
    if (op === 'path') return t.cwd
    if (op === 'answer') {
      const q = t.questions.find(q => q.id === d.key)
      if (!q || t.phase !== 'waiting') throw Error('此问题已过期，请刷新。')
      this.finishQuestion(t, q.id, validateAnswer(q.fields, d.action, d.content))
      this.save()
      return true
    }
    const followUp = op === 'send' && (t.phase === 'running' || (t.auto && t.phase === 'team' && !this.jobs.has(t.id)))
    if (this.busy.has(t.id) || (!followUp && (active(t.phase) || this.jobs.has(t.id) || t.phase === 'team')))
      throw Error('任务正在执行，请稍后重试。')
    this.busy.add(t.id)
    let consumedDraft: string | undefined
    try {
      if (desktop && op === 'rewind') {
        const link = this.links.get(t.id)
        const timeline = link && this.timelines.get(link)
        if (!link || !timeline || !this.hasLiveSession(t) || !rewindable(t) || t.phase !== 'review' ||
            t.folded || t.rewindPending || t.teamInbox?.length || t.pendingImages?.length || t.questions.length ||
            t.updated !== d.updated || activeSidechat(this, t.id)) throw Error('当前会话无法回退，请检查连接和任务状态。')
        const cursor = timeline.target(d.index, d.token)
        t.rewindPending = cursor
        this.save()
        try {
          await link.rewind(cursor)
          if (t.rewindPending || !t.session) throw Error('适配器没有确认回退位置。')
          return true
        } catch (e: any) {
          if (t.rewindPending) {
            if (Number.isInteger(e.code)) delete t.rewindPending
            else { this.release(t.id); uncertainRewind(t) }
          } else if (t.session) return true
          throw e
        }
      } else if (desktop && op === 'setupSettings') {
        if (t.role !== 'worker' || !t.cwd || !t.branch || t.github ||
            !t.setupRun || !['failed', 'cancelled'].includes(t.setupRun.status) ||
            !['paused', 'failed'].includes(t.phase) || typeof d.setupCommand !== 'string')
          throw Error('只能修改尚未成功的初始化命令。')
        t.workflow = this.workflow({ setupCommand: d.setupCommand }, t.workflow)
        if (!t.workflow.setupCommand) {
          t.setupRun = undefined
          t.messages.push({ role: 'system', text: '已跳过工作区初始化。发送新指令即可开始。' })
        }
        return true
      } else if (op === 'launch') {
        if (t.phase !== 'plan') throw Error('计划已经启动。')
        this.launch(t, d.steps ? this.userSteps(d.steps, t.auto ? this.maxWorkers : 6) : undefined)
      } else if (op === 'send') {
        if (t.phase === 'plan') throw Error('请先确认分工。')
        const inactive = t.agentPath && this.inactiveOwner(t)
        if (inactive) throw Error('请先恢复并继续运行上级会话 ' + inactive.agentPath + '，再给此成员发送任务。')
        if (t.parent) {
          const root = this.task(t.teamRoot ?? t.parent)
          if (root.auto && !followUp && this.busy.has(root.id)) throw Error('主助手正在处理请求，请稍后重试。')
          if (!canWakeWorker(root, t)) throw Error('当前成员权限超出主助手权限，请向主助手发送任务。')
        }
        if (!(t.agentPath && t.agent === 'gemini')) this.agent(t.agent)
        const item = this.sendMessage(t, d, desktop)
        const draftVersion = desktop && typeof d.draftVersion === 'string' ? d.draftVersion : undefined
        const sending = item && this.flushOutbox(t, { item, draftVersion })
        if (sending) {
          const error = await sending
          if (error) throw error
        }
        consumedDraft = draftVersion
      } else if (desktop && op === 'analyzeIssue') {
        if (t.phase !== 'paused' || t.cwd || t.session || t.github?.kind !== 'issue' ||
            t.agent !== 'codex' || t.workflow?.codexMode !== 'read-only' || !t.pending)
          throw Error('此 Issue 已处理或不再可用。')
        t.phase = 'queued'
      } else if (desktop && op === 'switchChannel') {
        if (t.archived || t.folded) throw Error('当前会话无法切换渠道。')
        if (!d.worker && activeSidechat(this, t.id)) throw Error('请先结束侧聊再切换渠道。')
        const channel = this.channels.selection(d.channel)
        if (d.worker && (t.auto || t.role === 'lead')) {
          t.workflow = { ...t.workflow, workerChannel: channel ?? (t.parent ? '' : undefined) }
        } else if (!d.worker && t.agent === 'codex') {
          if (channel === t.workflow?.channel) return
          // Codex pins a persisted thread to its provider. Custom channels share
          // one provider ID, but crossing the default boundary needs a new thread.
          if (t.session && (!!channel !== !!t.workflow?.channel || t.supportsResume === false)) {
            t.forkContext = recentConversation(t).map(m => m.role + ' ' + m.text).join('\n')
            t.workflow = { ...t.workflow, codexMode: initialCodexMode(t) }
            t.session = undefined
            t.messages.push({ role: 'system', text: '已切换渠道，下一轮将使用新的 Codex 会话并带上最近的对话文本。' })
          }
          this.release(t.id)
          t.workflow = { ...t.workflow, channel }
          t.models = undefined
          t.contextUsage = t.turnUsage = undefined
        } else throw Error('仅支持切换 Codex 渠道。')
      } else if (desktop && op === 'chatMode') {
        const valid = t.agent === 'claude' ? isClaudeMode(d.mode) || (!t.session && d.mode === undefined) : isCodexMode(d.mode)
        if (!supportsModeSwitch(t) || t.phase === 'plan' || !valid)
          throw Error('当前会话无法使用此权限模式。')
        if (t.auto && !this.teamReady(t)) throw Error('成员正在执行任务，请稍后再切换权限。')
        if (t.session) {
          try {
            const link = await this.connect(t, 'switchMode')
            await this.setPermission(t, link, d.mode)
          } catch (error) {
            // Do not reuse a connection whose effective permissions are uncertain.
            this.release(t.id)
            throw error
          }
        } else {
          // An interrupted first connection or a detached session starts fresh on send.
          t.controls = t.controls?.filter(c => c.kind !== 'mode')
        }
        if (t.agent === 'claude') t.claudeMode = d.mode
        else t.workflow = { ...t.workflow, codexMode: d.mode }
      } else if (op === 'model' || op === 'config' || op === 'loadControls') {
        if (op === 'loadControls' && (t.controls != null || !t.session || t.agent !== 'codex')) return
        if (op === 'model' && !t.models?.some((m) => m.id === d.model))
          throw Error('模型不可用。')
        if (op === 'config' && !t.controls?.some((c) =>
          c.key === d.key && c.kind === 'reasoning' &&
          c.options.some((o) => o.id === d.value)
        )) throw Error('此选项已不可用。')
        try {
          const link = await this.connect(t, true)
          if (op === 'model') {
            Object.assign(t, await link.setModel(d.model))
            if (independentTask(t) && t.model && t.model === d.model) {
              const defaults = this.state.chatModelDefaults ??= {}
              defaults[t.agent] = t.model
            }
            t.contextUsage = t.turnUsage = undefined
          } else if (op === 'config') {
            const control = t.controls?.find((c) => c.key === d.key)
            if (control?.kind !== 'reasoning') throw Error('思考强度选项已变化。')
            Object.assign(t, await link.setControl(control, d.value))
            if (control?.kind === 'reasoning' && t.controls?.some(c =>
              c.kind === 'reasoning' && c.key === control.key && c.value === d.value
            )) {
              const defaults = this.state.reasoningDefaults ??= {}
              const prior = defaults[t.agent] ?? []
              defaults[t.agent] = [...prior.filter(c => c.key !== control.key), { key: control.key, value: d.value }]
            }
          }
        } finally {
          const link = this.links.get(t.id)
          if (!link?.session) this.release(t.id)
        }
      } else if (op === 'refresh') {
        if (!t.pr) throw Error('没有关联的 PR。')
        t.pr = await pull(t)
        if (t.folded || t.archived || t.prTracking || !this.state.agents.some(a => a.id === t.agent)) return
        if (t.pr.state === 'MERGED') t.phase = 'done'
        else await routeFeedback(t, () => this.quitting)
      } else throw Error('未知操作')
    } finally {
      this.busy.delete(t.id)
      if (op !== 'loadControls') t.updated = Date.now()
      // Persist the accepted message before consuming this version of the editor.
      this.save()
      if (consumedDraft !== undefined) this.drafts.remove(t.id, consumedDraft)
      this.pump()
    }
  }
  shutdown() {
    this.quitting = true
    this.enhancementUpdates.stop()
    this.memPalace.close()
    this.preview?.detach()
    closeDevServers()
    closeSidechats(this)
    for (const child of this.logins) child.kill()
    for (const probe of this.probes) probe.close()
    for (const t of this.state.tasks) this.interrupt(t)
    for (const link of this.links.values()) {
      link.cancel()
      link.close()
    }
    this.links.clear()
    this.save()
  }
}
