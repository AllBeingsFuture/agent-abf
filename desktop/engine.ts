import { autoPrompt, parallelPrompt, planPrompt, prompts, teamMessage, workerPolicy, worktreePolicy } from './prompts.js'
import { projectMemory, memoryContext } from './projectMemory.js'
import { projectGroup } from './projectGroups.js'
import { insights } from './insights.js'
import { changes } from './changes.js'
import { NoticeFeed, editNotices } from './notices.js'
import { questionForm, validateAnswer, type AnswerResult } from './questions.js'
import { AgentActivity } from './activity.js'
import { Timeline, rewindable, uncertainRewind, readRewind } from './rewind.js'
import { sidechat, closeSidechat, closeSidechats, activeSidechat } from './sidechat.js'
import { devserver, closeDevServer, closeDevServers } from './devserver.js'
import { defaultTaskMode, initialCodexMode, isCodexMode, readMode } from './permissions.js'
import { roster, teamPrompt, outgoing, parsePlan, assignment, teamVerification } from './team.js'
import { prepareCompetition, queueComparison, comparisonPrompt } from './competition.js'
import { Attachments } from './attachments.js'
import { Drafts } from './drafts.js'
import { UsageLedger } from './usage.js'
import { forkOptions, forkSession } from './forks.js'
import { automationOptions, routeFeedback, WorkspaceCommands } from './automation.js'
import type { PreviewAgent } from './previewAgent.js'
import type { Followup } from './shared.js'
import { files, cleanupTree } from './files.js'
import { archivedWorkspaces } from './archive.js'
import { sessionHistory } from './history.js'
import { extensions } from './extensions.js'
import { issues } from './issues.js'
import { github, prepareGitHubTask } from './github.js'
import { previewPull, trackPull, trackedPull } from './pullTracking.js'
import { githubIntake } from './githubIntake.js'
import { githubRepos } from './githubRepos.js'
import { githubWrite } from './githubWrite.js'
import { mobile, closeMobile } from './mobile.js'
import { terminal, closeTerminal, closeTerminals } from './terminal.js'
import { editSchedule, runSchedule } from './schedules.js'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { dirname, join, isAbsolute } from 'node:path'
import { mkdirSync, existsSync, accessSync, constants } from 'node:fs'
import { Link, macPath, deadline } from './acp.js'
import { cliPath, discover } from './discovery.js'
import { project, workspace, diff, diffSnapshot, deliver, pull, localBranches, localHead } from './git.js'
import type { Workflow, State, Task, Phase, Project } from './shared.js'

