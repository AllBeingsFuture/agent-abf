import { drafts } from './prompts'
import { TeamTemplates } from './TeamTemplates'
import { ChannelFields, ChannelSelect } from './Channels'
import { GroupDialog } from './ProjectGroups'
import { SideChat } from './SideChat'
import { AutomationSettings } from './Automation'
import { BranchPicker, RoleDefaults, SetupStatus } from './Workflow'
import { ModelPicker } from './ModelPicker'
import { Team } from './Team'
import {
  canWakeWorker, chatModes, claudeModes, codexModes, defaultChatMode, defaultTaskMode, initialCodexMode, readOnlyTeam, supportsModeSwitch, type ClaudeMode, type CodexMode,
} from '../desktop/permissions'
import type { Workflow as WorkflowOptions } from '../desktop/shared'
import { SentImages } from './images'
import { ReplyViewer } from './MediaViewer'
import type { ReplyFile, ReplyMedia } from '../desktop/replyLinks'
import { DraftGate, useComposer, useDraft, useSideDraft, type LocalDraft } from './Drafts'
import { Schedules } from './Schedules'
import { Settings } from './Settings'
import { memoryLabels, memoryReceipt } from './MemPalace'
import { ReadAloud, stopSpeech, useDictation } from './speech/Controls'
import { Issues } from './Issues'
import type { GitHubDraft } from '../desktop/githubTypes'
import { Files } from './Files'
import { Preview } from './Preview'
import { AgentHints, AgentProgress, useCommandMenu } from './AgentUpdates'
import { useReferenceMenu } from './References'
import { Sessions, recentFirst } from './Sessions'
import { Fork } from './Fork'
import { BrowserCompletions, CompletionTime, conversationTurns, turnActivity, turnPrefix, TurnFiles, TurnWork } from './TurnWork'
import { ToolGroup } from './ToolGroup'
import { UsageBar } from './UsageBar'
import { browserReply } from '../desktop/browserCompletion'
import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { create } from 'zustand'
import {
  Activity,
  CircleAlert,
  Play,
  Pause,
  Archive,
  ArrowDown,
  ArrowUp,
  Bot,
  Brain,
  Boxes,
  Check,
  Copy,
  Quote,
  GitFork,
  ChevronDown,
  ChevronRight,
  Clock3,
  Code2,
  Folder,
  FolderMinus,
  Ellipsis,
  EyeOff,
  Pencil,
  FolderOpen,
  FolderPlus,
  Github,
  LoaderCircle,
  MessageSquare,
  PanelRight,
  Pin as SessionPin,
  Plus,
  ImagePlus,
  Paperclip,
  Lightbulb,
  FileText,
  Settings2,
  SquarePen,
  Monitor,
  Package,
  SquareTerminal,
  Undo2,
  Users,
  X,
  RefreshCw,
} from 'lucide-react'
import {
  archivedBranches,
  memoryScope,
  validateQuotes,
  workerChannelFor,
  type Agent,
  type State,
  type Task,
  type Bridge,
  type Probe,
  type LocalCli,
  type PlanStep,
} from '../desktop/shared'
import { QuoteDraft, SelectionMenu, SentQuotes, type QuoteAction } from './Quotes'
import './style.css'
import './windows-conversation.css'
import { DesktopFrame } from './DesktopFrame'
import { composing, fileManager, isWindows, metaGap } from './platform'
declare global {
  interface Window {
    relay: Bridge
  }
}
const bridge = window.relay
const store = create<{ state: State; toast: string }>(() => ({
  state: { tasks: [], projects: [], agents: [], gh: false },
  toast: '',
}))
let timer: number
function toast(text: string) {
  store.setState({ toast: text })
  clearTimeout(timer)
  timer = window.setTimeout(() => store.setState({ toast: '' }), 5400)
}
async function call(op: string, d?: any) {
  try {
    return await bridge.call(op, d)
  } catch (e: any) {
    toast(e.message.replace(/^.*?Error: /, '').replace(/^Error: /, ''))
    return null
  }
}
function Mark({ id }: { id: string }) {
  if (id === 'claude')
    return (
      <svg viewBox="0 0 24 24" width="17" height="17" aria-label="Claude Code">
        {Array.from({ length: 12 }, (_, i) => (
          <path
            key={i}
            fill="#d4774c"
            transform={'rotate(' + i * 30 + ' 12 12)'}
            d="M10.6 12 11.1 1 13 1.5 13.3 12Z"
          />
        ))}
      </svg>
    )
  return id === 'codex' ? (
    <span className="codex">
      <Code2 size={13} strokeWidth={2.5} />
    </span>
  ) : (
    <Bot size={16} />
  )
}
function AgentName({ id }: { id: string }) {
  const a = store((s) => s.state.agents.find((x) => x.id === id))
  return (
    <span className="agent">
      <Mark id={id} />
      {a?.name || id}
    </span>
  )
}
function AgentSelect({ value, set, label, marks }: {
  value: string; set: (id: string) => void; label?: string; marks?: boolean
}) {
  const agents = store((s) => s.state.agents)
  return (
    <div className="aselect">
      <Mark id={value} />
      <select aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
        {!agents.some(a => a.id === value) && <option value={value} disabled>请重新选择 Agent</option>}
        {agents.map((a) => (
          <option key={a.id} value={a.id}>
            {marks && <span aria-hidden="true"><Mark id={a.id} /></span>}{a.name}
          </option>
        ))}
      </select>
    </div>
  )
}
const inventory = create<{ items?: LocalCli[]; scanning: boolean }>(() => ({ scanning: false }))
async function scan() {
  if (inventory.getState().scanning) return
  inventory.setState({ scanning: true })
  const items = await call('discover')
  inventory.setState({ items: items ?? undefined, scanning: false })
}
function LocalStatus({ cli }: { cli: LocalCli }) {
  return (
    <div className="cliStatus">
      <span>本机 CLI{metaGap}{cli.version ? 'v' + cli.version : '版本未知'}</span>
      <span className={'auth-' + cli.auth}>
        {{ in: '已登录', out: '未登录', external: '无需登录', unknown: '登录状态未知' }[cli.auth]}
      </span>
      <code>{cli.path}</code>
    </div>
  )
}
function Setup({ a, cli }: { a: Agent; cli?: LocalCli }) {
  const { items, scanning } = inventory()
  const [info, setInfo] = useState<Probe>()
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [expanded, expand] = useState(false)
  const hideLogin = cli?.auth === 'in' || cli?.auth === 'external'
  const status = cli ? { in: '已登录', out: '未登录', external: '无需登录', unknown: '登录状态未知' }[cli.auth]
    : scanning ? '检测中…' : items ? '未检测到本机 CLI' : '检测失败'
  async function run(action: 'login' | 'probe') {
    setBusy(action)
    setError('')
    try {
      if (action === 'probe') {
        setInfo(undefined)
        setInfo(await bridge.call('probe', { id: a.id }))
        return
      }
      if (a.id === 'claude') {
        if (!await bridge.call('claudeLogin')) return
      } else {
        setInfo(await bridge.call('codexLogin'))
      }
      await scan()
    } catch (e: any) {
      setError(e.message.replace(/^.*Error: /, ''))
    } finally {
      setBusy('')
    }
  }
  return (
    <div className="agentEntry">
      <div className="row">
        <button className="agentToggle" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          <AgentName id={a.id} />
          {cli?.version && <span className="muted">v{cli.version}</span>}
        </button>
        {busy === 'login' ? (
          <span className="row muted"><LoaderCircle size={14} className="spin" />等待授权…</span>
        ) : (
          <span className={'loginState auth-' + cli?.auth}>{status}</span>
        )}
        {!hideLogin && !scanning && busy !== 'login' && (
          <button className="secondary" disabled={!!busy} onClick={() => run('login')}>登录</button>
        )}
        <button className="agentExpand" aria-label={a.name + ' 详情'} aria-expanded={expanded}
          onClick={() => expand(!expanded)}>
          {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </button>
      </div>
      {expanded && (
        <div className="agentDetail">
          {cli?.auth === 'external' && <p>当前服务商无需登录 OpenAI 账号。中转服务的授权由本机配置管理。</p>}
          {cli && <p className="mono">本机 CLI　{cli.path}</p>}
          <p className="mono">适配器　{'@agentclientprotocol/' +
            (a.id === 'claude' ? 'claude-agent-acp' : 'codex-acp')}{info?.version && metaGap + info.version}</p>
          <div className="row">
            <button className="secondary" disabled={!!busy} onClick={() => run('probe')}>
              {busy === 'probe' ? <LoaderCircle className="spin" /> : <Activity />}
              {busy === 'probe' ? '检测中…' : '检测连接'}
            </button>
            {info && <span className="ok"><Check size={14} />连接正常{info.load && (isWindows ? '  支持恢复会话' : ' · 支持恢复会话')}</span>}
          </div>
          {info && <div className="agentCapabilities" aria-label="ACP 能力">
            {Object.entries({ 图片输入: info.images,
              系统提示: info.systemPrompt }).map(([name, supported]) =>
              <span key={name} className={supported ? 'ok' : 'muted'}>{name}{metaGap}{supported ? '支持' : '未声明'}</span>)}
          </div>}
        </div>
      )}
      {error && <div role="alert" className="error">{error}</div>}
    </div>
  )
}
function Agents() {
  const { items, scanning } = inventory()
  const agents = store((s) => s.state.agents)
  return (
    <div className="agentSettings">
      <div className="row">
        <strong>内置 Agent{metaGap}{agents.length}</strong>
        <span className="spacer" />
        <button className="secondary" disabled={scanning} onClick={scan}>
          <RefreshCw className={scanning ? 'spin' : ''} />
          {scanning ? '检测中…' : '刷新检测'}
        </button>
      </div>
      <div className="setup agentList">
      {agents.map((a) => (
        <Setup key={a.id} a={a} cli={items?.find((c) => c.id === a.id)} />
      ))}
      </div>
      {items?.filter((c) => !agents.some((a) => a.id === c.id)).map((c) => (
        <div className="setup" key={c.id}>
          <div className="row">
            <strong>{c.name}</strong>
            <span className="mini">本机发现</span>
            <div className="spacer" />
          </div>
          <LocalStatus cli={c} />
          {c.unverified && <div className="hint">仅匹配到文件名，可能是同名工具。</div>}
        </div>
      ))}
    </div>
  )
}
const GitHub = React.lazy(() => import('./GitHub').then(m => ({ default: m.GitHub })))
const TaskGitHub = React.lazy(() => import('./GitHub').then(m => ({ default: m.TaskGitHub })))
const Question = React.lazy(() => import('./Question'))
const RewindHistory = React.lazy(() => import('./RewindHistory'))

function TaskBody({ children }: { children: React.ReactNode }) {
  return isWindows ? <div className="taskBody">{children}</div> : children
}

function NewTask({
  current,
  initial,
  draft,
  close,
  open,
  add,
}: {
  current: string
  initial?: string
  draft?: GitHubDraft
  close: () => void
  open: (id: string, p: string) => void
  add: () => Promise<string | null>
}) {
  const projects = store((s) => s.state.projects).filter(p => !p.removed)
  const channels = store(s => s.state.codexChannels)
  const [id, p] = useState(current || projects[0]?.id || ''),
    [options, configure] = useState<Record<string, WorkflowOptions>>({}),
    [mode, setMode] = useState<'auto' | 'single' | 'custom'>('auto'),
    [steps, setSteps] = useState<PlanStep[]>(),
    [manual, m] = useState(false),
    [geminiWorker, chooseGemini] = useState(false),
    [busy, s] = useState(false)
  const repo = projects.find((v) => v.id === id)
  const [claudeMode, setClaudeMode] = useState<ClaudeMode>()
  const auto = !draft && mode === 'auto'
  const multi = !draft && !!repo && mode !== 'single'
  const geminiDetected = inventory(s => s.items?.some(c => c.id === 'gemini'))
  const template = multi && mode === 'custom' ? steps : undefined
  function selectProject(value: string) {
    setSteps(undefined)
    setClaudeMode(undefined)
    chooseGemini(false)
    p(value)
  }
  const { text, set: x, input: prompt, attachments: media, composerProps } =
    useComposer({ text: draft?.text ?? initial ?? '', images: [] }, toast)
  const voice = useDictation(prompt, x, toast, busy)
  const configured = options[id] ?? (draft ? {
    rules: repo?.workflow?.rules, codexMode: draft.review ? 'read-only' : 'workspace-write',
  } as WorkflowOptions : repo?.workflow) ?? {}
  const archivedBase = store(s => repo && configured.baseBranch &&
    archivedBranches(repo, s.state.tasks).has(configured.baseBranch))
  // Override the saved default for this task only, so restoring the session brings it back.
  const defaults = archivedBase ? { ...configured, baseBranch: '' } : configured
  const codexMode = defaults.codexMode ?? defaultTaskMode
  const agent = (multi ? defaults.planner : defaults.executor) || 'codex'
  const claudeMain = agent === 'claude' && !draft && (!multi || auto)
  const codexOnly = auto && agent === 'codex' && codexMode === 'read-only'
  const workflow = codexOnly && defaults.executor && defaults.executor !== 'codex'
    ? { ...defaults, executor: 'codex', model: '' } : defaults
  function update(values: WorkflowOptions) {
    // Preserve the previous executor when switching out of read-only before submitting.
    const source = values.model == null ? defaults : workflow
    configure({ ...options, [id]: { ...source, ...values } })
  }
  const canUseGemini = auto && !manual && geminiDetected && !codexOnly
  const useGemini = canUseGemini && geminiWorker
  const usesCodex = useGemini ? agent === 'codex' : template ? template.some(item => item.agent === 'codex') || manual
    : (auto && agent === 'codex') || !workflow.executor || workflow.executor === 'codex'
  const agents = store((s) => s.state.agents)
  const canStart = !!repo && !busy && !voice.active && !media.loading
  async function submit() {
    if (!canStart) return
    s(true)
    const task = await call('create', { project: id, agent, text, auto, team: multi && !auto, manual: multi && manual,
      claudeMode: claudeMain ? claudeMode : undefined,
      geminiWorker: useGemini, workflow, images: media.images, template, github: draft?.source, title: draft?.title })
    if (task) open(task, id)
    s(false)
  }
  return (
    <div className="veil">
      <div className="modal form taskForm" role="dialog" aria-modal="true" aria-labelledby="taskHeading" {...composerProps}>
        <div className="row">
          <h2 id="taskHeading">{draft ? '新建任务' + metaGap + draft.title : '新建任务'}</h2>
          <span className="spacer" />
          <button onClick={close} title="关闭">
            <X size={18} />
          </button>
        </div>
        <TaskBody>
        {draft ? <div className="ghImport">
          {draft.source.repo}{metaGap}{draft.source.sha ? '从提交 ' + draft.source.sha.slice(0, 10) + ' 创建独立工作区' : '从项目本地分支创建工作区'}。
          请先核对外部代码、描述及日志，确认可信后再启动 Agent。
        </div> : <><label className="taskProject">
          本地项目
          <div className="row">
            {!!projects.length && (
              <select aria-label="本地项目" value={id} onChange={(e) => selectProject(e.target.value)}>
                {projects.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            )}
            <button
              className="secondary"
              onClick={async () => {
                const r = await add()
                if (r) selectProject(r)
              }}
            >
              <FolderPlus />
              打开文件夹
            </button>
          </div>
        </label>
        {repo?.base ? <BranchPicker key={repo.id} project={repo} workflow={workflow} update={update}/> : repo ? (
          <div className="hint">
            普通文件夹{metaGap}并行任务共用同一目录，请避免同时修改同一文件。
          </div>
        ) : (
          <div className="hint">请选择可信的本地项目。普通文件夹也支持多 Agent 协作。</div>
        )}
        <div className="modes" role="group" aria-label="任务模式">
          {([
            ['auto', Bot, '自动编排'], ['single', SquareTerminal, '单 Agent 执行'],
            ['custom', Users, '自定义团队'],
          ] as const).map(([key, Icon, label]) => (
            <button key={key} disabled={key === 'custom' && !repo} aria-pressed={mode === key}
              className={mode === key ? 'sel' : ''} onClick={() => {
                setMode(key)
                setSteps(undefined)
                prompt.current?.focus({ preventScroll: true })
              }}>
              <Icon/>{label}
            </button>
          ))}
        </div>
        {auto && <div className="hint">{isWindows ? '主助手按需分派子任务并验收' : '主助手按需并行分工，逐项接收结果并续派。成员共用工作区和分支。'}</div>}</>}
        <textarea
          ref={prompt}
          autoFocus
          className="prompt" aria-label="任务描述"
          readOnly={busy}
          value={text}
          onChange={(e) => x(e.target.value)}
          placeholder="描述你希望完成的工作（可留空，Shift + 回车换行）"
          onKeyDown={e => sendOnEnter(e, submit)}
        />
        {media.thumbnails}
        <div className="row taskTools">
          {voice.button}
          <button onClick={media.pick}><ImagePlus size={15}/>添加图片</button>
          {!draft && repo?.base && <Issues key={repo.id} project={repo} call={call}
            onImport={value => x(draft => draft ? draft + '\n\n' + value : value)} />}
        </div>
        {multi && mode === 'custom' && <TeamTemplates key={id} project={id} agents={agents}
          channels={channels} workerChannel={workflow.workerChannel}
          executor={workflow.executor || agent} steps={steps} update={setSteps}/>}
        {repo && <div className="roleGrid">
          {multi && <label>{auto ? '主助手' : template ? '协调与汇总' : '制定计划'}
            <AgentSelect value={agent} set={planner => update({ planner, plannerModel: '' })} />
          </label>}
          {!template && <label>{auto ? '子任务执行者' : '执行任务'}
            {codexOnly ? <select disabled><option value="codex">Codex（只读）</option></select>
              : multi ? <select value={useGemini ? 'gemini' : workflow.executor || ''} onChange={e => {
              chooseGemini(e.target.value === 'gemini')
              if (e.target.value !== 'gemini') update({ executor: e.target.value, model: '' })
            }}>
              <option value="">由主助手分配</option>
              {canUseGemini && <option value="gemini">Gemini CLI（仅本次）</option>}
              {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select> : <AgentSelect value={agent} set={executor => update({executor, model: ''})} />}
          </label>}
        </div>}
        {repo && <ChannelFields channels={channels} workflow={workflow} main={agent === 'codex'}
          workers={multi && !useGemini && (template ? template.some(s => s.agent === 'codex') : !workflow.executor || workflow.executor === 'codex')}
          disabled={busy} update={update} />}
        {repo && claudeMain && <label className="taskPermission">Claude 执行权限
          <Permissions modes={claudeModes} value={claudeMode} disabled={busy} change={setClaudeMode} reset={() => setClaudeMode(undefined)} />
          <span className="hint">{claudeMode ? claudeModes[claudeMode].detail : '沿用 Claude Code 的权限设置。'}</span>
        </label>}
        {repo && usesCodex && <label className="taskPermission">Codex 执行权限
          <select aria-label="Codex 执行权限" value={codexMode} onChange={e => update({ codexMode: e.target.value as CodexMode })}>
            {Object.entries(codexModes).map(([id, mode]) => <option key={id} value={id}>{mode.name}</option>)}
          </select>
          <span className="hint">{codexModes[codexMode].detail}</span>
        </label>}
        {multi && <label className="inline">
          <input type="checkbox" checked={manual} onChange={e => m(e.target.checked)} />分派前确认计划
        </label>}
        {auto && manual && <div className="hint">使用原有的分工计划，确认后再启动子任务。主助手可按所选权限直接操作项目。</div>}
        {useGemini && <div className="hint">子任务及继承的对话将发送给本机 Gemini CLI，使用它的登录和权限设置。</div>}
        {repo && <AutomationSettings workflow={workflow} update={update} git={!!repo.base} />}
        {repo && !draft && <details className="taskDefaults">
          <summary>项目规则与默认配置{workflow.setupCommand?.trim() && metaGap + '将运行初始化命令'}</summary>
          <RoleDefaults workflow={workflow} update={update} git={!!repo.base} />
          <button className="secondary" onClick={async () => {
            if (await call('workflow', { project: id, workflow }) !== null) toast('已保存当前项目的默认配置')
          }}>保存为项目默认配置</button>
        </details>}
        </TaskBody>
        <div className="row taskFooter">
          <div className="hint">{multi ? '任务和上下文可能发给多家模型服务。'
            : text.trim() || media.images.length ? '开始任务后才会发送内容。' : '先进入工作区，稍后再发送消息。'}</div>
          <span className="spacer" />
          <button className="primary" disabled={!canStart} onClick={submit}>
            {busy ? '正在创建…' : <>开始任务 <span>↵</span></>}
          </button>
        </div>
      </div>
    </div>
  )
}
function Plan({ t }: { t: Task }) {
  const channels = store(s => s.state.codexChannels)
  const codexOnly = readOnlyTeam(t)
  const [steps, set] = useState<PlanStep[]>(() => (t.steps || []).map(s => codexOnly ? { ...s, agent: 'codex' } : s))
  function edit(i: number, v: Partial<PlanStep>) {
    set(steps.map((s, k) => (k === i ? { ...s, ...v } : s)))
  }
  return (
    <div className="setup form taskPlan">
      <h3>确认分工</h3>
      {t.auto?.work && <p>主助手并行处理{isWindows ? '：' : ' · '}{t.auto.work}</p>}
      {steps.map((s, i) => (
        <div key={i}>
          <div className="row">
            <strong>
              {i + 1}. {s.title}
            </strong>
            <span className="spacer" />
            {codexOnly ? <span>Codex（只读）</span>
              : <AgentSelect label={'子任务助手 ' + (i + 1)} value={s.agent} set={(agent) => edit(i, { agent })} />}
            {s.agent === 'codex' && <ChannelSelect label={'子任务渠道 ' + (i + 1)} channels={channels}
              value={s.channel ?? t.workflow?.workerChannel} change={channel => edit(i, { channel })} />}
          </div>
          {s.after && <p>依赖任务 {s.after}</p>}
          <textarea aria-label={'子任务描述 ' + (i + 1)} value={s.brief} onChange={(e) => edit(i, { brief: e.target.value })} />
        </div>
      ))}
      <button className="primary" onClick={() => call('launch', { id: t.id, steps })}>
        启动 {steps.length} 项任务
      </button>
    </div>
  )
}
const ReplyContent = React.lazy(() => import('./ReplyContent'))
const Reply = React.memo(function Reply({
  text, live, openLink,
}: { text: string; live: boolean; openLink: (href: string) => void }) {
  // Only pace new output. Never replay a completed reply or delay its final text.
  const [shown, setShown] = useState(live ? '' : text)
  useEffect(() => {
    if (!live || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(text)
      return
    }
    let offset = text.startsWith(shown) ? shown.length : 0
    if (offset === text.length) return
    const timer = window.setInterval(() => {
      offset += Math.ceil((text.length - offset) / 4)
      if (/[\uD800-\uDBFF]/.test(text.charAt(offset - 1))) offset++
      setShown(text.slice(0, offset))
      if (offset >= text.length) clearInterval(timer)
    }, 28)
    return () => clearInterval(timer)
  }, [text, live])
  return (
    <article className={live ? 'streaming' : ''}>
      <React.Suspense fallback={<span>{live ? shown : text}</span>}>
        <ReplyContent text={live ? shown : text} openLink={openLink} />
      </React.Suspense>
    </article>
  )
})

function CopyMessage({ text, label }: { text: string; label: '回复' | '消息' }) {
  return <button title={'复制' + label} onClick={() => void navigator.clipboard.writeText(text)
    .then(() => toast('已复制' + label), () => toast('无法复制，请手动选择文本。'))}><Copy size={13} /></button>
}

const historyPageSize = 80

function Conversation({ t, children, append, fork, rewind, openLink, openFile, quote, sent, restore }: {
  restore: (message: Task['messages'][number]) => void
  sent: number
  openFile: (path: string) => void
  quote: QuoteAction
  openLink: (href: string) => void
  t: Task
  children: React.ReactNode
  append: (value: string) => void
  fork?: (index: number) => void
  rewind?: (point: { index: number; token: string }) => void
}) {
  const memory = store(s => s.state.memPalace?.enabled ?? true)
  const saveScope = memoryScope(t.project)
  const saveLabel = '保存至' + memoryLabels[saveScope]
  async function remember(text: string) {
    const saved = await call('memPalace', {
      action: 'save', wing: t.project, kind: 'note', source: t.title, room: 'chat', content: text,
    })
    if (saved) toast(memoryReceipt(saveScope, saved.duplicate))
  }
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const lastTop = useRef(0)
  const [paused, pause] = useState(false)
  const [first, setFirst] = useState(() => Math.max(0, t.messages.length - historyPageSize))
  const anchor = useRef<{ node: Element; top: number } | null>(null)
  // Use stable, bounded tool groups so loading earlier history preserves the
  // absolute reply indices and already-expanded details.
  let start = Math.min(first, Math.max(0, t.messages.length - historyPageSize))
  while (start % historyPageSize && t.messages[start]?.role === 'tool' && t.messages[start - 1]?.role === 'tool') start--
  function earlier() {
    const firstRow = content.current?.querySelector(':scope > :not(.loadHistory)')
    const node = firstRow?.matches('.turnWork[open]') ? firstRow.children[1] : firstRow
    if (node && !follow.current) anchor.current = { node, top: node.getBoundingClientRect().top }
    setFirst(Math.max(0, start - historyPageSize))
  }
  React.useLayoutEffect(() => {
    const before = anchor.current
    if (before && before.node.isConnected) {
      const el = viewport.current!
      el.scrollTop += before.node.getBoundingClientRect().top - before.top
      lastTop.current = el.scrollTop
    }
    anchor.current = null
    if (follow.current && t.messages.length - first >= historyPageSize * 2)
      setFirst(t.messages.length - historyPageSize)
  }, [first, t.messages.length, paused])
  const live = t.phase === 'running' && !t.questions.length
  const last = t.messages.at(-1)
  function jump() {
    follow.current = true
    pause(false)
    const el = viewport.current!
    el.scrollTop = el.scrollHeight
    lastTop.current = el.scrollTop
  }
  // Only an accepted local send resumes following a thread the reader scrolled away from.
  React.useLayoutEffect(() => {
    if (sent) jump()
  }, [sent])
  function trackScroll(el: HTMLDivElement) {
    // Content can grow between our scroll write and its delayed scroll event.
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= 6) follow.current = true
    else if (el.scrollTop < lastTop.current) follow.current = false
    lastTop.current = el.scrollTop
    pause(!follow.current)
  }
  React.useLayoutEffect(() => {
    const observer = new ResizeObserver(() => {
      if (follow.current) jump()
    })
    observer.observe(content.current!)
    observer.observe(viewport.current!)
    jump()
    return () => observer.disconnect()
  }, [])

  // ACP can interleave messages with compaction chunks or leave an unfinished
  // operation behind after Stop. Only the active turn can still be running.
  const prefix = React.useMemo(() => turnPrefix(t.messages, start), [t.id, start])
  const { activeStart, failureIndex, turns } = React.useMemo(() => {
    const active = t.phase === 'running' || t.phase === 'waiting'
    let activeStart = active ? start : t.messages.length
    let failureIndex = -1
    if (active || (isWindows && t.phase === 'failed' && t.error)) {
      for (let i = t.messages.length - 1; i >= start; i--) {
        const m = t.messages[i]
        if (active && m.turn) { activeStart = i; break }
        if (!active && m.role === 'system' && m.text === t.error) { failureIndex = i; break }
      }
    }
    const turns = Array.from(conversationTurns(t, start, prefix), turn => {
      const compact = isWindows && turn.latest && live && !turn.timing?.interrupted
      const showStatus = compact && t.setupRun?.status !== 'running' &&
        !(last?.compact && last.text === '正在压缩上下文') &&
        !(last?.role === 'agent' && turn.workEnd === turn.end && turn.from === turn.end - 1)
      const activity = isWindows ? turnActivity(t, turn.origin, turn.end, turn.latest, showStatus) : undefined
      return { ...turn, compact, activity }
    })
    return { activeStart, failureIndex, turns }
  }, [t, start, prefix, live, last])
  function renderMessages(from: number, end: number, { final = -1, finished, work, markers }: {
    final?: number; finished?: number; work?: React.ReactNode[]; markers?: React.ReactNode[]
  } = {}) {
    const rows: React.ReactNode[] = []
    for (let i = from; i < end; i++) {
      const m = t.messages[i]
      if (i === failureIndex) continue
      if (m.role === 'system' && m.draftText !== undefined) {
        // A cancelled request must remain accessible outside collapsed work logs.
        const target = markers ?? rows
        target.push(<div className="system" key={'unsent-' + i}>
          <SentQuotes quotes={m.quotes} />
          {!!m.images?.length && <SentImages id={t.id} images={m.images} />}
          {m.text} <button className="secondary" onClick={() => restore(m)}>恢复到输入框</button>
        </div>)
      } else if (m.rewound) {
        rows.push(<React.Suspense key={m.rewound.key} fallback={<p>{m.text}</p>}>
          <RewindHistory id={t.id} record={m.rewound} append={append}/>
        </React.Suspense>)
      } else if (m.compact) {
        if (isWindows) {
          const detail = m.compact.error || m.compact.summary
          const failed = !!m.compact.error || m.text === '上下文压缩失败'
          const title = m.text === '正在压缩上下文' && i < activeStart ? '上下文压缩未确认' : m.text
          const target = markers ?? rows
          target.push(detail ? <details key={'compact-' + i} className="compactMarker" data-failed={failed}>
            <summary><span>{title}</span><ChevronRight size={13}/></summary>
            <div>{detail}</div>
          </details> : <div key={'compact-' + i} role="status" className="compactMarker" data-failed={failed}>{title}</div>)
        } else rows.push(<details key={i} className="agentPlan">
          <summary>{m.text}</summary><div className="planText">{m.compact.error || m.compact.summary || 'Agent 未提供摘要。'}</div>
        </details>)
      } else if (m.role === 'tool') {
        const start = i
        while (i + 1 < end && (i + 1) % historyPageSize && t.messages[i + 1]?.role === 'tool') i++
        const tools = t.messages.slice(start, i + 1)
        rows.push(<ToolGroup key={start} tools={tools} cwd={t.cwd} ended={start < activeStart} />)
      } else if (m.role === 'agent') {
        const index = i
        const streaming = live && m === last
        const { text, titles } = browserReply(m, streaming)
        if (titles.length) {
          const activity = work ?? rows
          activity.push(<BrowserCompletions key={'completion-' + i} titles={titles} />)
        }
        const reply = streaming && t.auto ? text.replace(/^\s*ABF_AUTO_.*$/m, '').trimEnd() : text
        if (!reply.trim()) continue
        rows.push(<div key={i} className="replyTurn">
          <Reply text={reply} live={streaming} openLink={openLink} />
          {i === final && <div className="replyActions">
            <CopyMessage text={reply} label="回复" />
            <ReadAloud text={reply} toast={toast} />
            <ActionMenu label="更多回复操作" trigger={<Ellipsis size={16} />}>
              <button onClick={() => quote(reply)}>
                <Quote />引用回复
              </button>
              {memory && <button onClick={() => remember(reply)}><Brain />{saveLabel}</button>}
              {fork && <button onClick={() => fork(index)}><GitFork />从这条回复分支</button>}
            </ActionMenu>
            {finished != null && <CompletionTime at={finished} />}
          </div>}
        </div>)
      } else {
        const bubble = <div key={i} className={m.role}>
          {!!m.images?.length && <SentImages id={t.id} images={m.images} />}
          {isWindows && m.role === 'system' ? m.text.replace(/^(已添加 AG-\d+|已发往 AG-\d+|未发送) · /, '$1' + metaGap) : m.text}
        </div>
        if (m.role !== 'user') {
          rows.push(bubble)
          continue
        }
        const point = rewind && t.rewindPoints?.find(p => p.index === i)
        rows.push(
          <div key={i} className="userTurn">
            <SentQuotes quotes={m.quotes} />
            {bubble}
            {(m.text || point) && <div className="userActions">
              {m.memorySaved && <span className="memoryReceipt" role="status">
                <Check size={13} />{memoryReceipt(m.memorySaved.scope, m.memorySaved.duplicate)}
              </span>}
              {m.text && <CopyMessage text={m.text} label="消息" />}
              {memory && m.text && <button title={saveLabel} onClick={() => remember(m.text)}><Brain size={13} /></button>}
              {rewind && point && <ActionMenu label="更多消息操作" trigger={<Ellipsis size={16} />}>
                <button title="回到此轮之前，不撤销文件修改" onClick={() => rewind(point)}>
                  <Undo2 />回退到此轮之前
                </button>
              </ActionMenu>}
            </div>}
          </div>,
        )
      }
    }
    return rows
  }

  const rows: React.ReactNode[] = []
  for (const { origin, from, workEnd, end, timing, final, latest, expanded, compact, activity } of turns) {
    rows.push(...renderMessages(Math.max(origin, start), from))
    // Windows keeps the current streamed answer outside the collapsed log.
    const split = compact && last?.role === 'agent' && workEnd === end ? end - 1 : workEnd
    const markers: React.ReactNode[] = []
    const work = renderMessages(from, split, { markers })
    // A final reply and a completion may share one ACP message.
    const answers = renderMessages(split, end, { final, finished: timing?.finished, work })
    if (latest && (t.progress?.length || t.plans?.length))
      work.push(<AgentProgress key="progress" task={t} expandCurrent={compact} />)
    rows.push(...markers)
    rows.push(<TurnWork key={'work-' + origin} timing={timing} expanded={expanded && !compact && !(isWindows && latest && t.phase === 'failed')}
      activity={activity}>{work}</TurnWork>)
    rows.push(...answers)
    if (activity?.files.size) rows.push(<TurnFiles key={'files-' + origin} files={activity.files} open={openFile} />)
  }
  return (
    <div className="conversation">
      <SelectionMenu root={content} quote={quote} />
      <div className="scroll messages" ref={viewport} onScroll={e => trackScroll(e.currentTarget)}>
        <div ref={content} className="transcript" onClick={e => {
          if (!(e.target as Element).closest('.turnWork summary')) return
          // Let the disclosure resize in place before resuming auto-scroll.
          follow.current = false
          requestAnimationFrame(() => { if (viewport.current) trackScroll(viewport.current) })
        }}>
          {start > 0 && <button className="loadHistory" onClick={() => {
            follow.current = false
            pause(true)
            earlier()
          }}>{isWindows ? `加载之前的消息 (${start})` : `显示更早的消息 · 还有 ${start} 条`}</button>}
          {rows}
          {!isWindows && live && last?.role !== 'agent' && (
            <div className="thinking" role="status">
              {last?.role === 'tool' ? '正在处理' : '正在思考'}
              <i /><i /><i />
            </div>
          )}
          {children}
        </div>
      </div>
      {paused && (
        <button className="jumpLatest" onClick={jump} title="回到最新消息">
          <ArrowDown size={16} />
        </button>
      )}
    </div>
  )
}

const quickPrompts = [
  { icon: Lightbulb, label: '制定计划', prompt: drafts.plan },
  { icon: FileText, label: '总结会话', prompt: drafts.summarize },
]

function sendOnEnter(event: React.KeyboardEvent<HTMLTextAreaElement>, send: () => Promise<void>) {
  if (composing(event.nativeEvent) || event.key !== 'Enter' || event.shiftKey) return
  event.preventDefault()
  if (!event.repeat) void send()
}

function ComposerTools({ append, pick }: { append: (value: string) => void; pick: () => void }) {
  const menu = useRef<HTMLDivElement>(null)
  async function pickReferences() {
    menu.current?.hidePopover()
    const paths: string[] | null = await call('pickReferences')
    if (paths?.length) append(drafts.paths(paths))
  }
  return (
    <>
      <button className="addTool" popoverTarget="composerTools" aria-label="添加" title="添加">
        <Plus size={19} />
      </button>
      <div id="composerTools" ref={menu} popover="auto" aria-label="添加">
        <strong>添加</strong>
        <button onClick={() => { menu.current?.hidePopover(); pick() }}>
          <ImagePlus size={17} />添加图片{!isWindows && <span>也可粘贴或拖入</span>}
        </button>
        <button onClick={pickReferences}>
          <Paperclip size={17} />文件和文件夹<span>{isWindows ? '仅插入路径' : '可拖入 · 仅插入本地路径'}</span>
        </button>
        <strong>快捷指令</strong>
        {quickPrompts.map(({ icon: Icon, label, prompt }) => (
          <button key={label} onClick={() => {
            menu.current?.hidePopover()
            append(prompt)
          }}>
            <Icon size={17} />{label}
          </button>
        ))}
      </div>
    </>
  )
}

function Permissions<M extends Record<string, { name: string; detail: string }>>({ modes, value, options, disabled, change, reset, prefix = '' }: {
  modes: M
  value?: string
  options?: { id: string }[]
  disabled: boolean
  change: (mode: keyof M & string) => void
  reset?: () => void
  prefix?: string
}) {
  const provider = 'bypassPermissions' in modes ? 'Claude' : 'Codex'
  const current = value && Object.hasOwn(modes, value) ? value : undefined
  const unsupported = options && !options.some(o => Object.hasOwn(modes, o.id))
  const title = unsupported ? '当前会话不支持切换权限' : disabled ? '处理结束后可切换权限'
    : current ? modes[current].detail : '选择 ' + provider + ' 执行权限'
  return <select className="chatMode" aria-label={provider + ' 权限'} title={title} data-mode={current}
    value={current ?? ''} disabled={disabled || unsupported}
    onChange={e => e.target.value ? change(e.target.value) : reset?.()}>
    {reset ? <option value="">跟随 Claude</option> : !current && <option value="" disabled>{value ? '自定义权限' : '权限'}</option>}
    {Object.keys(modes).map(id => <option key={id} value={id} title={modes[id].detail}
      disabled={options && !options.some(o => o.id === id)}>{prefix}{modes[id].name}</option>)}
  </select>
}

function ActionMenu({ label, trigger, children }: {
  label: string
  trigger: React.ReactNode
  children: React.ReactNode
}) {
  const id = React.useId()
  return <>
    <button className="menuTrigger" title={label} aria-label={label} popoverTarget={id}>{trigger}</button>
    <div className="actionMenu" id={id} popover="auto" role="group" aria-label={label}
      onClick={e => {
        if ((e.target as Element).closest('button') && e.currentTarget.matches(':popover-open')) e.currentTarget.hidePopover()
      }}>
      {children}
    </div>
  </>
}

function Detail({
  initial,
  t,
  open,
}: {
  t: Task
  open: (t: Task) => void
  initial: LocalDraft
}) {
  const { text, set, input, append, attachments, composerProps, saved, beginSend, quotes, setQuotes, restore } = useDraft(t.id, initial, toast)
  const commands = useCommandMenu(t, text, set)
  const [preview, setPreview] = useState<(ReplyMedia | ReplyFile) & { href: string }>()
  const viewingMedia = !!preview && preview.kind !== 'file'
  const openLink = React.useCallback((href: string) => {
    void call('openReplyLink', { id: t.id, href }).then((file: ReplyMedia | ReplyFile | undefined) => {
      if (file) setPreview({ ...file, href })
    })
  }, [t.id])
  const [forkIndex, setForkIndex] = useState<number>()
  const [tab, change] = useState('chat')
  const [sent, markSent] = useState(0)
  const [file, selectFile] = useState<string>()
  const [sideChat, showSideChat] = useState<boolean>()
  const state = store((s) => s.state),
    busy = ['waiting', 'queued', 'running', 'team'].includes(t.phase)
  const action = (op: string, extra: any = {}) => call(op, { id: t.id, ...extra })
  const sideDraft = useSideDraft(t.id, initial.side, toast)
  function quote(value: string, side = false) {
    const next = [...((side ? sideDraft.quotes : quotes) ?? []), value]
    try { validateQuotes(next) } catch (e: any) { toast(e.message); return }
    if (side) {
      showSideChat(true)
      sideDraft.edit({ quotes: next })
    } else {
      setQuotes(next)
      input.current?.focus()
    }
  }
  const references = useReferenceMenu(t, text, set, input)
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (viewingMedia && e.key === 'Escape' && !document.fullscreenElement &&
          !document.querySelector('dialog[open], .veil, :popover-open')) setPreview(undefined)
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  }, [viewingMedia])
  const [submitting, setSubmitting] = useState(false)
  const [configuring, setConfiguring] = useState(false)
  async function configure(op: string, data: object) {
    if (configuring || submitting || busy) return null
    setConfiguring(true)
    try {
      return await action(op, data)
    } finally {
      setConfiguring(false)
    }
  }
  const [origin, setOrigin] = useState('')
  useEffect(() => {
    let current = true
    void bridge.call('previewAccess', { id: t.id }).then(value => { if (current) setOrigin(value) })
    const off = bridge.onPreview((id, url) => {
      if (id === t.id) { current = false; setOrigin(url) }
    })
    return () => { current = false; off() }
  }, [t.id])
  const unavailable = !state.agents.some(a => a.id === t.agent)
  const root = t.parent && state.tasks.find(task => task.id === (t.teamRoot ?? t.parent))
  const permissionBlocked = !!root && !canWakeWorker(root, t)
  const canSteer = t.phase === 'running' || (t.auto && t.phase === 'team')
  const sendLocked = unavailable || permissionBlocked || (isWindows && t.questions.length > 0) || t.phase === 'plan' || (busy && !canSteer)
  const controlsLocked = busy || sendLocked || submitting
  const permission = t.controls?.find(c => c.kind === 'mode')
  const githubProject = (t.github || t.pr) && state.projects.find(p => p.id === t.project && p.base)
  const hasDraft = !!text.trim() || !!attachments.images.length
  const voice = useDictation(input, set, toast, submitting || tab !== 'chat')
  const canSend = !sendLocked && hasDraft && !attachments.loading && !submitting && !configuring && !voice.active
  async function send() {
    if (!canSend) return
    setSubmitting(true)
    const draftVersion = beginSend()
    try {
      const result = await action('send', { text, quotes, images: attachments.images, draftVersion })
      if (isWindows && result !== null) markSent(n => n + 1)
      if (result !== null && saved.current.version === draftVersion) {
        set((current) => current === text ? '' : current)
        if (quotes?.length) setQuotes([])
        attachments.clear()
      }
    } finally {
      setSubmitting(false)
    }
  }
  const views = [
    ...(githubProject ? [['github', t.pr ? 'PR #' + t.pr.number : t.github?.kind === 'issue' ? 'Issue #' + t.github.number : 'CI', Github] as const] : []),
    ...(t.cwd ? [['files', '文件', Folder], ['preview', '预览', Monitor],
      ['artifacts', '产物', Package]] as const : []),
  ]
  return (
    <>
      {preview && <ReplyViewer key={preview.href} preview={preview} close={() => setPreview(undefined)}
        reveal={() => action('revealFile', { path: preview.path })}
        quickLook={() => action('openReplyLink', { href: preview.href, quickLook: true })} />}
      <header className={'detailhead' + (viewingMedia ? '' : ' drag')} inert={viewingMedia}>
        <div className="sessionTitle" title={'AG-' + t.seq + ' · ' + t.title}>{t.title}</div>
        <div className="spacer" />
        {tab !== 'chat' && <button onClick={() => change('chat')}><MessageSquare size={16} />对话</button>}
        {views.length > 0 && <ActionMenu label="切换工作区视图" trigger={<>
          {views.find(([key]) => key === tab)?.[1]}
          <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <circle cx="5" cy="5.5" r="2.4" /><circle cx="5" cy="14.5" r="2.4" />
            <path d="M11 5.5h6M11 14.5h6" />
          </svg>
        </>}>
          {views.map(([key, label, Icon]) =>
            <button key={key} aria-pressed={tab === key} onClick={() => { selectFile(undefined); change(key) }}>
              <Icon />{label}{tab === key && <Check />}
            </button>)}
          {t.cwd && <><hr /><button onClick={() => action('reveal')}><FolderOpen />在{fileManager}中显示</button></>}
        </ActionMenu>}
        <button title={sideChat ? '收起侧聊' : '打开侧聊'} aria-expanded={!!sideChat}
          onClick={() => showSideChat(!sideChat)}><PanelRight size={16} /></button>
      </header>
      <div className="detail" inert={viewingMedia}>
        <div className="thread">
          {tab === 'github' && githubProject ? (
            <React.Suspense><TaskGitHub t={t} project={githubProject} append={value => { append(value); change('chat') }}/></React.Suspense>
          ) : tab === 'files' || tab === 'artifacts' ? (
            <Files key={tab} initialPath={file} t={t} action={action} artifacts={tab === 'artifacts'}
              quote={value => {
                if (text.length + value.length + 2 > 256000) { toast('草稿过长，请缩短选区或先处理现有草稿。'); return }
                append(value); change('chat'); requestAnimationFrame(() => input.current?.focus())
              }} />
          ) : tab === 'preview' ? (
            <Preview t={t} onAnnotate={async (text, file) => {
              if (await attachments.add([file])) { append(text); change('chat') }
            }} />
          ) : (
            <>
              <Team t={t} state={state} call={call} />
              <Conversation t={t} sent={sent} restore={restore} quote={quote} openLink={openLink} append={append}
                openFile={path => { selectFile(path); change('files') }}
                rewind={t.phase !== 'review' || t.teamInbox?.length || t.folded || submitting || configuring || t.rewindPending ? undefined : async point => {
                  const version = saved.current.version
                  if (await configure('rewind', { ...point, updated: t.updated })) {
                    if (!hasDraft && !quotes?.length && version === saved.current.version) {
                      set(t.messages[point.index].text)
                      setQuotes(t.messages[point.index].quotes ?? [])
                      input.current?.focus()
                    }
                    toast('会话已回退，原消息保存在本地回退记录中。')
                  }
                }}
                fork={busy || t.phase === 'plan' || t.folded ? undefined : setForkIndex}>
                {unavailable && <p className="hint">原 Agent 已不可用，历史记录仍可查看。</p>}
                {t.phase === 'ready' && t.checkoutPending && t.error &&
                  <p role="alert" className="hint">工作区尚未就绪，发送消息时将重试。{t.error}</p>}
                {t.phase === 'paused' && !t.cwd && t.github?.kind === 'issue' && t.agent === 'codex' &&
                  t.workflow?.codexMode === 'read-only' && t.pending &&
                  <button className="primary" onClick={() => action('analyzeIssue')}>只读分析</button>}
                {isWindows && t.phase === 'failed' && t.error && <aside role="alert" className="turnFailure">
                  <CircleAlert size={16}/><div>{t.error}</div>
                </aside>}
                {t.after && t.phase === 'queued' && <p className="hint">等待前置任务完成并提交改动。</p>}
                {t.setupRun && t.setupRun.status !== 'passed' && <SetupStatus key={t.workflow?.setupCommand} task={t} action={configure} />}
                {t.testRun?.status === 'failed' && t.testRun.output && <details className="automationStatus">
                  <summary>查看测试输出</summary><pre>{t.testRun.output}</pre>
                </details>}
                <AgentHints task={t} insert={!busy && t.phase !== 'plan' ? append : undefined}/>
                {t.phase === 'plan' && !unavailable && <Plan t={t} />}
                {t.questions.map((q) => (
                  <React.Suspense key={q.id} fallback={<p>正在载入问题…</p>}>
                    <Question request={q} submit={answer => action('answer', { key: q.id, ...answer })}/>
                  </React.Suspense>
                ))}
                {t.outbox?.map((item, index) => (
                  <div key={index}>
                    <SentQuotes quotes={item.quotes} />
                    <div className="user">
                      <div className="hint">待发送{item.images?.length ? ' · ' + item.images.length + ' 张图片' : ''}</div>
                      {item.text}
                    </div>
                  </div>
                ))}
              </Conversation>
              {forkIndex !== undefined && <Fork task={t} index={forkIndex} agents={state.agents}
                close={() => setForkIndex(undefined)} open={id => {
                  const task = store.getState().state.tasks.find(t => t.id === id)
                  setForkIndex(undefined)
                  if (task) open(task)
                }} />}
              <div className="composer" {...composerProps}>
                <ChannelFields channels={state.codexChannels}
                  workflow={{ ...t.workflow, workerChannel: workerChannelFor(t, state.tasks) }} main={t.agent === 'codex'}
                  workers={!!t.auto || t.role === 'lead'} session={!!t.session}
                  disabled={busy || unavailable || submitting || configuring || !!t.archived || !!t.folded}
                  update={value => void configure('switchChannel', 'workerChannel' in value
                    ? { channel: value.workerChannel, worker: true } : { channel: value.channel })}/>
                {origin && <div className="row previewAccess">
                  <Bot size={15} /><span>AI 可操作 {origin}</span>
                  <button onClick={() => action('preview', { action: 'allow', enabled: false })}>关闭授权</button>
                </div>}
                {permissionBlocked && <div className="hint" role="status">
                  该成员的权限与主助手当前权限不兼容，无法直接发送消息。请回到主会话重新分派。
                </div>}
                <QuoteDraft quotes={quotes} change={setQuotes} />
                {attachments.thumbnails}
                {commands.menu}
                {references.menu}
                <textarea
                  ref={input}
                  aria-label="输入消息"
                  autoFocus={t.phase === 'ready'}
                  onFocus={e => { commands.focus(true); references.track(e.currentTarget) }}
                  onBlur={() => { commands.focus(false); references.blur() }}
                  onSelect={e => references.track(e.currentTarget)}
                  aria-activedescendant={references.index >= 0 ? 'reference-' + references.index :
                    commands.index < 0 ? undefined : 'agent-command-' + commands.index}
                  title={[t.cwd && '输入 @ 引用工作区文件和技能', t.commands?.length && '输入 / 查看可用的 Agent 指令'].filter(Boolean).join(isWindows ? '\n' : ' · ')}
                  value={text}
                  onChange={e => { set(e.target.value); references.track(e.currentTarget) }}
                  placeholder={isWindows ? (sendLocked ? '暂存草稿' : canSteer ? '补充要求' : '输入消息')
                    : sendLocked ? '当前会话暂时无法发送' : canSteer ? '执行中，按回车发送补充消息…' : '输入消息…'}
                  onKeyDown={e => {
                    if (composing(e.nativeEvent)) return
                    if (!references.key(e) && !commands.key(e)) sendOnEnter(e, send)
                  }}
                />
                <div className="row composerBar">
                  <ComposerTools append={append} pick={attachments.pick} />
                  {supportsModeSwitch(t) && <Permissions
                    modes={t.agent === 'claude' ? claudeModes : t.project === 'chat' ? chatModes : codexModes}
                    value={t.session ? permission?.value : t.agent === 'claude' ? t.claudeMode : initialCodexMode(t)}
                    options={t.session && t.controls && !permission ? [] : permission?.options}
                    disabled={controlsLocked || configuring || !!t.archived}
                    reset={t.agent === 'claude' && !t.session ? () => void configure('chatMode', {}) : undefined}
                    change={mode => void configure('chatMode', { mode })} />}
                  {voice.button}
                  <div className="spacer" />
                  <ModelPicker task={t} disabled={controlsLocked || !!t.archived}
                    pending={configuring} change={configure} focusComposer={() => input.current?.focus()} />
                  {busy && <button className="stopTask" title="停止任务" aria-label="停止任务"
                    onClick={() => void action('stop')} />}
                  {(!busy || (isWindows && hasDraft && !sendLocked)) && <button className="primary send" title={busy ? '发送补充消息' : '发送'} disabled={!canSend}
                    onClick={() => void send()}>
                    <ArrowUp />
                  </button>}
                </div>
              </div>
              <UsageBar key={isWindows ? t.id : undefined} t={t} call={call} />
            </>
          )}
        </div>
        {sideChat !== undefined && <aside className="sidePane" hidden={!sideChat}>
          <SideChat t={t} state={state} sideDraft={sideDraft} onInsert={value => { append(value); change('chat') }} />
        </aside>}
      </div>
    </>
  )
}
function NewChat({ open, initial }: { open: (id: string) => void; initial: LocalDraft }) {
  const agents = store(s => s.state.agents)
  const channels = store(s => s.state.codexChannels)
  const [workflow, configure] = useState<WorkflowOptions>({})
  const [agent, setAgent] = useState(() => agents.find(a => a.id === localStorage.chatAgent)?.id || agents[0]?.id)
  const { text: draft, set: setDraft, input, append, attachments, composerProps, beginSend } = useDraft('new-chat', initial, toast)
  const [auto, setAuto] = useState(false)
  const [mode, setMode] = useState<CodexMode>(defaultChatMode)
  const [claudeMode, setClaudeMode] = useState<ClaudeMode>()
  const usesCodex = agent === 'codex' || auto
  const permissionHint = agent === 'claude' && claudeMode === 'bypassPermissions' ? claudeModes[claudeMode].detail
    : usesCodex && mode === 'agent-full-access'
    ? 'Codex 可直接读写本机文件、运行命令和联网，无需审批。'
    : usesCodex && mode === 'workspace-write' ? chatModes[mode].detail : undefined
  const [sending, setSending] = useState(false)
  const voice = useDictation(input, setDraft, toast, sending)
  const canSend = !sending && !voice.active && !attachments.loading && (!!draft.trim() || !!attachments.images.length)
  async function send() {
    if (!canSend) return
    setSending(true)
    const id = await call('chat', {
      ...workflow,
      agent, auto, mode: usesCodex ? mode : undefined, text: draft,
      claudeMode: agent === 'claude' ? claudeMode : undefined,
      images: attachments.images, draftVersion: beginSend(),
    })
    setSending(false)
    if (id) {
      localStorage.chatAgent = agent
      open(id)
    }
  }
  return (
    <div className="page newChat">
      <div className="traffic drag" aria-hidden="true" />
      <svg className="chatArt" viewBox="0 0 112 80" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="bubble" x1="0" y1="0" x2="1" y2="1">
            <stop stopColor="#779aff" /><stop offset="1" stopColor="#4846dc" />
          </linearGradient>
        </defs>
        <g transform="rotate(9 66 35)">
          <path d="M55 10h26a12 12 0 0 1 12 12v14a12 12 0 0 1-9 11v8l-12-7H55a12 12 0 0 1-12-12V22a12 12 0 0 1 12-12Z"
            fill="var(--white)" stroke="currentColor" strokeWidth="2"/>
          <path d="M59 22h21m-9 9h9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
        </g>
        <g transform="rotate(-7 46 46)">
          <path d="M32 22h28a15 15 0 0 1 15 15v13a15 15 0 0 1-15 15H43L29 73v-8a15 15 0 0 1-12-15V37a15 15 0 0 1 15-15Z" fill="url(#bubble)" />
          <g fill="white"><circle cx="34" cy="44" r="3"/><circle cx="46" cy="44" r="3"/><circle cx="58" cy="44" r="3"/></g>
        </g>
      </svg>
      <h1>{isWindows ? '今天想让我帮你完成什么？' : '新聊天'}</h1>
      {isWindows ? permissionHint && <p>{permissionHint}</p>
        : <p>不创建工作区。{permissionHint ?? '可直接拖入文件、文件夹或图片。'}</p>}
      <div className="composer" {...composerProps}>
        <ChannelFields channels={channels} workflow={workflow} main={agent === 'codex'} workers={auto}
          disabled={sending} update={value => configure({ ...workflow, ...value })}/>
        {attachments.thumbnails}
        <textarea ref={input} autoFocus aria-label="输入消息" placeholder="输入消息…" value={draft}
          onChange={e => setDraft(e.target.value)} onKeyDown={e => sendOnEnter(e, send)} />
        <div className="row">
          <ComposerTools pick={attachments.pick} append={append} />
          <AgentSelect value={agent} set={setAgent} label="聊天助手" marks={isWindows} />
          <label className="inline" title="主助手可主动分派任务，使用 abf 协作工具">
            <input type="checkbox" role="switch" checked={auto} onChange={e => setAuto(e.target.checked)} />自动编排
          </label>
          <div className="spacer" />
          {agent === 'claude' && <Permissions modes={claudeModes} value={claudeMode} disabled={sending}
            change={setClaudeMode} reset={() => setClaudeMode(undefined)} prefix={auto ? 'Claude ' : ''} />}
          {usesCodex && <Permissions modes={chatModes} value={mode} disabled={sending} change={setMode}
            prefix={agent === 'claude' ? 'Codex ' : ''} />}
          {voice.button}
          <button className="primary send" title="发送" onClick={send} disabled={!canSend}>
            <ArrowUp />
          </button>
        </div>
      </div>
      <div className="chatKeys">
        <span><kbd>Enter</kbd> 发送</span>
        <span><kbd>Shift</kbd> <kbd>Enter</kbd> 换行</span>
      </div>
    </div>
  )
}