export { parsePlan } from './team.js'
const message = (e: any) => String(e?.message || e).slice(0, 1200)
const active = (p: Phase) => ['running', 'waiting', 'queued'].includes(p)
export class Engine {
  db: DatabaseSync
  private notices: NoticeFeed
  private attachments: Attachments
  private drafts: Drafts
  private usage: UsageLedger
  private commands = new WorkspaceCommands()
  state: State
  links = new Map<string, Link>()
  private timelines = new WeakMap<Link, Timeline>()
  private idle = new Map<string, NodeJS.Timeout>()
  jobs = new Set<string>()
  resolving = new Map<string, (id: string | null) => void>()
  private questions = new Map<string, (answer: AnswerResult) => void>()
  timer?: NodeJS.Timeout
  quitting = false
  detached = false
  busy = new Set<string>()
  cleaning = new Set<string>()
  private steering = new Map<string, Promise<void>>()
  logins = new Set<ReturnType<typeof spawn>>()
  scan?: ReturnType<typeof discover>
  probes = new Set<Link>()
  constructor(
    public dir: string,
    public root: string,
    public host: string,
    public emit: (s: State) => void,
    private preview?: PreviewAgent,
  ) {
    this.db = new DatabaseSync(join(dir, 'relay.db'))
    this.attachments = new Attachments(this.db)
    this.drafts = new Drafts(this.db, this.attachments)
    this.usage = new UsageLedger(this.db)
    this.db.exec(
      'PRAGMA journal_mode=WAL;CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, data TEXT)',
    )
    this.db.exec('CREATE TABLE IF NOT EXISTS rewind_history(task TEXT, id TEXT, at INTEGER, body TEXT, PRIMARY KEY(task,id))')
    const row = this.db.prepare('SELECT data FROM state WHERE id=1').get()
    this.state = row
      ? JSON.parse(row.data as string)
      : {
          agents: [
            { id: 'codex', name: 'Codex' },
            { id: 'claude', name: 'Claude Code' },
          ],
          projects: [],
          tasks: [],
          gh: false,
        }
    this.state.gh = macPath()
      .split(':')
      .some((p) => existsSync(join(p, 'gh')))
    for (const p of this.state.projects) {
      if ('gitlabIntake' in p) delete p.gitlabIntake
      if ('gitlabServer' in p) delete p.gitlabServer
    }
    for (const t of this.state.tasks) {
      // Preserve the pinned commit and delivery restrictions of old imports.
      const saved = t as Task & { gitlab?: Task['legacyImport']; gitlabWatch?: unknown }
      if (saved.gitlab) t.legacyImport = saved.gitlab
      delete saved.gitlab
      delete saved.gitlabWatch
      delete t.rewindPoints
      if (t.rewindPending) uncertainRewind(t)
      delete t.suggestions
      delete t.agentNotices
      if (active(t.phase)) {
        delete t.steerTurn
        this.commands.stop(t)
        t.phase = 'paused'
        t.approvals = []
      }
    }
    for (const t of this.state.tasks) if (t.phase === 'paused') this.finishReview(t)
    this.notices = new NoticeFeed(this.state)
    this.pump()
    this.save()
  }
  save() {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.quitting) this.notices.observe(this.state)
    this.db.prepare('INSERT OR REPLACE INTO state VALUES (1,?)').run(JSON.stringify(this.state))
    this.emit(this.state)
  }
  notify() {
    if (!this.timer) this.timer = setTimeout(() => this.save(), 75)
  }
  async checkNotices() {
    if (this.quitting) return
    if (this.notices.observe(this.state)) this.save()
    const candidates = this.state.tasks.filter(t => !t.archived && !t.folded && t.phase === 'review' &&
      t.pr?.state === 'OPEN' && t.pr.ci === 'passed' && t.pr.review === 'APPROVED' &&
      t.notifiedReady !== t.pr.number + ':' + t.pr.headRefOid)
    if (!candidates.length) return
    const { stats } = await insights({ ...this.state, tasks: candidates })
    if (!this.quitting && this.notices.ready(this.state, stats)) this.save()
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
    if (id === 'chat') return { id, name: '独立聊天', path: join(this.dir, 'chats'), base: '' }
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
    const { codexMode, planner, executor, reviewer, rules, plannerRules, workerRules, reviewerRules,
      baseBranch, autoReview, maxFixes = 1 } = { ...defaults, ...value }
    if (codexMode !== undefined && !isCodexMode(codexMode)) throw Error('Codex 权限模式无效。')
    for (const id of [planner, executor, reviewer]) if (id) this.agent(id)
    const model = value.model ?? (defaults.executor === executor ? defaults.model : undefined)
    const plannerModel = value.plannerModel ?? (defaults.planner === planner ? defaults.plannerModel : undefined)
    const reviewerModel = value.reviewerModel ?? (defaults.reviewer === reviewer ? defaults.reviewerModel : undefined)
    if (!Number.isInteger(maxFixes) || maxFixes < 0 || maxFixes > 3)
      throw Error('自动修复次数必须为 0 到 3。')
    if ([rules, plannerRules, workerRules, reviewerRules].some(v =>
      v != null && (typeof v !== 'string' || v.length > 12000)))
      throw Error('每组规则最多 12000 个字符。')
    if ([model, plannerModel, reviewerModel].some(v => v != null && (typeof v !== 'string' || v.length > 512)))
      throw Error('模型名称无效。')
    if (baseBranch != null && (typeof baseBranch !== 'string' || baseBranch.length > 1024))
      throw Error('请选择有效的本地分支。')
    return {
      codexMode,
      planner: planner || undefined,
      executor: executor || undefined,
      reviewer: reviewer || undefined,
      rules: rules?.trim() || undefined,
      plannerRules: plannerRules?.trim() || undefined,
      workerRules: workerRules?.trim() || undefined,
      reviewerRules: reviewerRules?.trim() || undefined,
      baseBranch: baseBranch || undefined,
      model: model?.trim() || undefined,
      plannerModel: plannerModel?.trim() || undefined,
      reviewerModel: reviewerModel?.trim() || undefined,
      autoReview: autoReview === true,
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
  ) {
    const owner = this.project(project)
    this.agent(agent)
    const t: Task = {
      id: randomUUID(),
      folded: owner.removed || undefined,
      seq: (this.state.lastSeq ?? this.state.tasks[0]?.seq ?? 0) + 1,
      project,
      agent,
      title: title.trim().slice(0, 100) || text.slice(0, 40),
      role,
      workflow,
      model: role === 'lead' ? workflow?.plannerModel
        : role === 'reviewer' ? (!workflow?.reviewer || workflow.reviewer === agent ? workflow?.reviewerModel : undefined)
        : !workflow?.executor || workflow.executor === agent ? workflow?.model : undefined,
      phase: 'queued',
      pending: text,
      updated: Date.now(),
      messages: [{ role: 'user', text }],
      approvals: [],
      cwd: '',
      branch: '',
      base: '',
      start: '',
    }
    this.state.lastSeq = t.seq
    this.state.tasks.unshift(t)
    return t
  }
  private sessionInstructions(t: Task) {
    const roleRules = t.role === 'reviewer' || t.competition ? t.workflow?.reviewerRules
      : t.role === 'lead' ? t.workflow?.plannerRules : t.workflow?.workerRules
    return [
      t.workflow?.rules && prompts.projectRules + t.workflow.rules,
      t.auto && t.workflow?.plannerRules && prompts.roleRules + t.workflow.plannerRules,
      roleRules && prompts.roleRules + roleRules,
      t.scheduleId && t.workflow?.codexMode === 'read-only' &&
        prompts.scheduled,
      t.role === 'worker' && !t.competition && workerPolicy,
      t.role === 'worker' && !t.competition && t.branch && worktreePolicy,
    ].filter(Boolean).join('\n\n')
  }
  recordUsage(t: Task, agent: string, model: string | undefined, tokens?: import('./usageTypes.js').ReportedTokens) {
    if (this.quitting || !this.state.tasks.includes(t)) return
    // A statistics failure must not turn a completed prompt into a retry.
    try { this.usage.record(t.id, agent, model, tokens) }
    catch { console.warn('用量统计写入失败。') }
  }
  hasLiveSession(t: Task) {
    const link = this.links.get(t.id)
    return !!link && !!link.session && link.session === t.session && !link.closed && !link.conn.signal.aborted
  }
  async connect(t: Task, configuring = false) {
    const old = this.links.get(t.id)
    if (old?.session && !old.closed && !old.conn.signal.aborted) return old
    old?.close()
    const activity = new AgentActivity(t)
    delete t.rewindPoints
    const timeline = rewindable(t) ? new Timeline(t) : undefined
    let lastMessageId: string | undefined
    const link = new Link(
      this.agent(t.agent),
      t.cwd,
      this.root,
      this.host,
      {
        cursors: !!timeline,
        usage: tokens => this.recordUsage(t, t.agent, t.model, tokens),
        update: (u) => {
          if (this.links.get(t.id) !== link) return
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
              lastMessageId = undefined
            } catch {
              if (active(t.phase)) this.stop(t)
              else this.release(t.id)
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
            if (active(t.phase)) t.lastActivity = Date.now()
            this.notify()
            return
          }
          if (!active(t.phase)) return
          t.lastActivity = Date.now()
          if (u.sessionUpdate === 'usage_update') {
            t.contextUsage = { used: u.used, size: u.size }
          } else if (u.sessionUpdate === 'user_message_chunk' && u.content.type === 'text') {
            const user = t.messages.findLast(m => m.role === 'user' && !m.steered)
            if (user?.text === t.pending && user.text && u.content.text.endsWith(user.text))
              timeline?.entity('user_message', u.messageId, user)
          } else if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text') {
            const text = this.preview?.chunk(t.id, u.content.text) ?? u.content.text
            if (!text) return
            const last = t.messages.at(-1)
            if (last?.role === 'agent' && (!u.messageId || !lastMessageId || u.messageId === lastMessageId)) last.text += text
            else t.messages.push({ role: 'agent', agent: t.agent, text })
            if (u.messageId) lastMessageId = u.messageId
            timeline?.entity('agent_message', u.messageId, t.messages.at(-1))
          } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
            const key = u.toolCallId
            const old = t.messages.findLast(m => m.role === 'tool' && m.key === key)
            const message: Task['messages'][number] = old ?? { key, role: 'tool', text: '' }
            const split = message.text.lastIndexOf(' · ')
            const title = u.title || message.text.slice(0, split) || '工具'
            const status = u.status
              ? { failed: '失败', completed: '完成', pending: '准备中', in_progress: '执行中' }[u.status]
              : split < 0 ? '准备中' : message.text.slice(split + 3)
            const clip = (text: string) => text.length > 8192 ? text.slice(0, 8192) + '\n…（已截断）' : text
            message.text = clip(title) + ' · ' + status
            message.toolKind = u.kind ?? message.toolKind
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
          if (this.quitting || !active(t.phase) || this.links.get(t.id) !== link || signal.aborted || t.approvals.length >= 12)
            return { action: 'cancel' }
          let form
          try { form = questionForm(request) }
          catch (e) {
            t.messages.push({ role: 'system', text: message(e) })
            this.notify()
            return { action: 'decline' }
          }
          const id = randomUUID()
          t.approvals.push({ ...form, id, choices: [] })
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
        ask: (q) =>
          new Promise((resolve) => {
            if (!active(t.phase) || this.quitting || this.links.get(t.id) !== link) {
              resolve(null)
              return
            }
            const id = randomUUID()
            t.approvals.push({
              id,
              title: q.toolCall.title || '请求操作权限',
              detail: JSON.stringify(
                q.toolCall.rawInput || q.toolCall.content || '',
                null,
                2,
              ).slice(0, 5000),
              choices: q.options.map((o) => ({ id: o.optionId, name: o.name })),
            })
            t.phase = 'waiting'
            this.resolving.set(id, resolve)
            this.save()
          }),
      },
      initialCodexMode(t),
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
    const wanted = t.model
    const efforts = t.controls?.filter(c => c.kind === 'reasoning') ?? []
    const info = await link.start(t.cwd, t.session, this.sessionInstructions(t))
    Object.assign(t, info)
    t.supportsResume = link.load
    if (wanted && wanted !== t.model && info.models.some((x) => x.id === wanted)) {
      Object.assign(t, await link.setModel(wanted))
    }
    if (t.proposalBase && !configuring && wanted && wanted !== t.model) {
      t.model = wanted
      throw Error('此方案的模型 ID 不可用，请切换模型后重试。')
    }
    if (!configuring && wanted && wanted !== t.model) {
      t.messages.push({ role: 'system', text: '适配器未提供模型 ' + wanted +
        '，本次使用' + (t.model ? ' ' + t.model : '适配器默认模型') + '。' })
    }
    const mode = t.controls?.find(c => c.kind === 'mode')
    if (mode && (t.role !== 'worker' || (t.scheduleId && t.workflow?.codexMode === 'read-only'))) {
      const safe = readMode(mode)
      if (safe && mode.value !== safe) Object.assign(t, await link.setControl(mode, safe))
    }
    if (t.scheduleId) t.scheduleMode ??= t.controls?.find(c => c.kind === 'mode')?.value ?? ''
    if (t.model === wanted) {
      for (const prior of efforts) {
        const control = t.controls?.find(c => c.kind === 'reasoning' && c.key === prior.key)
        if (control && control.value !== prior.value && control.options.some(o => o.id === prior.value))
          Object.assign(t, await link.setControl(control, prior.value))
      }
    }
    this.save()
    return link
  }
  private finishQuestion(t: Task, id: string, result: AnswerResult) {
    const resolve = this.questions.get(id)
    if (!resolve) throw Error('此问题已过期，请刷新。')
    this.questions.delete(id)
    t.approvals = t.approvals.filter(q => q.id !== id)
    if (!t.approvals.length && t.phase === 'waiting') t.phase = 'running'
    t.lastActivity = Date.now()
    resolve(result)
  }
  clear(t: Task) {
    for (const q of t.approvals) {
      this.questions.get(q.id)?.({ action: 'cancel' })
      this.questions.delete(q.id)
      this.resolving.get(q.id)?.(null)
      this.resolving.delete(q.id)
    }
    t.approvals = []
  }
  stop(t: Task) {
    delete t.steerTurn
    delete t.rewindPoints
    this.commands.stop(t)
    this.preview?.stop(t)
    this.unpark(t.id)
    t.phase = 'paused'
    this.finishReview(t)
    this.clear(t)
    const link = this.links.get(t.id)
    if (link) {
      link.cancel()
      this.links.delete(t.id)
      setTimeout(() => link.close(), 300)
    }
  }
  plan(t: Task) {
    const executor = t.workflow?.executor
    const list = executor ? [executor] : ['codex', 'claude', t.agent]
    return planPrompt(executor || t.agent, list, t.pending)
  }
  private slots(t: Task) {
    return 6 - this.state.tasks.filter(c => c.parent === t.id).length
  }
  launch(t: Task) {
    if (!t.steps?.length || t.phase !== 'plan') throw Error('计划已执行或为空。')
    if (t.steps.length > this.slots(t)) throw Error('每组最多 6 个子任务。')
    if (t.auto && t.steps.some(s => s.after)) throw Error('自动编排只支持独立分派。')
    for (const step of t.steps) this.agent(step.agent)
    const made: Task[] = []
    const images = (t.competition || t.teamTemplate || t.auto) && t.pendingImages
      ? this.attachments.load(t.id, t.pendingImages).map((data, i) => ({ data, preview: t.pendingImages![i].preview }))
      : []
    for (const step of t.steps) {
      const options = t.competition ? { ...t.workflow, executor: step.agent, model: step.model } : t.workflow
      const child = this.create(t.project, step.agent, step.title, step.brief, 'worker', options)
      child.parent = t.id
      if (t.auto && t.start) child.teamBase = t.start
      if (t.competition) child.proposalBase = t.competition.base
      if (images.length) child.pendingImages = child.messages[0].images = this.attachments.store(child.id, images)
      if (step.after) child.after = made[step.after - 1].id
      made.push(child)
    }
    t.phase = 'team'
    if (!t.competition) t.teamLog ??= []
    if (t.auto) {
      delete t.rewindPoints
      this.attachments.remove(t.id, t.pendingImages)
      t.pendingImages = undefined
      t.summary = false
      t.auto.verifying = false
      t.messages.push({ role: 'system', text: '已分派给 ' + made.map(c => 'AG-' + c.seq).join('、') + (t.auto.work ? '，主助手继续并行处理。' : '。') })
      if (t.auto.work) {
        t.pending = parallelPrompt(t.auto.work)
        t.phase = 'queued'
        delete t.auto.work
      }
      delete t.steps
    }
    this.save()
  }
  private unpark(id: string) {
    clearTimeout(this.idle.get(id))
    this.idle.delete(id)
  }
  private release(id: string) {
    this.unpark(id)
    const task = this.state.tasks.find(t => t.id === id)
    if (task) delete task.rewindPoints
    this.links.get(id)?.close()
    this.links.delete(id)
  }
  private park(id: string) {
    this.idle.set(id, setTimeout(() => {
      const visible = this.state.tasks.some(t => t.id === id && t.rewindPoints?.length)
      this.release(id)
      if (visible && !this.quitting) this.notify()
    }, 300000).unref())
  }
  private async finishWorker(t: Task) {
    if (t.workflow?.testCommand && !(await this.commands.run(t, () => this.save()))) return
    if (!active(t.phase)) return
    if (t.workflow?.autoReview && t.branch) await this.startReview(t)
    else {
      t.phase = 'review'
      // An after-reply cursor can arrive before the next prompt is known.
      const link = this.links.get(t.id)
      if (link && this.hasLiveSession(t) && rewindable(t)) this.timelines.get(link)?.publish()
    }
  }
  private async startReview(worker: Task) {
    const { patch, truncated } = await diffSnapshot(worker, 'review')
    if (!active(worker.phase)) return
    if (truncated || !patch || patch.length > 60000) {
      worker.phase = 'review'
      worker.messages.push({
        role: 'system',
        text: truncated || patch ? '差异超过自动审查范围或不完整，请手动检查。' : '没有文件改动，已跳过自动审查。',
      })
      return
    }
    const reviewer = worker.workflow?.reviewer || worker.agent
    const review = this.create(
      worker.project,
      reviewer,
      '自动审查 · ' + worker.title,
      prompts.autoReview + worker.messages.filter((m) => m.role === 'user').at(-1)?.text.slice(0, 5000) +
        prompts.diff + patch,
      'reviewer',
      worker.workflow,
    )
    review.origin = worker.id
    review.autoReviewRun = true
    worker.autoReviewId = review.id
    worker.phase = 'team'
    worker.messages.push({ role: 'system', text: '正在由 ' + this.agent(reviewer).name + ' 自动审查。' })
  }
  private finishReview(review: Task, reply?: string) {
    if (review.role !== 'reviewer' || !review.origin) return
    const worker = this.state.tasks.find((t) => t.id === review.origin)
    if (!worker || worker.autoReviewId !== review.id) return
    worker.autoReviewId = undefined
    worker.phase = 'review'
    worker.updated = Date.now()
    const note = (text: string) => worker.messages.push({ role: 'system', text })
    if (!reply || this.quitting) {
      note('自动审查未完成，请手动检查。')
      return
    }
    let issues: unknown
    try {
      issues = JSON.parse(reply.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')).issues
    } catch {}
    if (!Array.isArray(issues) || !issues.every((x) => typeof x === 'string' && x.trim())) {
      note('自动审查结果格式不明确，请查看关联会话。')
      return
    }
    review.reviewResult = { issues: issues.slice(0, 50).map(issue => issue.trim().slice(0, 2000)) }
    if (!issues.length) {
      note('自动审查未发现问题，请验收。')
      return
    }
    const findings = issues.join('\n').slice(0, 8000)
    const count = worker.fixCount || 0
    const limit = worker.workflow?.maxFixes ?? 1
    if (count >= limit) {
      note('自动审查仍有问题，已达到修复上限，请手动检查。\n' + findings)
      return
    }
    worker.fixCount = count + 1
    worker.pending = prompts.repair + findings
    worker.phase = 'queued'
    note('正在修复并复测（' + worker.fixCount + '/' + limit + '）。\n' + findings)
  }
  private teamReply(t: Task, reply: string, token: string) {
    const members = roster(this.state, t)
    const leader = members.find(m => m.role === 'lead' || m.auto)
    if (!leader || leader.summary || !leader.teamLog) return
    const { body, messages } = outgoing(reply, token)
    if (!messages.length) return
    const last = t.messages.at(-1)
    if (last?.role === 'agent' && last.text === reply) last.text = body || '已处理协作请求。'
    for (const { to, text } of messages) {
      const target = members.find(m => m.seq === to)
      if (!target || target === t || target.phase === 'done' || target.phase === 'failed' || this.busy.has(target.id) ||
          leader.teamLog.length >= 24 || (target.followups?.length ?? 0) >= 12) {
        t.messages.push({ role: 'system', text: '未投递给 AG-' + to + '，目标不可用或已达到通信上限。' })
        continue
      }
      const key = randomUUID()
      leader.teamLog.push({ from: t.seq, to, text, time: Date.now(), key, status: 'queued' })
      ;(target.followups ??= []).push({ id: key, sender: t.seq, text })
      t.messages.push({ role: 'system', text: '已发往 AG-' + to + ' · ' + text })
    }
  }
  private markDelivery(t: Task, key: string, status: 'sent' | 'cancelled') {
    const entry = (t.parent ? this.task(t.parent) : t).teamLog?.find(m => m.key === key)
    if (entry) entry.status = status
  }
  private separateCoordinator(t: Task) {
    if (t.project === 'chat' || this.project(t.project).base || !t.coordinating) return
    const path = join(this.dir, 'coordinators', t.id)
    if (path === t.cwd) return
    mkdirSync(path, { recursive: true, mode: 0o700 })
    this.release(t.id)
    t.session = undefined
    t.cwd = path
    t.contextUsage = t.turnUsage = undefined
  }
  async run(t: Task) {
    this.unpark(t.id)
    this.jobs.add(t.id)
    t.phase = 'running'
    t.progress = undefined
    t.plans = undefined
    t.suggestions = undefined
    t.agentNotices = undefined
    t.startedAt = t.lastActivity = Date.now()
    t.error = undefined
    t.updated = Date.now()
    this.save()
    try {
      if (t.project === 'chat' && !t.cwd) {
        const path = join(this.dir, 'chats', t.id)
        mkdirSync(path, { recursive: true, mode: 0o700 })
        t.cwd = path
      }
      this.separateCoordinator(t)
      await workspace(
        t,
        this.project(t.project),
        this.dir,
        t.after ? this.task(t.after) : undefined,
      )
      if (!active(t.phase)) return
      // Setup belongs to a worker checkout, never to a planner, reviewer or imported PR.
      if (t.role === 'worker' && t.branch && !t.github && !t.legacyImport && t.workflow?.setupCommand && t.setupRun?.status !== 'passed') {
        if (!await this.commands.run(t, () => this.save(), 'setup') || !active(t.phase)) return
        await workspace(t, this.project(t.project), '')
        if (!active(t.phase)) return
        this.save()
      }
      // Resuming an interrupted local test should not replay the completed worker prompt.
      if (t.role === 'worker' && t.testRun?.status === 'cancelled') {
        await this.finishWorker(t)
        return
      }
      const link = await this.connect(t)
      if (!active(t.phase)) return
      const from = t.messages.length
      let text = t.pending
      const plan = t.role === 'lead' && !t.summary && !t.coordinating
      const leader = t.parent ? this.task(t.parent) : t
      const token = leader.teamLog && !leader.summary && (t.coordinating || t.parent || t.auto)
        ? 'ABF-' + randomUUID() : ''
      const autoToken = t.auto && !t.fixCount ? 'ABF_AUTO_' + randomUUID() : ''
      const available = autoToken ? this.state.agents.filter(a => t.workflow?.executor ? a.id === t.workflow.executor
        : [t.agent, 'codex', 'claude'].includes(a.id)) : []
      if (t.auto?.verifying) {
        text = await teamVerification(this.state, t)
        if (!active(t.phase)) return
      }
      if (plan) text = this.plan(t)
      else if (t.competition?.comparing) {
        text = await comparisonPrompt(t, this.state.tasks)
        if (!active(t.phase)) return
      }
      else if (t.competition) text = prompts.judge + text
      t.turnUsage = undefined
      if (t.handoff)
        text = prompts.handoff +
          t.handoff + prompts.request + text
      if (token) {
        const request = leader.auto ? leader.messages.findLast(m => m.role === 'user' && !m.steered) : undefined
        text = teamPrompt(this.state, t, token) + prompts.original +
          (request || leader.messages[0]).text.slice(0, 4000) + prompts.request + text
      }
      if (autoToken) text = autoPrompt(autoToken, available.map(a => a.id), this.slots(t), !!t.branch || t.project === 'chat') + prompts.task + text
      text = memoryContext(this, t.project) + text
      const images = this.attachments.load(t.id, t.pendingImages)
      const usage = await this.prompt(t, link, text, images)
      if (!active(t.phase)) return
      t.handoff = undefined
      t.turnUsage = usage
      const last = t.messages.slice(from).findLast(m => m.role === 'agent')
      if (autoToken && t.auto && last) {
        const next = assignment(last.text, autoToken, available)
        if (next) {
          if (next.steps.length > this.slots(t)) throw Error('每组最多 6 个子任务。')
          last.text = next.body || '已拟定分工。'
          t.steps = next.steps
          t.auto.work = next.work
          t.auto.verifying = false
          t.phase = 'plan'
          if (!t.manual) this.launch(t)
          return
        }
      }
      this.attachments.remove(t.id, t.pendingImages)
      t.pendingImages = undefined
      if (t.competition) t.competition.comparing = false
      const reply = t.messages
        .slice(from)
        .filter((m) => m.role === 'agent')
        .map((m) => m.text)
        .join('')
      if (token && last) this.teamReply(t, last.text, token)
      if (t.auto && token) {
        const verified = t.auto.verifying && this.teamReady(t) && !t.followups?.some(item => item.sender)
        t.auto.verifying = false
        if (!verified) {
          t.phase = 'team'
          return
        }
        t.summary = true
      }
      if (t.coordinating) {
        t.coordinating = false
        t.phase = 'team'
      } else if (plan) {
        t.steps = parsePlan(
          reply,
          this.state.agents.filter((a) => ['codex', 'claude', t.agent, t.workflow?.executor].includes(a.id)),
        )
        if (t.workflow?.executor) for (const step of t.steps) step.agent = t.workflow.executor
        t.messages = t.messages.filter((m, i) => i < from || m.role !== 'agent')
        t.messages.push({ role: 'system', text: '已拆分为 ' + t.steps.length + ' 个任务。' })
        t.phase = 'plan'
        if (!t.manual) this.launch(t)
      } else if (t.role === 'worker') {
        await this.finishWorker(t)
      } else {
        if (t.role === 'reviewer' && t.origin) {
          const worker = this.task(t.origin)
          if (worker.autoReviewId === t.id) {
            const { patch: current, truncated } = await diffSnapshot(worker, 'review')
            if (!active(t.phase)) return
            if (truncated || !current || !t.pending.endsWith(prompts.diff + current))
              throw Error('工作区已变更，已停止自动修复，请重新审查。')
          }
        }
        t.phase = 'done'
        this.finishReview(t, reply)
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
      this.finishReview(t)
      this.clear(t)
      this.jobs.delete(t.id)
      t.updated = Date.now()
      if (!this.quitting && this.links.get(t.id)?.load) this.park(t.id)
      this.save()
      this.pump()
    }
  }
  private async prompt(t: Task, link: Link, text: string, images: string[]) {
    if (link.supportsSteering && t.role === 'worker' && !this.preview?.controlling(t)) {
      t.steerTurn = randomUUID()
      this.notify()
    }
    try {
      return await (this.preview
        ? this.preview.send(t, link, text, images, () => this.notify())
        : link.send(text, images))
    } finally {
      delete t.steerTurn
      // ACP can acknowledge a supplement after the prompt response. Settle it
      // before starting review, repairs or a later queued turn.
      await this.steering.get(t.id)
    }
  }
  private async steer(t: Task, d: { text: string; turn: string; draftVersion?: string; images?: unknown[] }) {
    const link = this.links.get(t.id)
    if (!t.steerTurn || t.steerTurn !== d.turn || !link?.supportsSteering || t.role !== 'worker' ||
        t.phase !== 'running' || !this.jobs.has(t.id) || this.steering.has(t.id) || t.approvals.length ||
        this.preview?.controlling(t)) throw Error('当前轮次无法即时补充，草稿已保留。')
    const text = typeof d.text === 'string' ? d.text.trim() : ''
    if (!text || text.length > 24000 || text.startsWith('/') || d.images?.length)
      throw Error('即时补充仅支持 24000 字以内的普通文字。')
    const marker: Task['messages'][number] = { role: 'system', text: '正在补充本轮要求…' }
    t.messages.push(marker)
    const delivery = link.steer(text).then(() => {
      Object.assign(marker, { role: 'user', text, steered: true })
      if (typeof d.draftVersion === 'string') this.drafts.remove(t.id, d.draftVersion)
    })
    this.steering.set(t.id, delivery.catch(() => {}))
    this.notify()
    try {
      await delivery
      return true
    } catch (error) {
      marker.text = '即时补充未确认，未自动重发。请核对草稿。'
      throw error
    } finally {
      this.steering.delete(t.id)
      if (!this.quitting) this.save()
    }
  }
  private followup(t: Task, d: any, desktop: boolean): Followup {
    const images = this.attachments.validate(d.images)
    const text = d.text?.trim() || (images.length ? prompts.image : '')
    if (!text) throw Error('请输入消息。')
    if (images.length && this.links.get(t.id)?.supportsImages === false && t.session)
      throw Error('当前 Agent 不支持图片。')
    const item = { id: randomUUID(), text, images: this.attachments.store(t.id, images) }
    if (desktop) this.preview?.authorize(t, item)
    return item
  }
  private prepareFollowup(t: Task, item: Followup) {
    if (t.competition) t.competition.comparing = false
    if (t.auto) {
      delete t.auto.verifying
      delete t.auto.work
      delete t.steps
    }
    this.preview?.prepare(t, item)
    this.attachments.remove(t.id, t.pendingImages)
    if (item.sender) this.markDelivery(t, item.id, 'sent')
    t.pending = item.sender ? teamMessage(item.sender, item.text) : item.text
    t.pendingImages = item.images
    t.fixCount = 0
    t.testRun = undefined
    t.messages.push(item.sender ? { role: 'system', text: 'AG-' + item.sender + ' → ' + item.text }
      : { role: 'user', text: item.text, images: item.images })
    t.phase = 'queued'
  }
  private teamReady(t: Task) {
    return this.state.tasks.every(c => c.parent !== t.id || c.archived ||
      (!this.jobs.has(c.id) && !this.busy.has(c.id) && (c.phase === 'failed' ||
        (!c.followups?.length && ['review', 'done'].includes(c.phase)))))
  }
  pump() {
    if (this.quitting) return
    for (const t of this.state.tasks) {
      if (t.phase === 'review' && t.role === 'worker' && t.followups?.length &&
          !t.archived && !this.jobs.has(t.id) && !this.busy.has(t.id))
        this.prepareFollowup(t, t.followups.shift()!)
    }
    for (const t of this.state.tasks) {
      // Auto leads remain ordinary workers, including when waiting on an automatic review.
      if (t.auto && t.phase === 'team' && !t.autoReviewId && !t.archived && !this.jobs.has(t.id) && !this.busy.has(t.id)) {
        if (t.followups?.length) this.prepareFollowup(t, t.followups.shift()!)
        else if (this.teamReady(t)) {
          t.auto.verifying = true
          t.phase = 'queued'
          t.messages.push({ role: 'system', text: '子任务已结束，主助手正在检查结果。' })
        }
        continue
      }
      if (t.archived || t.role !== 'lead' || this.jobs.has(t.id) || this.busy.has(t.id)) continue
      if (((t.phase === 'team' && !t.competition) || t.phase === 'done') && t.followups?.length) {
        t.coordinating = !t.summary
        this.prepareFollowup(t, t.followups.shift()!)
        continue
      }
      if (t.phase !== 'team') continue
      const group = this.state.tasks.filter((c) => c.parent === t.id)
      if (t.competition) {
        if (group.length && group.every(c =>
          c.phase === 'failed' || (!c.followups?.length && ['done', 'review'].includes(c.phase))
        )) queueComparison(t)
        continue
      }
      if (!group.length || group.some((c) => c.followups?.length || !['done', 'review'].includes(c.phase))) continue
      t.summary = true
      t.phase = 'queued'
      t.pending =
        prompts.summary +
        (t.teamTemplate ? prompts.original + t.messages[0].text + prompts.members : '') +
        group
          .map(
            (c) =>
              c.title +
              ' [' +
              c.branch +
              ']\n' +
              (c.messages.filter((m) => m.role === 'agent').at(-1)?.text || prompts.noReport).slice(-5000) +
              (c.testRun ? prompts.localTests + c.testRun.status : '') +
              (c.workflow?.autoReview && c.messages.at(-1)?.role === 'system'
                ? prompts.reviewResult + c.messages.at(-1)!.text.slice(0, 2000)
                : ''),
          )
          .join('\n')
      t.messages.push({ role: 'system', text: '各项任务均已返回，正在汇总。' })
    }
    for (const t of [...this.state.tasks].reverse()) {
      if (t.phase !== 'queued' || this.jobs.has(t.id) || this.busy.has(t.id)) continue
      if (
        t.after &&
        (!['done', 'review'].includes(this.task(t.after).phase) || this.busy.has(t.after))
      )
        continue
      if (t.parent && [...this.jobs].filter(id => this.task(id).parent === t.parent).length >= 6) continue
      void this.run(t)
    }
  }
  async command(op: string, d: any = {}, desktop = false): Promise<any> {
    if (this.quitting) throw Error('程序正在退出')
    if (op === 'discover') {
      this.scan ??= discover().finally(() => { this.scan = undefined })
      return this.scan
    }
    if (op === 'state') return this.state
    if (desktop && op === 'projectGroup') return projectGroup(this, d)
    if (desktop && op === 'history') return sessionHistory(this, d)
    if (desktop && op === 'archiveWorkspaces')
      return archivedWorkspaces(this, d, id => this.release(id))
    if (desktop && op === 'localBranches') return localBranches(this.project(d.project))
    if (op === 'usage') return this.usage.report(d.days)
    if (desktop && op === 'draft') {
      if (d.id !== 'new-chat' && this.task(d.id).archived) throw Error('请先恢复已归档的会话。')
      if (d.action === 'load') return this.drafts.load(d.id)
      if (d.action === 'save') return this.drafts.save(d.id, d)
      throw Error('未知草稿操作。')
    }
    if (op === 'insights') {
      const report = await insights(this.state, d.project)
      if (!this.quitting && this.notices.ready(this.state, report.stats)) this.save()
      return report
    }
    if (op === 'notices') {
      editNotices(this.state, d)
      this.save()
      return true
    }
    if (op === 'projectMemory') return projectMemory(this, d)
    if (op === 'sidechat') return sidechat(this, d)
    if (op === 'notifications') {
      this.state.notifications = d.enabled === true
      this.save()
      return
    }
    if (op === 'mobile') return mobile(this, d)
    if (op === 'issues') return issues(this.project(d.project))
    if (desktop && op === 'github') {
      const p = this.project(d.project)
      if (d.action === 'repo') await this.detectGit(p)
      return github(p, d)
    }
    if (desktop && op === 'githubRepos') return githubRepos(this, d)
    if (desktop && op === 'githubIntake') return githubIntake(this, d)
    if (desktop && op === 'githubWrite') return githubWrite(this.project(d.project), d)
    if (op === 'extensions') return extensions(this.project(d.project), d)
    if (op === 'schedule') {
      if (d.action === 'run') return runSchedule(this, d.id)
      const id = editSchedule(this.state, d)
      this.save()
      return id
    }
    if (op === 'chat') {
      const images = this.attachments.validate(d.images)
      const text = d.text?.trim() || (images.length ? prompts.image : '')
      if (!text) throw Error('请输入消息。')
      const chat = this.create('chat', d.agent, '', text, d.team && !d.auto ? 'lead' : 'worker')
      if (d.auto) chat.auto = {}
      chat.manual = !!(d.team || d.auto)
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
        for (const task of this.state.tasks) {
          if (task.project !== p.id || task.archived) continue
          task.folded = true
          task.pinned = false
        }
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
    if (op === 'adapter') {
      if (
        !d.name?.trim() ||
        !isAbsolute(d.exe) ||
        !Array.isArray(d.args) ||
        !d.args.every((a: any) => typeof a === 'string')
      )
        throw Error('请填写名称、可执行文件绝对路径和有效参数。')
      accessSync(d.exe, constants.X_OK)
      const id = randomUUID()
      this.state.agents.push({ id, name: d.name.trim(), exe: d.exe, args: d.args })
      this.save()
      return id
    }
    if (op === 'remove') {
      if (this.state.schedules?.some(s => s.agent === d.id))
        throw Error('请先更改引用此 Agent 的定时任务。')
      const uses = (w?: Workflow) => !!w && [w.planner, w.executor, w.reviewer].includes(d.id)
      if (this.state.projects.some((p) => uses(p.workflow)) ||
          this.state.tasks.some((t) => uses(t.workflow) || t.steps?.some((s) => s.agent === d.id)))
        throw Error('此 Agent 仍由项目或任务引用。')
      if (!this.agent(d.id).exe || this.state.tasks.some((t) => t.agent === d.id))
        throw Error('内置或已有会话的 Agent 无法删除。')
      this.state.agents = this.state.agents.filter((a) => a.id !== d.id)
      this.save()
      return
    }
    if (op === 'claudeLogin') {
      if (this.logins.size) throw Error('登录已在进行中。')
      const file = cliPath('claude') || join(
        this.root,
        'node_modules',
        '@anthropic-ai',
        'claude-agent-sdk-darwin-arm64',
        'claude',
      )
      const child = spawn(file, ['auth', 'login'], {
        cwd: this.dir,
        stdio: 'ignore',
        env: { ...process.env, PATH: dirname(file) + ':' + macPath() },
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
    if (op === 'probe' || op === 'auth') {
      const link = new Link(this.agent(d.id), this.dir, this.root, this.host, {
        update: () => {},
        ask: async () => null,
      })
      this.probes.add(link)
      try {
        const info = await link.init()
        if (op === 'auth') {
          if (!info.auth.some((a) => a.id === d.method)) throw Error('不支持此登录方式')
          await deadline(
            link.conn.agent.request('authenticate', { methodId: d.method }),
            180000,
            '登录',
          )
        }
        return info
      } finally {
        link.close()
        this.probes.delete(link)
      }
    }
    if (op === 'workflow') {
      const p = this.project(d.project)
      if (p.id === 'chat') throw Error('请选择项目。')
      const workflow = this.workflow(d.workflow)
      if (!p.base && workflow.autoReview) throw Error('自动审查需要 Git 仓库。')
      if (!p.base && workflow.setupCommand) throw Error('工作区初始化需要 Git 仓库。')
      if (workflow.baseBranch) await localHead(p, workflow.baseBranch)
      if (this.quitting || p.removed) throw Error('项目不可用。')
      p.workflow = workflow
      this.save()
      return
    }
    if (op === 'create') {
      if (d.project === 'chat') throw Error('请选择项目。')
      const p = this.project(d.project)
      if (!d.text?.trim()) throw Error('请输入任务')
      if (d.gitlab) throw Error('此导入来源已停用。')
      if (d.github && (!desktop || d.team || d.auto || d.contenders || d.template))
        throw Error('GitHub 导入请使用桌面端单 Agent 任务。')
      if (d.auto && (d.contenders || d.template)) throw Error('请选择一种团队模式。')
      const workflow = this.workflow(d.workflow, d.github ? {
        rules: p.workflow?.rules, workerRules: p.workflow?.workerRules,
        reviewerRules: p.workflow?.reviewerRules, codexMode: 'read-only',
      } : p.workflow)
      if (!p.base && workflow.autoReview) throw Error('自动审查需要 Git 仓库。')
      if (d.github) {
        workflow.setupCommand = undefined
        workflow.baseBranch = undefined
      }
      if (!p.base && workflow.setupCommand) throw Error('工作区初始化需要 Git 仓库。')
      if (workflow.baseBranch) await localHead(p, workflow.baseBranch)
      if ((d.contenders || d.template) && (!d.team || (d.contenders && d.template)))
        throw Error('请选择一种团队模式。')
      const race = d.contenders ? await prepareCompetition({ ...p, base: workflow.baseBranch || p.base },
        this.state.agents, d.contenders, d.text.trim()) : undefined
      const imported = d.github ? await prepareGitHubTask(p, d.github) : undefined
      if (this.quitting || p.removed) throw Error('项目不可用。')
      const template = d.template ? parsePlan(JSON.stringify({ tasks: d.template }), this.state.agents) : undefined
      if (race || template) {
        workflow.executor = undefined
        workflow.model = undefined
      }
      const leadOnly = d.team && !d.auto
      const agent = (d.team || d.auto ? workflow.planner : workflow.executor) || d.agent
      if (((d.team || d.auto) && !workflow.executor) || (!leadOnly && agent === 'codex') || workflow.executor === 'codex')
        workflow.codexMode ??= defaultTaskMode
      const images = this.attachments.validate(d.images)
      const t = this.create(p.id, agent, d.title || '', d.text.trim(), leadOnly ? 'lead' : 'worker', workflow)
      if (d.auto) {
        t.auto = {}
        t.model = workflow.plannerModel
      }
      if (imported) {
        t.github = imported.source
        t.pr = imported.pull
      }
      t.pendingImages = t.messages[0].images = this.attachments.store(t.id, images)
      t.manual = !!d.manual
      if (race || template) {
        if (race) t.competition = { base: race.base }
        else t.teamTemplate = true
        t.steps = race?.steps ?? template?.map(step => ({
          ...step, brief: step.brief + prompts.original + d.text.trim(),
        }))
        t.phase = 'plan'
        if (race || !t.manual) this.launch(t)
      }
      this.save()
      this.pump()
      return t.id
    }
    const t = this.task(d.id)
    if (this.cleaning.has(t.id)) throw Error('工作区正在清理，请稍后重试。')
    if (op === 'session') {
      if (d.action === 'rename') {
        const title = typeof d.title === 'string' ? d.title.trim() : ''
        if (!title || title.length > 100) throw Error('会话名称应为 1 到 100 个字符。')
        t.title = title
      } else if (d.action === 'pin') {
        t.pinned = !t.pinned
        if (t.pinned) t.folded = false
      } else if (d.action === 'fold') {
        t.folded = !t.folded
        if (t.folded) t.pinned = false
      } else if (d.action === 'restore') {
        t.archived = false
        t.folded = false
        if (t.project !== 'chat') this.project(t.project).removed = false
      } else if (d.action === 'archive' || d.action === 'delete') {
        if (active(t.phase) || t.phase === 'team' || this.jobs.has(t.id) || this.busy.has(t.id))
          throw Error('请先停止执行中的任务。')
        if (t.origin && this.task(t.origin).autoReviewId === t.id)
          throw Error('请先完成自动审查。')
        if (t.parent && !this.task(t.parent).summary)
          throw Error('请等协作任务结束。')
        if (d.action === 'delete') {
          if (!t.archived || d.confirm !== t.id) throw Error('请先归档，再确认删除会话。')
          if (this.state.tasks.some(c => [c.after, c.parent, c.origin].includes(t.id)))
            throw Error('仍有关联会话，请先处理关联会话。')
          this.state.lastSeq ??= this.state.tasks[0].seq
          this.db.prepare('DELETE FROM attachments WHERE task=?').run(t.id)
          this.db.prepare('DELETE FROM rewind_history WHERE task=?').run(t.id)
          this.drafts.remove(t.id)
          this.usage.remove(t.id)
          this.state.tasks = this.state.tasks.filter(c => c.id !== t.id)
        } else t.archived = true
        closeTerminal(t.id)
        closeDevServer(t.id)
        closeSidechat(this, t.id, d.action === 'delete')
        this.release(t.id)
      } else throw Error('未知会话操作。')
      this.save()
      return true
    }
    if (t.archived && op !== 'path' && op !== 'diff') throw Error('请先恢复已归档的会话。')
    if (desktop && op === 'steer') return this.steer(t, d)
    if (desktop && op === 'rewindHistory') return readRewind(this.db, t.id, d.key, d.offset)
    if (desktop && op === 'previewPull') return previewPull(t, this.project(t.project), d.value)
    if (desktop && op === 'forkOptions')
      return forkOptions({ task: t, project: this.project(t.project) }, d.index)
    if (desktop && op === 'fork') {
      const id = await forkSession(this, t, d)
      this.save()
      this.pump()
      return id
    }
    if (op === 'competitionWinner' || op === 'compareAgain') {
      if (!t.competition || !t.summary || active(t.phase) || this.jobs.has(t.id))
        throw Error('请等待本轮评比结束。')
      const group = this.state.tasks.filter(c => c.parent === t.id && !c.archived)
      if (op === 'competitionWinner') {
        const selected = group.find(c => c.id === d.winner)
        if (!selected || !['review', 'done'].includes(selected.phase) || !selected.branch)
          throw Error('请选择已返回的方案。')
        t.competition.winner = selected.id
        t.messages.push({ role: 'system', text: '已选定 AG-' + selected.seq + '。请在该方案中检查差异，手动提交并合并。' })
      } else {
        if (group.length < 2 || group.some(c => !['review','done','failed'].includes(c.phase)))
          throw Error('请等待至少两个未归档的方案结束。')
        queueComparison(t)
      }
      t.updated = Date.now()
      this.save()
      this.pump()
      return true
    }
    if (op === 'devserver') return devserver(t, d)
    if (op === 'terminal') return terminal(op, t, d)
    if (desktop && op === 'fileReferences') return files(op, t, {})
    if (['fileList', 'fileArtifacts', 'fileRead', 'fileSave', 'filePath'].includes(op))
      return files(op, t, d)
    if (op === 'teamAdd') {
      if (t.competition) throw Error('竞技开始后不能追加成员。')
      if ((!t.auto && t.role !== 'lead') || t.autoReviewId || t.summary || !(t.phase === 'team' || t.coordinating))
        throw Error('仅可向协作中的团队添加成员。')
      if (!this.slots(t)) throw Error('每组最多 6 个子任务。')
      if (typeof d.text !== 'string' || !d.text.trim() || d.text.length > 24000) throw Error('请输入任务说明。')
      const child = this.create(t.project, d.agent, '', d.text.trim(), 'worker', t.workflow)
      child.parent = t.id
      if (t.auto && t.start) child.teamBase = t.start
      t.messages.push({role: 'system', text: '已添加 AG-' + child.seq + ' · ' + child.title})
      this.save()
      this.pump()
      return child.id
    }
    if (op === 'unqueue') {
      const item = t.followups?.find((entry) => entry.id === d.key)
      if (!item) throw Error('该消息已开始执行或已取消。')
      this.markDelivery(t, item.id, 'cancelled')
      t.followups = t.followups!.filter((entry) => entry !== item)
      this.attachments.remove(t.id, item.images)
      this.save()
      return
    }
    if (op === 'editQueue') {
      const queue = t.followups ?? []
      const index = queue.findIndex(item => item.id === d.key)
      const item = queue[index]
      if (!item) throw Error('该消息已开始执行或已取消。')
      if (item.sender != null) throw Error('无法修改团队消息。')
      if (d.action === 'edit') {
        if (typeof d.text !== 'string' || !d.text.trim() || d.text.length > 256000) throw Error('请输入有效的消息。')
        item.text = d.text.trim()
      } else if (d.action === 'up' || d.action === 'down') {
        const next = index + (d.action === 'up' ? -1 : 1)
        if (!queue[next] || queue[next].id !== d.neighbor || queue[next].sender != null)
          throw Error('队列已变化或包含团队消息，请重新选择。')
        queue[index] = queue[next]
        queue[next] = item
      } else throw Error('无效的队列操作。')
      this.save()
      return true
    }
    if (op === 'send' && (t.role === 'worker' || t.role === 'lead') && (active(t.phase) || t.phase === 'team')) {
      const item = this.followup(t, d, desktop)
      t.followups ??= []
      t.followups.push(item)
      this.save()
      if (desktop && typeof d.draftVersion === 'string') this.drafts.remove(t.id, d.draftVersion)
      this.pump()
      return
    }
    if (op === 'diff') return diff(t)
    if (op === 'changes') return changes(t, d)
    if (op === 'path') return t.cwd
    if (op === 'answer') {
      const q = t.approvals.find(q => q.id === d.key)
      if (!q?.fields || t.phase !== 'waiting') throw Error('此问题已过期，请刷新。')
      this.finishQuestion(t, q.id, validateAnswer(q.fields, d.action, d.content))
      this.save()
      return true
    }
    if (op === 'permission') {
      const q = t.approvals.find((q) => q.id === d.key)
      if (!q || q.fields || (d.choice && !q.choices.some((c) => c.id === d.choice)))
        throw Error('审批请求已过期。')
      t.approvals = t.approvals.filter((x) => x.id !== q.id)
      this.resolving.get(q.id)?.(d.choice || null)
      this.resolving.delete(q.id)
      if (!t.approvals.length) t.phase = 'running'
    } else if (op === 'stop') {
      if (active(t.phase)) this.stop(t)
      else if (t.autoReviewId) this.stop(this.task(t.autoReviewId))
      else if (t.phase === 'team') {
        for (const c of this.state.tasks.filter((c) => c.parent === t.id)) {
          if (active(c.phase)) this.stop(c)
          else if (c.autoReviewId) this.stop(this.task(c.autoReviewId))
        }
      }
    } else {
      if (active(t.phase) || this.jobs.has(t.id) || this.busy.has(t.id) || t.phase === 'team')
        throw Error('任务正在执行，请稍后重试。')
      this.busy.add(t.id)
      try {
        if (desktop && op === 'rewind') {
          const link = this.links.get(t.id)
          const timeline = link && this.timelines.get(link)
          if (!link || !timeline || !this.hasLiveSession(t) || !rewindable(t) || t.phase !== 'review' ||
              t.folded || t.rewindPending || t.followups?.length || t.pendingImages?.length || t.approvals.length ||
              t.updated !== d.updated || activeSidechat(this, t.id)) throw Error('当前会话无法回退，请检查连接和任务状态。')
          const cursor = timeline.target(d.index, d.token)
          this.unpark(t.id)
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
          } finally {
            if (!this.quitting && link.load && !link.closed) this.park(t.id)
          }
        } else if (op === 'cleanupTree') {
          if (activeSidechat(this, t.id)) throw Error('请先停止侧聊。')
          this.cleaning.add(t.id)
          this.release(t.id)
          closeTerminal(t.id)
          closeDevServer(t.id)
          await cleanupTree(t, this.project(t.project), this.state.tasks, this.dir)
        } else if (desktop && op === 'setupSettings') {
          if (t.role !== 'worker' || !t.cwd || !t.branch || t.github || t.legacyImport ||
              !t.setupRun || !['failed', 'cancelled'].includes(t.setupRun.status) ||
              !['paused', 'failed'].includes(t.phase) || typeof d.setupCommand !== 'string')
            throw Error('只能修改尚未成功的初始化命令。')
          t.workflow = this.workflow({ setupCommand: d.setupCommand }, t.workflow)
          if (!t.workflow.setupCommand) {
            t.setupRun = undefined
            t.messages.push({ role: 'system', text: '已跳过工作区初始化，请继续任务。' })
          }
          return true
        } else if (desktop && op === 'reviewSettings') {
          if (!t.branch || !t.cwd || t.role !== 'worker' || typeof d.enabled !== 'boolean' ||
              typeof d.reviewer !== 'string' || !Number.isInteger(d.maxFixes))
            throw Error('请检查审查设置。')
          // Workflow snapshots can be shared by siblings, so replace only this one.
          t.workflow = this.workflow({ autoReview: d.enabled, reviewer: d.reviewer, maxFixes: d.maxFixes }, t.workflow)
          const link = this.links.get(t.id)
          if (!rewindable(t)) delete t.rewindPoints
          else if (link && this.hasLiveSession(t)) this.timelines.get(link)?.publish()
          return true
        } else if (op === 'launch') {
          if (t.phase !== 'plan') throw Error('计划已经启动。')
          if (d.steps) t.steps = parsePlan(JSON.stringify({ tasks: d.steps }), this.state.agents)
          this.launch(t)
        } else if (op === 'resume' || op === 'send' || op === 'fresh') {
          if (t.mobilePending && (!desktop || op === 'fresh')) throw Error('请在 Mac 上确认手机任务。')
          if (op !== 'send' && t.historyKey && !t.pending)
            throw Error('请先输入新消息，导入的对话不会自动执行。')
          if (op === 'send') {
            this.prepareFollowup(t, this.followup(t, d, desktop))
            if (desktop && typeof d.draftVersion === 'string') this.drafts.remove(t.id, d.draftVersion)
          }
          if (op === 'fresh') {
            this.release(t.id)
            t.commands = undefined
            t.session = undefined
            t.contextUsage = t.turnUsage = undefined
            t.pending =
              prompts.resume +
              t.messages
                .filter((m) => ['agent', 'user'].includes(m.role))
                .slice(-6)
                .map((m) => m.role + ' ' + m.text)
                .join('\n')
                .slice(-10000) +
              prompts.task +
              t.pending
          }
          if (op !== 'send') t.messages.push({ role: 'system', text: t.mobilePending ? '已确认手机任务' : '继续执行' })
          delete t.mobilePending
          t.phase = 'queued'
          t.error = undefined
        } else if (op === 'done') {
          if (t.followups?.length) throw Error('请先处理排队中的消息。')
          delete t.mobilePending
          t.phase = 'done'
          this.release(t.id)
        } else if (op === 'review') {
          this.agent(d.agent)
          const patch = await diff(t)
          if (!patch) throw Error('当前没有可供审查的改动。')
          const review = this.create(
            t.project,
            d.agent,
            '审查 · ' + t.title,
            prompts.review +
              patch.slice(0, 60000),
            'reviewer',
            t.workflow,
          )
          review.origin = t.id
          return review.id
        } else if (op === 'handoff') {
          if (t.role !== 'worker' || t.archived) throw Error('此任务无法交接。')
          if (t.pendingImages?.length || t.followups?.length)
            throw Error('请先处理未发送的图片或排队消息，再切换 Agent。')
          const next = this.agent(d.agent)
          if (t.agent === next.id) return
          // Preserve this worker's mode without changing the workflow shared by its siblings.
          if (t.agent === 'codex') t.workflow = { ...t.workflow, codexMode: initialCodexMode(t) }
          this.release(t.id)
          t.suggestions = undefined
          t.agentNotices = undefined
          t.plans = undefined
          for (const m of t.messages) if (m.role === 'agent') m.agent ??= t.agent
          t.handoff = t.messages
            .filter((m) => m.role === 'agent' || m.role === 'user')
            .slice(-6)
            .map((m) => m.role + ' ' + m.text)
            .join('\n')
            .slice(-10000)
          t.agent = next.id
          t.commands = undefined
          t.progress = undefined
          t.session = t.model = undefined
          t.models = t.controls = undefined
          t.contextUsage = t.turnUsage = undefined
          t.error = undefined
          t.messages.push({ role: 'system', text: '已切换至 ' + next.name + '，将在下一轮交接最近的对话。' })
        } else if (op === 'model' || op === 'config' || op === 'loadControls') {
          if (op === 'loadControls' && (t.controls != null || !t.session || t.agent !== 'codex')) return
          if (op === 'model' && !t.models?.some((m) => m.id === d.model))
            throw Error('模型不可用。')
          if (op === 'config' && !t.controls?.some((c) =>
            c.key === d.key && (c.kind !== 'mode' || t.role === 'worker') &&
            c.options.some((o) => o.id === d.value)
          )) throw Error('此选项已不可用。')
          this.unpark(t.id)
          try {
            const link = await this.connect(t, true)
            if (op === 'model') {
              Object.assign(t, await link.setModel(d.model))
              t.contextUsage = t.turnUsage = undefined
            } else if (op === 'config') {
              const control = t.controls?.find((c) => c.key === d.key)
              if (d.reasoningOnly && control?.kind !== 'reasoning') throw Error('思考强度选项已变化。')
              if (control?.kind === 'mode' && t.role !== 'worker') throw Error('此任务不能更改模式。')
              Object.assign(t, await link.setControl(control, d.value))
            }
          } finally {
            const link = this.links.get(t.id)
            if (!link?.session) this.release(t.id)
            else if (!this.quitting && link.load) this.park(t.id)
          }
        } else if (desktop && op === 'trackPull') {
          return await trackPull(t, this.project(t.project), d, () => this.quitting || this.detached)
        } else if (op === 'refresh') {
          if (!t.pr && t.ignoredPull) throw Error('请先重新关联 PR。')
          t.pr = t.prTracking ? await trackedPull(t, this.project(t.project)) : await pull(t)
          if (t.prTracking === 'watch') return
          if (t.pr.state === 'MERGED') t.phase = 'done'
          else await routeFeedback(t, () => this.quitting || this.detached)
        } else if (['merge', 'commit', 'publish'].includes(op)) {
          if (op === 'publish' && t.prTracking) await trackedPull(t, this.project(t.project), true)
          const result = await deliver(t, this.project(t.project), op)
          if (typeof result !== 'string') t.pr = result
          if (op === 'merge') t.phase = 'done'
          t.messages.push({
            role: 'system',
            text: typeof result === 'string' ? result : '已关联 PR #' + result.number,
          })
          if (op === 'publish') await routeFeedback(t, () => this.quitting)
        } else throw Error('未知操作')
      } finally {
        this.cleaning.delete(t.id)
        this.busy.delete(t.id)
        if (op !== 'loadControls') t.updated = Date.now()
        this.save()
        this.pump()
      }
    }
    this.save()
    this.pump()
  }
  detachDesktop() {
    this.detached = true
    this.preview?.detach()
    closeTerminals()
    closeDevServers()
    closeSidechats(this)
    closeMobile()
    for (const child of this.logins) child.kill()
    for (const probe of this.probes) probe.close()
  }
  shutdown() {
    this.detachDesktop()
    this.quitting = true
    for (const id of this.idle.keys()) this.unpark(id)
    for (const t of this.state.tasks)
      if (active(t.phase)) {
        delete t.steerTurn
        this.commands.stop(t)
        this.preview?.stop(t)
        t.phase = 'paused'
        this.clear(t)
      }
    for (const link of this.links.values()) {
      link.cancel()
      link.close()
    }
    this.links.clear()
    this.save()
  }
}