function toggleMenu(button: HTMLButtonElement, popup: HTMLDivElement) {
  if (!popup.togglePopover()) return
  const place = () => {
    const rect = button.getBoundingClientRect()
    const below = rect.bottom + 4
    const top = below + popup.offsetHeight <= window.innerHeight - 8
      ? below : rect.top - popup.offsetHeight - 4
    popup.style.top = isWindows ? `clamp(calc(var(--titlebar-height) + 8px), ${top}px, ${window.innerHeight - popup.offsetHeight - 8}px)` : Math.max(8, top) + 'px'
    popup.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - popup.offsetWidth - 8)) + 'px'
  }
  place()
  const events = new AbortController()
  window.addEventListener('resize', place, { signal: events.signal })
  window.addEventListener('scroll', place, { capture: true, signal: events.signal })
  popup.addEventListener('beforetoggle', () => events.abort(), { once: true })
}

function sessionGroups(tasks: Task[]) {
  const visible = tasks.filter(t => !t.archived && !t.folded).sort(recentFirst)
  const groups = new Map(visible.map(task => [task.id, { task, members: [] as Task[] }]))
  for (const task of visible) {
    const parent = task.parent && groups.get(task.teamRoot ?? task.parent)
    // An archived lead must not hide its remaining conversations.
    if (parent && !parent.task.parent) {
      parent.members.push(task)
      groups.delete(task.id)
    }
  }
  return [...groups.values()]
}

type TeamToggle = { members: Task[]; expanded: boolean; toggle: () => void; selected: boolean }

function SessionGroup({ task, members, current, row }: {
  task: Task
  members: Task[]
  current?: string
  row: (task: Task, team?: TeamToggle) => React.ReactNode
}) {
  const key = 'teamExpanded.' + task.id
  const selected = members.find(t => t.id === current)?.id
  const [expanded, expand] = useState(() => !!selected || localStorage.getItem(key) === 'true')
  React.useLayoutEffect(() => {
    if (selected) expand(true)
  }, [selected])
  function toggle() {
    if (expanded) localStorage.removeItem(key)
    else localStorage.setItem(key, 'true')
    expand(!expanded)
  }
  return <>
    {row(task, { members, expanded, toggle, selected: !!selected })}
    {expanded && <div className="sessionMembers" role="group" aria-label={task.title + '的子会话'}>
      {members.map(t => row(t))}
    </div>}
  </>
}

function SidebarSessions({ tasks, current, open, chat }: {
  tasks: Task[]
  current?: string
  open: (task: Task) => void
  chat?: boolean
}) {
  const [renaming, rename] = useState('')
  const selectedRow = useRef<HTMLButtonElement>(null)
  // Reveal on navigation only. A manual fold must survive subsequent task updates.
  useEffect(() => {
    if (!current) return
    const frame = requestAnimationFrame(() => selectedRow.current?.scrollIntoView({ block: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }, [current])
  const groups = sessionGroups(tasks)
  function row(t: Task, team?: TeamToggle) {
    if (renaming === t.id) return <form key={t.id} className="renameProject" onSubmit={async e => {
      e.preventDefault()
      if (await call('session', { id: t.id, action: 'rename', title: e.currentTarget.sessionName.value })) rename('')
    }} onKeyDown={e => { if (e.key === 'Escape' && !(isWindows && composing(e.nativeEvent))) rename('') }}>
      <input autoFocus name="sessionName" aria-label="会话名称" required maxLength={100}
        defaultValue={t.title} onFocus={e => e.target.select()} />
      <button title="保存名称"><Check /></button>
      <button type="button" title="取消重命名" onClick={() => rename('')}><X /></button>
    </form>
    const hidden = team && !team.expanded ? team.members : []
    const waiting = t.phase === 'waiting' || hidden.some(m => m.phase === 'waiting')
    const running = t.phase === 'running' || hidden.some(m => m.phase === 'running')
    const label = team ? '主会话' : t.parent ? '子会话' : ''
    return (
      <div className={'sidebarSession' + (team ? ' sessionLead' : '')} key={t.id}>
        <button ref={t.id === current ? selectedRow : undefined} className={t.id === current ? 'selected' : ''}
          aria-current={t.id === current ? 'page' : undefined}
          data-selected-child={team?.selected && !team.expanded ? true : undefined}
          title={label ? label + ' AG-' + t.seq + ' · ' + t.title : t.title} onClick={() => open(t)}>
          {t.pinned ? <SessionPin className="sessionPin" /> : (t.parent || (chat && !team)) && <Mark id={t.agent} />}
          <span>{t.title}</span>
          {waiting ? <em title={t.phase === 'waiting' ? '等待回答' : '子任务待回答'}>待回答</em>
            : t.phase === 'plan' ? <em>待确认</em>
            : running && <i className="runningDot" title={t.phase === 'running' ? '执行中' : '子任务执行中'} />}
        </button>
        {team && <button className="teamToggle" aria-expanded={team.expanded}
          aria-label={(team.expanded ? '收起' : '展开') + t.title + '的子会话'}
          title={(team.expanded ? '收起' : '展开') + team.members.length + ' 个子会话'} onClick={team.toggle}>
          {team.expanded ? <ChevronDown /> : <ChevronRight />}{team.members.length}
        </button>}
        <SessionMenu task={t} memberCount={team?.members.length} rename={() => rename(t.id)} />
      </div>
    )
  }
  return groups.length ? <div className="recent">{groups.map(({ task, members }) =>
    members.length ? <SessionGroup key={task.id} task={task} members={members} current={current} row={row} />
      : row(task))}</div> : null
}

function SessionMenu({ task, memberCount, rename }: { task: Task; memberCount?: number; rename: () => void }) {
  const menu = useRef<HTMLDivElement>(null)
  const compact = isWindows && task.liveCompact && 'frozen' in task.liveCompact ? task.liveCompact : undefined
  const [pending, setPending] = useState(false)
  function change(action: 'pin' | 'archive') {
    menu.current?.hidePopover()
    void call('session', { id: task.id, action })
  }
  return <>
    <button className="sessionMore" aria-label={'管理会话 ' + task.title}
      popoverTarget={'session-' + task.id}
      onClick={e => { e.preventDefault(); toggleMenu(e.currentTarget, menu.current!) }}>
      <Ellipsis />
    </button>
    <div className="projectMenu" id={'session-' + task.id} popover="auto" ref={menu}>
      <button onClick={() => change('pin')}><SessionPin />{task.pinned ? '取消置顶' : '置顶会话'}</button>
      <button onClick={() => { menu.current?.hidePopover(); rename() }}><Pencil />重命名</button>
      {compact && <button disabled={pending} onClick={async () => {
        menu.current?.hidePopover()
        setPending(true)
        try { await call('freezeCompact', { id: task.id, frozen: !compact.frozen }) }
        finally { setPending(false) }
      }}>{compact.frozen ? <Play /> : <Pause />}{compact.frozen ? '恢复' : '暂停'}工具输出压缩</button>}
      {isWindows && <hr />}
      <button title={memberCount ? `停止并归档主会话和 ${memberCount} 个子会话` : '停止当前任务并关闭会话'}
        onClick={() => change('archive')}>
        <Archive />{memberCount ? '归档整组会话' : '归档会话'}
      </button>
    </div>
  </>
}

function SidebarProject({
  project, active, tasks, selectedTask, choose, open, create, archiveCount, showArchive,
}: {
  archiveCount: number
  showArchive: () => void
  project: State['projects'][number]
  active: boolean
  tasks: Task[]
  selectedTask?: Task
  choose: (id: string) => void
  open: (task: Task) => void
  create: () => void
}) {
  const key = 'projectExpanded.' + project.id
  const [expanded, setExpanded] = useState(() => localStorage.getItem(key) === 'true')
  const [editing, edit] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const current = selectedTask?.project === project.id ? selectedTask.id : undefined
  function expand(value: boolean) {
    localStorage.setItem(key, String(value))
    setExpanded(value)
  }
  useEffect(() => {
    if (current) expand(true)
  }, [current])
  async function manage(action: string, name?: string) {
    menu.current?.hidePopover()
    if (!await call('manageProject', { id: project.id, action, name })) return
    edit(false)
    if (action === 'remove') {
      localStorage.removeItem(key)
      if (active) choose('')
      toast('项目已移除，会话已归档，本地文件已保留。')
    }
  }
  return (
    <div className="projectGroup">
      <div className={active && (!current || !expanded) ? 'project selected' : 'project'}>
        <button className="projectToggle"
          aria-expanded={expanded}
          aria-label={(expanded ? '收起' : '展开') + project.name + '的会话'}
          onClick={() => expand(!expanded)}>
          {expanded ? <FolderOpen /> : <Folder />}
          {expanded ? <ChevronDown /> : <ChevronRight />}
        </button>
        {editing ? (
          <form className="renameProject" onSubmit={e => {
            e.preventDefault()
            void manage('rename', e.currentTarget.projectName.value)
          }} onKeyDown={e => {
            if (e.key === 'Escape' && !(isWindows && composing(e.nativeEvent))) { e.stopPropagation(); edit(false) }
          }}>
            <input name="projectName" aria-label="项目名称" autoFocus required maxLength={80}
              defaultValue={project.name} onFocus={e => e.target.select()} />
            <button title="保存名称"><Check /></button>
            <button type="button" title="取消重命名" onClick={() => edit(false)}><X /></button>
          </form>
        ) : <>
          <button className="projectName" onClick={() => choose(project.id)}
            title={project.name + '\n' + project.path}>
            <span>{project.name}</span>
            {project.pinned && <SessionPin size={12} />}
          </button>
          {!expanded && tasks.some(t => t.phase === 'waiting')
            ? <em title="等待回答">{tasks.filter(t => t.phase === 'waiting').length}</em>
            : !expanded && tasks.some(t => t.phase === 'running') && <i className="runningDot" title="执行中" />}
          {isWindows && <button className="projectCreate" title={'新建任务 ' + project.name}
            aria-label={'新建任务 ' + project.name} onClick={create}><Plus size={15}/></button>}
          <button className="projectMore" aria-label={'管理项目 ' + project.name}
            title="管理项目" popoverTarget={'project-' + project.id}
            onClick={e => { e.preventDefault(); toggleMenu(e.currentTarget, menu.current!) }}>
            <Ellipsis />
          </button>
          <div className="projectMenu" id={'project-' + project.id} popover="auto" ref={menu}>
            <button onClick={() => { menu.current?.hidePopover(); create() }}>
              <Plus />新建任务
            </button>
            <button onClick={() => manage('pin')}>
              <SessionPin />{project.pinned ? '取消置顶' : '置顶项目'}
            </button>
            <button onClick={() => { menu.current?.hidePopover(); edit(true) }}>
              <Pencil />重命名
            </button>
            {archiveCount > 0 && <button onClick={() => { menu.current?.hidePopover(); showArchive() }}>
              <Archive />已归档会话<em>{archiveCount}</em>
            </button>}
            <button onClick={() => manage('hide')}><EyeOff />从侧栏隐藏</button>
            <button title="停止任务并归档所有会话，保留本地文件" onClick={() => manage('remove')}>
              <FolderMinus />移除项目
            </button>
          </div>
        </>}
      </div>
      {expanded && (
        <SidebarSessions tasks={tasks} current={current} open={open} />
      )}
    </div>
  )
}

function App() {
  const [collapsed, collapse] = useState(() => isWindows && localStorage.sidebarCollapsed === 'true')
  function toggleSidebar() {
    localStorage.sidebarCollapsed = String(!collapsed)
    collapse(!collapsed)
  }
  const [page, setPage] = useState('chat')
  const [selected, select] = useState(localStorage.project || '')
  const [task, setTask] = useState('')
  const [groupId, selectGroup] = useState('')
  const [groupDialog, editGroup] = useState<'new' | 'edit'>()
  useEffect(() => { localStorage.project = selected }, [selected])
  const [settings, showSettings] = useState(false)
  const { state, toast: notice } = store()
  const [modal, setModal] = useState<{ project: string; draft?: GitHubDraft; initial?: string }>()
  const taskOpener = useRef<HTMLElement | null>(null)
  function show(next: NonNullable<typeof modal>) {
    if (isWindows && document.activeElement instanceof HTMLElement) taskOpener.current = document.activeElement
    setModal(next)
  }
  React.useLayoutEffect(() => {
    if (!modal && taskOpener.current) {
      taskOpener.current.focus({ preventScroll: true })
      taskOpener.current = null
    }
  }, [modal])
  const [theme, mode] = useState(localStorage.theme || 'light')
  const [archiveProject, setArchiveProject] = useState('')
  const archiveDialog = useRef<HTMLDialogElement>(null)
  function showArchive(id: string) {
    setArchiveProject(id)
    if (!isWindows) archiveDialog.current?.showModal()
  }
  React.useLayoutEffect(() => {
    if (isWindows && archiveProject) archiveDialog.current?.showModal()
  }, [archiveProject])
  const [ready, init] = useState(false)
  useEffect(() => {
    const unsubscribe = bridge.on((state) => store.setState({ state }))
    void call('state').then((state) => {
      if (state) {
        store.setState({ state })
        init(true)
        void scan()
      }
    })
    return unsubscribe
  }, [])
  useEffect(() => {
    if (!modal) return
    stopSpeech()
    function close(e: KeyboardEvent) {
      if (e.key === 'Escape' && !composing(e) && !e.defaultPrevented &&
          !document.querySelector('dialog[open], :popover-open')) setModal(undefined)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [modal])
  useEffect(() => {
    if (isWindows) void call('windowTheme', { theme })
    localStorage.theme = theme
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])
  const projects = state.projects.filter(p => !p.removed)
  const group = state.projectGroups?.find(g => g.id === groupId)
  const project = projects.find(p => p.id === selected) || projects.find(p => !p.hidden) || projects[0]
  const counts = new Map<string, number>()
  const byProject = new Map<string, Task[]>()
  for (const t of state.tasks) {
    if (t.archived || t.folded) counts.set(t.project, (counts.get(t.project) ?? 0) + 1)
    if (t.archived) continue
    const group = byProject.get(t.project)
    if (group) group.push(t)
    else byProject.set(t.project, [t])
  }
  const tasks = project ? (byProject.get(project.id) ?? []) : []
  const chats = byProject.get('chat') ?? []
  const projectTasks = projects.flatMap(p => byProject.get(p.id) ?? []).filter(t => !t.folded)
  const current = state.tasks.find(t => t.id === task)
  const closed = current?.archived || current?.folded
  const selectedTask = closed ? undefined : current
  // A plain restore should leave the user where they are. Only restore-and-open reselects the task.
  useEffect(() => { if (closed) setTask('') }, [closed])
  function filterProjects(id: string) {
    selectGroup(id)
    const ids = store.getState().state.projectGroups?.find(g => g.id === id)?.projects
    if (ids && !ids.includes(selected)) select(ids.find(key => projects.some(p => p.id === key)) ?? '')
  }
  function nav(page: string) {
    setPage(page)
    setTask('')
  }
  function choose(id: string, session?: string) {
    select(id)
    if (group && !group.projects.includes(id)) selectGroup('')
    const next = session || sessionGroups(store.getState().state.tasks.filter(t => t.project === id))[0]?.task.id
    if (id && !next) {
      show({ project: id })
      return
    }
    setPage('chat')
    setTask(next ?? '')
  }
  async function add() {
    const id = await call('add')
    if (id && !modal) choose(id)
    return id
  }
  const side = [
    ['chat', '新聊天', SquarePen],
    ['github', 'GitHub', Github],
    ['schedules', '自动化', Clock3],
  ] as const
  function open(t: Task) {
    if (t.archived || t.folded) {
      showArchive(t.project)
      return
    }
    if (t.project === 'chat') {
      setPage('chat')
      setTask(t.id)
    } else choose(t.project, t.id)
  }
  const notification = notice && <button className="toast" onClick={() => store.setState({ toast: '' })}>
    {notice}<X size={16} />
  </button>
  if (settings) return <DesktopFrame>
    <Settings state={state} project={project} theme={theme} setTheme={mode} agents={<Agents />} call={call}
      onTask={(project, initial) => { showSettings(false); show({ project, initial }) }}
      close={() => showSettings(false)} open={t => { showSettings(false); open(t) }} />
    {notification}
  </DesktopFrame>
  const visibleProjects: State['projects'] = projects
    .filter(p => !p.hidden).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
  const hiddenProjects = projects.filter(p => p.hidden)
  return (
    <DesktopFrame modal={!!modal || !!groupDialog} collapsed={collapsed} toggle={toggleSidebar}><div className="shell">
      <div className="sidebar" hidden={collapsed} inert={!!modal || collapsed}>
        <div className="traffic drag" />
        {!isWindows && <div className="brand">
          <img src="./abf.png" alt="" width="35" height="35" draggable={false} />
          abf
        </div>}
        <nav aria-label="主导航">
          {side.map(([id, label, I]) => (
            <button
              key={id}
              aria-current={page === id && !selectedTask ? 'page' : undefined}
              onClick={() => nav(id)}
            >
              <I />
              {label}
            </button>
          ))}
        </nav>
        <div className="sidetitle">
          {state.projectGroups?.length ? <select aria-label="项目组" value={group?.id || ''} onChange={e => filterProjects(e.target.value)}>
            <option value="">全部项目</option>
            {state.projectGroups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select> : '项目'}
          <span className="spacer" />
          {group && <button title="编辑项目组" onClick={() => editGroup('edit')}><Pencil size={14} /></button>}
          {projects.filter(p => p.base).length >= 2 &&
            <button title="新建项目组" onClick={() => editGroup('new')}><Boxes size={15} /></button>}
          <button title="打开项目" aria-label="打开项目" onClick={add}>
            {isWindows || projects.length ? <Plus size={16} /> : <><FolderPlus size={15} />打开项目</>}
          </button>
        </div>
        <nav className="projects">
          {visibleProjects.filter(p => !group || group.projects.includes(p.id)).map((p) => (
            <SidebarProject
              key={p.id}
              project={p}
              active={selectedTask ? selectedTask.project === p.id : page === 'github' && p === project}
              tasks={byProject.get(p.id) ?? []}
              archiveCount={counts.get(p.id) ?? 0}
              showArchive={() => showArchive(p.id)}
              selectedTask={selectedTask}
              create={() => show({ project: p.id })}
              choose={choose}
              open={open}
            />
          ))}
          {hiddenProjects.length > 0 && (
            <details className="hiddenProjects">
              <summary>已隐藏的项目{metaGap}{hiddenProjects.length}</summary>
              {hiddenProjects.map(p => (
                <button key={p.id} title={'恢复显示 ' + p.name}
                  onClick={() => call('manageProject', { id: p.id, action: 'restore' })}>
                  <Folder /><span>{p.name}</span><Plus />
                </button>
              ))}
            </details>
          )}
          {chats.some(t => !t.folded) && (
            <div>
              <div className="row chatLabel"><span className="spacer">独立聊天</span>
                {counts.has('chat') && <button title="独立聊天的已归档会话" aria-label={`独立聊天的已归档会话，共 ${counts.get('chat')} 条`}
                  onClick={() => showArchive('chat')}><Archive />{counts.get('chat')}</button>}
              </div>
              <SidebarSessions tasks={chats} current={selectedTask?.id} open={open} chat />
            </div>
          )}
        </nav>
        <div className="spacer" />
        <dialog className="sessionArchive" ref={archiveDialog} aria-label="已归档会话" onClose={() => setArchiveProject('')}>
          {archiveProject && <Sessions state={state} open={open} call={call} scope={archiveProject}
            close={() => archiveDialog.current?.close()} />}
        </dialog>
        <nav className="foot">
          <button onClick={() => showSettings(true)}>
            <Settings2 />
            设置
          </button>
        </nav>
      </div>
      <main inert={!!modal}>
        {!ready ? (
          <div className="empty">正在加载…</div>
        ) : selectedTask ? (
          <DraftGate key={selectedTask.id} id={selectedTask.id}>
            {initial => <Detail t={selectedTask} initial={initial} open={open} />}
          </DraftGate>
        ) : page === 'chat' ? (
          <DraftGate key="new-chat" id="new-chat">
            {initial => <NewChat initial={initial} open={setTask} />}
          </DraftGate>
        ) : page === 'github' ? (
          <React.Suspense><GitHub key={project?.id} project={project} projects={projects} tasks={tasks} allTasks={projectTasks} open={open}
            onOpen={select} onDraft={draft => project && show({ project: project.id, draft })} /></React.Suspense>
        ) : (
          <Schedules state={state} call={call} open={open} />
        )}
      </main>
      {groupDialog && <GroupDialog projects={projects} group={groupDialog === 'edit' ? group : undefined}
        scope={project?.id} select={filterProjects} close={() => editGroup(undefined)} />}
      {modal && (
        <NewTask
          current={modal.project}
          initial={modal.initial}
          draft={modal.draft}
          close={() => setModal(undefined)}
          add={add}
          open={(id, p) => {
            taskOpener.current = null
            setModal(undefined)
            choose(p, id)
          }}
        />
      )}
      {notification}
    </div></DesktopFrame>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
