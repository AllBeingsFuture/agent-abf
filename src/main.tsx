import { drafts } from './prompts'
import { TeamTemplates } from './TeamTemplates'
import { GroupDialog } from './ProjectGroups'
import { SideChat } from './SideChat'
import { AutomationSettings, AutomationStatus } from './Automation'
import { BranchPicker, RoleDefaults, SetupStatus } from './Workflow'
import { ModelPicker } from './ModelPicker'
import { Team } from './Team'
import { codexModes, defaultTaskMode, type CodexMode } from '../desktop/permissions'
import type { Workflow as WorkflowOptions } from '../desktop/shared'
import { Archive, FolderMinus, PanelRight } from 'lucide-react'
import { useImages } from './images'
import { DraftGate, useDraft, type LocalDraft } from './Drafts'
import { Schedules } from './Schedules'
import { Extensions } from './Extensions'
import { Issues } from './Issues'
import type { GitHubDraft } from '../desktop/githubTypes'
import { Files } from './Files'
import { Preview } from './Preview'
import { AgentControls } from './AgentControls'
import { AgentHints, AgentProgress, useCommandMenu } from './AgentUpdates'
import { useReferenceMenu } from './References'
import { Sessions, recentFirst } from './Sessions'
import { Fork } from './Fork'
import { Usage } from './Usage'
import { FindInChat } from './Navigate'
import { CompletionTime, conversationTurns, TurnWork } from './TurnWork'
import { Pin as SessionPin } from 'lucide-react'
import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { create } from 'zustand'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ChartColumn,
  Bot,
  Boxes,
  Check,
  Copy,
  Quote,
  GitFork,
  ChevronDown,
  ChevronRight,
  Clock3,
  Code2,
  Database,
  Folder,
  Ellipsis,
  EyeOff,
  Pencil,
  FolderOpen,
  FolderPlus,
  Github,
  LoaderCircle,
  MessageSquare,
  Moon,
  Plus,
  ImagePlus,
  Paperclip,
  Lightbulb,
  FileText,
  Search,
  Settings2,
  SquarePen,
  Monitor,
  Package,
  SquareTerminal,
  Sun,
  Users,
  X,
  RefreshCw,
} from 'lucide-react'
import {
  phases,
  type Agent,
  type State,
  type Task,
  type Bridge,
  type Probe,
  type LocalCli,
  type PlanStep,
} from '../desktop/shared'
import './style.css'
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
function Brand() {
  return (
    <svg width="29" height="29" viewBox="0 0 32 32" fill="none">
      <rect width="32" height="32" rx="9" fill="#5159ed" />
      <path d="M6 20 14 7h6l-8 13zM13 25l8-13h6l-8 13z" fill="white" />
    </svg>
  )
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
function Tag({ t }: { t: Task }) {
  return <span className="tag">{phases[t.phase]}</span>
}
function AgentSelect({ value, set }: { value: string; set: (id: string) => void }) {
  const agents = store((s) => s.state.agents)
  return (
    <div className="aselect">
      <Mark id={value} />
      <select value={value} onChange={(e) => set(e.target.value)}>
        {!agents.some(a => a.id === value) && <option value={value} disabled>请重新选择 Agent</option>}
        {agents.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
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
      <span>本机 CLI · {cli.version ? 'v' + cli.version : '版本未知'}</span>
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
  async function run(action: 'login' | 'probe', method = 'chat-gpt') {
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
        setInfo(await bridge.call('auth', { id: a.id, method }))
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
            (a.id === 'claude' ? 'claude-agent-acp' : 'codex-acp')}{info?.version && ' · ' + info.version}</p>
          <div className="row">
            <button className="secondary" disabled={!!busy} onClick={() => run('probe')}>
              {busy === 'probe' ? <LoaderCircle className="spin" /> : <Activity />}
              {busy === 'probe' ? '检测中…' : '检测连接'}
            </button>
            {info && <span className="ok"><Check size={14} />连接正常{info.load && ' · 支持恢复会话'}</span>}
          </div>
          {info && <div className="agentCapabilities" aria-label="ACP 能力">
            {Object.entries({ 图片输入: info.images,
              系统提示: info.systemPrompt }).map(([name, supported]) =>
              <span key={name} className={supported ? 'ok' : 'muted'}>{name} · {supported ? '支持' : '未声明'}</span>)}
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
        <strong>内置 Agent · {agents.length}</strong>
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

function NewTask({
  current,
  draft,
  close,
  open,
  add,
}: {
  current: string
  draft?: GitHubDraft
  close: () => void
  open: (id: string, p: string) => void
  add: () => Promise<string | null>
}) {
  const projects = store((s) => s.state.projects).filter(p => !p.removed)
  const [id, p] = useState(current || projects[0]?.id || ''),
    [options, configure] = useState<Record<string, WorkflowOptions>>({}),
    [text, x] = useState(draft?.text ?? ''),
    [mode, setMode] = useState<'auto' | 'single' | 'custom'>('auto'),
    [steps, setSteps] = useState<PlanStep[]>(),
    [manual, m] = useState(false),
    [busy, s] = useState(false)
  const repo = projects.find((v) => v.id === id)
  const auto = !draft && mode === 'auto'
  const multi = !draft && !!repo && mode !== 'single'
  const template = multi && mode === 'custom' ? steps : undefined
  function selectProject(value: string) {
    setSteps(undefined)
    p(value)
  }
  const media = useImages(toast)
  const workflow = options[id] ?? (draft ? {
    rules: repo?.workflow?.rules, codexMode: draft.review ? 'read-only' : 'workspace-write',
  } as WorkflowOptions : repo?.workflow) ?? {}
  function update(values: WorkflowOptions) {
    configure({ ...options, [id]: { ...workflow, ...values } })
  }
  const codexMode = workflow.codexMode ?? defaultTaskMode
  const agent = (multi ? workflow.planner : workflow.executor) || 'codex'
  const usesCodex = template ? template.some(item => item.agent === 'codex') || (!!template && manual)
    : (auto && agent === 'codex') || !workflow.executor || workflow.executor === 'codex'
  const agents = store((s) => s.state.agents)
  async function submit() {
    if (busy || media.loading || !repo || !text.trim()) return
    s(true)
    const task = await call('create', { project: id, agent, text, auto, team: multi && !auto, manual: multi && manual,
      workflow, images: media.images, template, github: draft?.source, title: draft?.title })
    if (task) open(task, id)
    s(false)
  }
  return (
    <div className="veil">
      <div className="modal form taskForm" {...media.props}>
        <div className="row">
          <h2>{draft ? '新建任务 · ' + draft.title : '新建任务'}</h2>
          <span className="spacer" />
          <button onClick={close} title="关闭">
            <X size={18} />
          </button>
        </div>
        {draft ? <div className="ghImport">
          {draft.source.repo} · {draft.source.sha ? '检出提交 ' + draft.source.sha.slice(0, 10) + ' 的独立快照，仅供本地处理' : '从项目本地分支创建工作区'}。
          请先核对外部代码、描述及日志，确认可信后再启动 Agent。
        </div> : <><label>
          本地项目
          <div className="row">
            {!!projects.length && (
              <select value={id} onChange={(e) => selectProject(e.target.value)}>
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
            普通文件夹 · 并行任务共用同一目录，请避免同时修改同一文件。
          </div>
        ) : (
          <div className="hint">请选择可信的本地项目。普通文件夹也支持多 Agent 协作。</div>
        )}
        <div className="modes">
          {([
            ['auto', Bot, '自动编排'], ['single', SquareTerminal, '单 Agent 执行'],
            ['custom', Users, '自定义团队'],
          ] as const).map(([key, Icon, label]) => (
            <button key={key} disabled={key === 'custom' && !repo} aria-pressed={mode === key}
              className={mode === key ? 'sel' : ''} onClick={() => { setMode(key); setSteps(undefined) }}>
              <Icon/>{label}
            </button>
          ))}
        </div>
        {auto && <div className="hint">主助手先检查需求，简单任务直接完成，需要协作时再分派并验收。</div>}</>}
        <textarea
          autoFocus
          className="prompt"
          value={text}
          onChange={(e) => x(e.target.value)}
          placeholder="描述你希望完成的工作…"
          onKeyDown={(e) => {
            if (e.metaKey && e.key === 'Enter') void submit()
          }}
        />
        {media.thumbnails}
        <div className="row taskTools">
          <button onClick={media.pick}><ImagePlus size={15}/>添加图片</button>
          {!draft && repo?.base && <Issues key={repo.id} project={repo} call={call}
            onImport={value => x(draft => draft ? draft + '\n\n' + value : value)} />}
        </div>
        {multi && mode === 'custom' && <TeamTemplates key={id} project={id} agents={agents}
          executor={workflow.executor || agent} steps={steps} update={setSteps}/>}
        {repo && <div className="roleGrid">
          {multi && <label>{auto ? '主助手' : template ? '协调与汇总' : '制定计划'}
            <AgentSelect value={agent} set={planner => update({ planner, plannerModel: '' })} />
          </label>}
          {!template && <label>{auto ? '子任务执行者' : '执行任务'}
            {multi ? <select value={workflow.executor || ''} onChange={e => update({ executor: e.target.value, model: '' })}>
              <option value="">由主助手分配</option>
              {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select> : <AgentSelect value={agent} set={executor => update({executor, model: ''})} />}
          </label>}
        </div>}
        {repo && usesCodex && <label>Codex 执行权限
          <select value={codexMode} onChange={e => update({ codexMode: e.target.value as CodexMode })}>
            {Object.entries(codexModes).map(([id, mode]) => <option key={id} value={id}>{mode.name}</option>)}
          </select>
          <span className="hint">{codexModes[codexMode].detail}</span>
        </label>}
        {multi && <label className="inline">
          <input type="checkbox" checked={manual} onChange={e => m(e.target.checked)} />分派前确认计划
        </label>}
        {auto && manual && <div className="hint">只在启动子任务前确认。主助手可按所选权限直接操作项目。</div>}
        {repo && <AutomationSettings workflow={workflow} update={update} git={!!repo.base} />}
        {repo && !draft && <details className="taskDefaults">
          <summary>项目规则与默认配置{workflow.setupCommand?.trim() && ' · 将运行初始化命令'}</summary>
          <RoleDefaults workflow={workflow} update={update} git={!!repo.base} />
          <button className="secondary" onClick={async () => {
            if (await call('workflow', { project: id, workflow }) !== null) toast('已保存当前项目的默认配置')
          }}>保存为项目默认配置</button>
        </details>}
        <div className="row taskFooter">
          <div className="hint">{multi ? '任务和上下文可能发给多家模型服务。' : '仅在点击开始后发送。'}</div>
          <span className="spacer" />
          <button className="primary" disabled={!repo || !text.trim() || busy || media.loading} onClick={submit}>
            开始任务 <span>⌘ ↵</span>
          </button>
        </div>
      </div>
    </div>
  )
}
function Plan({ t }: { t: Task }) {
  const [steps, set] = useState<PlanStep[]>(t.steps || [])
  function edit(i: number, v: Partial<PlanStep>) {
    set(steps.map((s, k) => (k === i ? { ...s, ...v } : s)))
  }
  return (
    <div className="setup form">
      <h3>确认分工</h3>
      {t.auto?.work && <p>主助手并行处理 · {t.auto.work}</p>}
      {steps.map((s, i) => (
        <div key={i}>
          <div className="row">
            <strong>
              {i + 1}. {s.title}
            </strong>
            <span className="spacer" />
            <AgentSelect value={s.agent} set={(agent) => edit(i, { agent })} />
          </div>
          {s.after && <p>依赖任务 {s.after}</p>}
          <textarea value={s.brief} onChange={(e) => edit(i, { brief: e.target.value })} />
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
  text, live,
}: { text: string; live: boolean }) {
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
        <ReplyContent text={live ? shown : text} />
      </React.Suspense>
    </article>
  )
})

const tokenCount = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

function UsageBar({ t, pending }: { t: Task; pending: boolean }) {
  const ctx = t.contextUsage
  const { cacheHit, tokensPerSecond } = t.turnUsage ?? {}
  const fraction = ctx && ctx.size > 0 ? ctx.used / ctx.size : undefined
  const percent = (value?: number) => value == null ? '—' : Math.round(value * 100) + '%'
  const usage = fraction == null ? 0 : Math.min(1, fraction)
  return <>
    <button className="modelUsage" popoverTarget="usageDetails" aria-label="会话用量"
      title={fraction == null ? '会话用量' : '上下文已用 ' + percent(fraction)}>
      {pending ? <LoaderCircle size={14} className="modelSpinner" /> :
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" strokeWidth="2.5" aria-hidden="true">
          <circle cx="8" cy="8" r="6" stroke="currentColor" opacity=".3" />
          <circle cx="8" cy="8" r="6" stroke="currentColor" pathLength="1"
            strokeDasharray={`${usage} 1`} transform="rotate(-90 8 8)" />
        </svg>}
    </button>
    <div id="usageDetails" popover="auto" className="usageBar" role="group" aria-label="会话用量">
      <span title="本轮平均输出速度，含工具执行和等待时间">
        <Activity size={13} /> {tokensPerSecond?.toFixed(1) ?? '—'} tok/s
      </span>
      <span title={ctx ? `上下文已用 ${ctx.used} / ${ctx.size || '—'} tokens` : '等待 Agent 上报上下文用量'}>
        <Database size={13} />
        {ctx ? tokenCount.format(ctx.used) : '—'} / {ctx?.size ? tokenCount.format(ctx.size) : '—'} tok
      </span>
      <span title="本轮从缓存读取的输入 token 占全部输入的比例">缓存命中 {percent(cacheHit)}</span>
      <span title="上下文窗口使用率">
        上下文 {percent(fraction)}
      </span>
    </div>
  </>
}

function ToolGroup({ tools }: { tools: Task['messages'] }) {
  const items = tools.map(tool => {
    const match = tool.text.match(/ · (完成|失败|准备中|执行中)$/)
    const title = match ? tool.text.slice(0, match.index) : tool.text
    const shell = tool.toolKind ? tool.toolKind === 'execute'
      : /^(rg|git|ls|sed|cat|curl|npm|node|python3?|find|head|tail|pwd|cd|echo|printf|bash|zsh|sh|grep|mkdir|diff)\b/.test(title)
    return { title, shell, status: match?.[1], output: tool.output }
  })
  const failed = items.filter(item => item.status === '失败').length
  const running = items.some(item => item.status === '执行中' || item.status === '准备中')
  const commands = items.every(item => item.shell)
  return (
    <details className="toolGroup">
      <summary>
        <SquareTerminal size={14} />
        {commands ? (running ? '正在执行 ' : '执行了 ') + tools.length + ' 条命令' : tools.length + ' 次工具调用'}
        {failed > 0 && <span className="toolError">{failed} 次失败</span>}
        <ChevronRight size={14} />
      </summary>
      <div className="toolList">
        {items.map(({ title, shell, status, output }, index) => (
          <details className="tool" key={index}>
            <summary>
              <SquareTerminal size={14} />
              <span className={status === '失败' ? 'toolError' : ''}>
                {status === '完成' ? (shell ? '已运行' : '已完成') : status}
              </span>
              <span className="toolTitle">{title}</span>
              <ChevronRight size={14} />
            </summary>
            <div className="toolPanel">
              <div>{shell ? 'Shell' : '工具详情'}</div>
              <pre>{shell && '$ '}{title}{output && <span>{'\n'}{output}</span>}</pre>
              {status && <div className={status === '失败' ? 'toolError' : ''}>
                {status === '完成' ? <><Check size={14} />成功</> : status}
              </div>}
            </div>
          </details>
        ))}
      </div>
    </details>
  )
}

const historyPageSize = 80

function Conversation({ t, children, append, fork, finding, closeFind, rewind }: {
  finding: boolean
  closeFind: () => void
  t: Task
  children: React.ReactNode
  append: (value: string) => void
  fork?: (index: number) => void
  rewind?: (point: { index: number; token: string }) => void
}) {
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
  function earlier(count: number) {
    const firstRow = content.current?.querySelector(':scope > :not(.loadHistory)')
    const node = firstRow?.matches('.turnWork[open]') ? firstRow.children[1] : firstRow
    if (node && !follow.current) anchor.current = { node, top: node.getBoundingClientRect().top }
    setFirst(Math.max(0, start - count))
  }
  React.useLayoutEffect(() => {
    const before = anchor.current
    if (before && before.node.isConnected) {
      const el = viewport.current!
      el.scrollTop += before.node.getBoundingClientRect().top - before.top
      lastTop.current = el.scrollTop
    }
    anchor.current = null
    // The text finder searches rendered text including Markdown and tool details.
    if (finding && start) earlier(start)
    else if (!finding && follow.current && t.messages.length - first >= historyPageSize * 2)
      setFirst(t.messages.length - historyPageSize)
  }, [finding, first, t.messages.length, paused])
  const live = t.phase === 'running' && !t.questions.length
  const last = t.messages.at(-1)
  function jump() {
    follow.current = true
    pause(false)
    const el = viewport.current!
    el.scrollTop = el.scrollHeight
    lastTop.current = el.scrollTop
  }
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

  function renderMessages(from: number, end: number, final = -1, finished?: number) {
    const rows: React.ReactNode[] = []
    for (let i = from; i < end; i++) {
      const m = t.messages[i]
      if (m.rewound) {
        rows.push(<React.Suspense key={m.rewound.key} fallback={<p>{m.text}</p>}>
          <RewindHistory id={t.id} record={m.rewound} append={append}/>
        </React.Suspense>)
      } else if (m.compact) {
        rows.push(<details key={i} className="agentPlan">
          <summary>{m.text}</summary><div className="planText">{m.compact.error || m.compact.summary || 'Agent 未提供摘要。'}</div>
        </details>)
      } else if (m.role === 'tool') {
        const start = i
        while (i + 1 < end && (i + 1) % historyPageSize && t.messages[i + 1]?.role === 'tool') i++
        const tools = t.messages.slice(start, i + 1)
        rows.push(<ToolGroup key={start} tools={tools} />)
      } else if (m.role === 'agent') {
        const index = i
        const streaming = live && m === last
        const reply = streaming && t.auto ? m.text.replace(/^\s*ABF_AUTO_.*$/m, '').trimEnd() : m.text
        rows.push(<div key={i} className="replyTurn">
          <Reply text={reply} live={streaming} />
          {i === final && <div className="replyActions">
            <button title="复制回复" onClick={() => void navigator.clipboard.writeText(m.text)
              .then(() => toast('已复制回复'), () => toast('无法复制，请手动选择文本。'))}><Copy size={13} /></button>
            <ActionMenu label="更多回复操作" trigger={<Ellipsis size={16} />}>
              <button onClick={() => append(m.text.split('\n').map(s => '> ' + s).join('\n'))}>
                <Quote />引用回复
              </button>
              {fork && <button onClick={() => fork(index)}><GitFork />从这条回复分支</button>}
            </ActionMenu>
            {finished != null && <CompletionTime at={finished} />}
          </div>}
        </div>)
      } else {
        const point = rewind && m.role === 'user' && t.rewindPoints?.find(p => p.index === i)
        rows.push(
          <div key={i} className={m.role}>
            {!!m.images?.length && (
              <div className="sentImages">
                {m.images.map((image) => <img key={image.id} src={image.preview} alt="附图" />)}
              </div>
            )}
            {m.text}
            {rewind && point && <button className="rewindButton" title="回到此轮之前，工作区文件保持原样"
              onClick={() => rewind(point)}>回退到此轮之前</button>}
          </div>,
        )
      }
    }
    return rows
  }

  const rows: React.ReactNode[] = []
  for (const { origin, from, workEnd, end, timing, final, latest, expanded } of conversationTurns(t, start)) {
    rows.push(...renderMessages(Math.max(origin, start), from))
    const work = renderMessages(from, workEnd)
    if (latest && (t.progress?.length || t.plans?.length))
      work.push(<AgentProgress key="progress" task={t} />)
    rows.push(<TurnWork key={'work-' + origin} timing={timing} expanded={expanded}>{work}</TurnWork>)
    rows.push(...renderMessages(workEnd, end, final, timing?.finished))
  }
  return (
    <>
    {finding && <FindInChat content={content} pause={() => { follow.current = false; pause(true) }} close={closeFind} />}
    <div className="conversation">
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
            earlier(historyPageSize)
          }}>显示更早的消息 · 还有 {start} 条</button>}
          {rows}
          {live && last?.role !== 'agent' && (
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
    </>
  )
}

const quickPrompts = [
  { icon: Lightbulb, label: '制定计划', prompt: drafts.plan },
  { icon: FileText, label: '总结会话', prompt: drafts.summarize },
]

function ComposerTools({ append, pick }: { append: (value: string) => void; pick: () => void }) {
  const menu = useRef<HTMLDivElement>(null)
  async function pickReferences() {
    menu.current?.hidePopover()
    const paths: string[] | null = await call('pickReferences')
    if (paths?.length) append(drafts.paths + paths.map((path) => JSON.stringify(path)).join('\n'))
  }
  return (
    <>
      <button className="addTool" popoverTarget="composerTools" aria-label="添加" title="添加">
        <Plus size={19} />
      </button>
      <div id="composerTools" ref={menu} popover="auto" aria-label="添加">
        <strong>添加</strong>
        <button onClick={() => { menu.current?.hidePopover(); pick() }}>
          <ImagePlus size={17} />添加图片<span>也可粘贴或拖入</span>
        </button>
        <button onClick={pickReferences}>
          <Paperclip size={17} />文件和文件夹<span>插入本地路径</span>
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

function ActionMenu({ label, name, trigger, children }: {
  label: string
  name?: string
  trigger: React.ReactNode
  children: React.ReactNode
}) {
  const id = React.useId()
  return <>
    <button className="menuTrigger" title={label} aria-label={name || label} popoverTarget={id}>{trigger}</button>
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
  renderHeader,
}: {
  renderHeader: (controls: React.ReactNode, actions: React.ReactNode) => React.ReactNode
  t: Task
  open: (t: Task) => void
  initial: LocalDraft
}) {
  const { text, set, attachments, saved } = useDraft(t.id, initial, toast)
  const commands = useCommandMenu(t, text, set)
  const [forkIndex, setForkIndex] = useState<number>()
  const [finding, find] = useState(false)
  const [tab, change] = useState('chat')
  const [sideChat, showSideChat] = useState<boolean>()
  const settings = useRef<HTMLDialogElement>(null)
  const state = store((s) => s.state),
    busy = ['waiting', 'queued', 'running', 'team'].includes(t.phase)
  const action = (op: string, extra: any = {}) => call(op, { id: t.id, ...extra })
  const input = useRef<HTMLTextAreaElement>(null)
  const references = useReferenceMenu(t, text, set, input)
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (tab !== 'chat' || document.querySelector('dialog[open], .veil, :popover-open')) return
      if (e.metaKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        find(true)
        document.querySelector<HTMLInputElement>('.chatFind input')?.select()
      } else if (e.key === 'Escape' && finding) {
        e.stopPropagation()
        find(false)
      }
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  }, [tab, finding])
  function append(value: string) {
    set((draft) => (draft ? draft + '\n' : '') + value + '\n')
    input.current?.focus()
  }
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
  const sendLocked = unavailable || t.phase === 'plan' || (busy && t.phase !== 'running')
  const controlsLocked = busy || sendLocked || submitting
  const githubProject = (t.github || t.pr) && state.projects.find(p => p.id === t.project && p.base)
  const hasDraft = !!text.trim() || !!attachments.images.length
  const canSend = !sendLocked && hasDraft && !attachments.loading && !submitting && !configuring
  async function send() {
    if (!canSend) return
    setSubmitting(true)
    const draftVersion = saved.current.version
    try {
      const result = await action('send', { text, images: attachments.images, draftVersion })
      if (result !== null && saved.current.version === draftVersion) {
        set((current) => current === text ? '' : current)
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
      {renderHeader(<>
        {tab !== 'chat' && <button onClick={() => change('chat')}><MessageSquare size={16} />对话</button>}
        {views.length > 0 && <ActionMenu label="切换工作区视图" trigger={<>
          {views.find(([key]) => key === tab)?.[1]}
          <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <circle cx="5" cy="5.5" r="2.4" /><circle cx="5" cy="14.5" r="2.4" />
            <path d="M11 5.5h6M11 14.5h6" />
          </svg>
        </>}>
          {views.map(([key, label, Icon]) =>
            <button key={key} aria-pressed={tab === key} onClick={() => change(key)}>
              <Icon />{label}{tab === key && <Check />}
            </button>)}
          {t.cwd && <><hr /><button onClick={() => action('reveal')}><FolderOpen />在访达中显示</button></>}
        </ActionMenu>}
        <button title={sideChat ? '收起侧聊' : '打开侧聊'} aria-expanded={!!sideChat}
          onClick={() => showSideChat(!sideChat)}><PanelRight size={16} /></button>
      </>, <>
        <div className="row sessionInfo">
          <span>{t.project === 'chat' ? '独立聊天' : state.projects.find(p => p.id === t.project)?.name}</span>
          <Tag t={t} />
        </div>
        <hr />
        <button title="查找对话 ⌘F" onClick={() => { change('chat'); find(true) }}>
          <Search />查找对话<kbd>⌘F</kbd>
        </button>
        <button onClick={() => settings.current?.showModal()}><Settings2 />Agent 设置</button>
        <hr />
      </>)}
      <dialog ref={settings} className="agentSettingsDialog" aria-label="Agent 设置">
        <div className="row">
          <AgentName id={t.agent} />
          <span className="spacer" />
          <button title="关闭设置" onClick={() => settings.current?.close()}><X size={16} /></button>
        </div>
        {t.setupRun?.status === 'passed' && <SetupStatus task={t} action={configure} />}
        <AutomationStatus t={t} />
        <AgentControls t={t} action={configure} busy={controlsLocked || configuring} />
      </dialog>
      <div className="detail">
        <div className="thread">
          {tab === 'github' && githubProject ? (
            <React.Suspense><TaskGitHub t={t} project={githubProject} append={value => { append(value); change('chat') }}/></React.Suspense>
          ) : tab === 'files' || tab === 'artifacts' ? (
            <Files key={tab} t={t} action={action} artifacts={tab === 'artifacts'}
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
              <Conversation t={t} append={append} finding={finding} closeFind={() => find(false)}
                rewind={t.phase !== 'review' || t.teamInbox?.length || t.folded || submitting || configuring || t.rewindPending ? undefined : async point => {
                  const version = saved.current.version
                  if (await configure('rewind', { ...point, updated: t.updated })) {
                    if (!hasDraft && version === saved.current.version) {
                      set(t.messages[point.index].text)
                      input.current?.focus()
                    }
                    toast('会话已回退，原消息保存在本地回退记录中。')
                  }
                }}
                fork={busy || t.phase === 'plan' || t.folded ? undefined : setForkIndex}>
                {unavailable && <p className="hint">原 Agent 已不可用，历史记录仍可查看。</p>}
                {t.phase === 'paused' && !t.cwd && t.github?.kind === 'issue' && t.agent === 'codex' &&
                  t.workflow?.codexMode === 'read-only' && t.pending &&
                  <button className="primary" onClick={() => action('analyzeIssue')}>只读分析</button>}
                {t.after && t.phase === 'queued' && <p className="hint">等待前置任务完成并提交改动。</p>}
                {t.setupRun && t.setupRun.status !== 'passed' && <SetupStatus key={t.workflow?.setupCommand} task={t} action={configure} />}
                <AgentHints task={t} insert={!busy && t.phase !== 'plan' && t.role !== 'reviewer' ? append : undefined}/>
                {t.phase === 'plan' && !unavailable && <Plan t={t} />}
                {t.questions.map((q) => (
                  <React.Suspense key={q.id} fallback={<p>正在载入问题…</p>}>
                    <Question request={q} submit={answer => action('answer', { key: q.id, ...answer })}/>
                  </React.Suspense>
                ))}
                {t.outbox?.map((item, index) => (
                  <div className="user" key={index}>
                    <div className="hint">待发送{item.images?.length ? ' · ' + item.images.length + ' 张图片' : ''}</div>
                    {item.text}
                  </div>
                ))}
              </Conversation>
              {forkIndex !== undefined && <Fork task={t} index={forkIndex} agents={state.agents}
                close={() => setForkIndex(undefined)} open={id => {
                  const task = store.getState().state.tasks.find(t => t.id === id)
                  setForkIndex(undefined)
                  if (task) open(task)
                }} />}
              <div className="composer" {...attachments.props}>
                {origin && <div className="row previewAccess">
                  <Bot size={15} /><span>AI 可操作 {origin}</span>
                  <button onClick={() => action('preview', { action: 'allow', enabled: false })}>关闭授权</button>
                </div>}
                {attachments.thumbnails}
                {commands.menu}
                {references.menu}
                <textarea
                  ref={input}
                  onFocus={e => { commands.focus(true); references.track(e.currentTarget) }}
                  onBlur={() => { commands.focus(false); references.blur() }}
                  onSelect={e => references.track(e.currentTarget)}
                  aria-activedescendant={references.index >= 0 ? 'reference-' + references.index :
                    commands.index < 0 ? undefined : 'agent-command-' + commands.index}
                  title={[t.cwd && '输入 @ 引用工作区文件和技能', t.commands?.length && '输入 / 查看可用的 Agent 指令'].filter(Boolean).join(' · ')}
                  value={text}
                  onChange={e => { set(e.target.value); references.track(e.currentTarget) }}
                  placeholder={sendLocked ? '当前会话暂时无法发送' : t.phase === 'running' ? '执行中，可发送补充消息…' : '输入消息…'}
                  onKeyDown={(e) => {
                    if (references.key(e) || commands.key(e)) return
                    if (!e.nativeEvent.isComposing && e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      void send()
                    }
                  }}
                />
                <div className="row">
                  <ComposerTools append={append} pick={attachments.pick} />
                  <div className="spacer" />
                  <UsageBar t={t} pending={configuring} />
                  <ModelPicker task={t} disabled={controlsLocked || !!t.archived}
                    pending={configuring} change={configure} focusComposer={() => input.current?.focus()} />
                  <button className="primary send" title="发送" disabled={!canSend}
                    onClick={() => void send()}>
                    <ArrowUp />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
        {sideChat !== undefined && <aside className="sidePane" hidden={!sideChat}>
          <SideChat t={t} state={state} onInsert={value => { append(value); change('chat') }} />
        </aside>}
      </div>
    </>
  )
}
function NewChat({ open, initial }: { open: (id: string) => void; initial: LocalDraft }) {
  const agents = store(s => s.state.agents)
  const [agent, setAgent] = useState(() => agents.find(a => a.id === localStorage.chatAgent)?.id || agents[0]?.id)
  const { text: draft, set: setDraft, attachments, saved } = useDraft('new-chat', initial, toast)
  const [team, setTeam] = useState(false)
  const ready = !attachments.loading && (!!draft.trim() || !!attachments.images.length)
  const [sending, setSending] = useState(false)
  async function send() {
    if (!ready || sending) return
    setSending(true)
    const id = await call('chat', { agent, auto: team, text: draft, images: attachments.images, draftVersion: saved.current.version })
    setSending(false)
    if (id) {
      localStorage.chatAgent = agent
      open(id)
    }
  }
  return (
    <div className="page newChat">
      <h1>新聊天</h1>
      <p>无需打开项目，每个会话使用独立的本地工作目录。</p>
      <div className="composer" {...attachments.props}>
        {attachments.thumbnails}
        <textarea autoFocus placeholder="输入消息…" value={draft} onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (!e.nativeEvent.isComposing && e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void send()
            }
          }} />
        <div className="row">
          <ComposerTools pick={attachments.pick} append={value => setDraft(text => (text ? text + '\n' : '') + value + '\n')} />
          <AgentSelect value={agent} set={setAgent} />
          <label className="inline" title="主助手按需分派，启动子任务前需要你确认"><input type="checkbox" checked={team} onChange={e => setTeam(e.target.checked)} />自动编排</label>
          <div className="spacer" />
          <button className="primary send" title="发送" onClick={send} disabled={!ready || sending}>
            <ArrowUp />
          </button>
        </div>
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
    popup.style.top = Math.max(8, top) + 'px'
    popup.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - popup.offsetWidth - 8)) + 'px'
  }
  place()
  const events = new AbortController()
  window.addEventListener('resize', place, { signal: events.signal })
  window.addEventListener('scroll', place, { capture: true, signal: events.signal })
  popup.addEventListener('beforetoggle', () => events.abort(), { once: true })
}

function SidebarSessions({ tasks, current, open, create, chat }: {
  tasks: Task[]
  current?: string
  open: (task: Task) => void
  create?: () => void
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
  const visible = tasks.filter(t => !t.folded).sort(recentFirst)
  function row(t: Task) {
    if (renaming === t.id) return <form key={t.id} className="renameProject" onSubmit={async e => {
      e.preventDefault()
      if (await call('session', { id: t.id, action: 'rename', title: e.currentTarget.sessionName.value })) rename('')
    }} onKeyDown={e => { if (e.key === 'Escape') rename('') }}>
      <input autoFocus name="sessionName" aria-label="会话名称" required maxLength={100}
        defaultValue={t.title} onFocus={e => e.target.select()} />
      <button title="保存名称"><Check /></button>
      <button type="button" title="取消重命名" onClick={() => rename('')}><X /></button>
    </form>
    return (
      <div className="sidebarSession" key={t.id}>
        <button ref={t.id === current ? selectedRow : undefined} className={t.id === current ? 'selected' : ''} title={t.title} onClick={() => open(t)}>
          {t.pinned ? <SessionPin className="sessionPin" /> : chat && <Mark id={t.agent} />}
          <span>{t.title}</span>
          {t.phase === 'running' && <i className="runningDot" title="执行中" />}
          {t.phase === 'waiting' && <em>待回答</em>}
          {t.phase === 'plan' && <em>待确认</em>}
        </button>
        <SessionMenu task={t} rename={() => rename(t.id)} />
      </div>
    )
  }
  return (
    <div className="recent">
      {!visible.length && create && <button className="startProject" onClick={create}><Plus />新建任务</button>}
      {visible.map(row)}
    </div>
  )
}

function SessionMenu({ task, rename }: { task: Task; rename: () => void }) {
  const menu = useRef<HTMLDivElement>(null)
  function change(action: 'pin' | 'fold') {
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
      <button onClick={() => change('fold')}>
        <Archive />归档会话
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
            if (e.key === 'Escape') { e.stopPropagation(); edit(false) }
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
            <button title="归档所有会话，保留本地文件" onClick={() => manage('remove')}>
              <FolderMinus />移除项目
            </button>
          </div>
        </>}
      </div>
      {expanded && (
        <SidebarSessions tasks={tasks} current={current} open={open} create={create} />
      )}
    </div>
  )
}

function App() {
  const [page, setPage] = useState('chat')
  const [selected, select] = useState(localStorage.project || '')
  const [task, setTask] = useState('')
  const [groupId, selectGroup] = useState('')
  const [groupDialog, editGroup] = useState<'new' | 'edit'>()
  useEffect(() => { localStorage.project = selected }, [selected])
  const [agentSettings, showAgents] = useState(false)
  const { state, toast: notice } = store()
  const [modal, show] = useState<boolean | GitHubDraft>(false),
    [theme, mode] = useState(localStorage.theme || 'light')
  const [archiveProject, setArchiveProject] = useState('')
  const archiveDialog = useRef<HTMLDialogElement>(null)
  function showArchive(id: string) {
    setArchiveProject(id)
    archiveDialog.current?.showModal()
  }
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
    function close(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('dialog[open], :popover-open')) show(false)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [modal])
  useEffect(() => {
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
  const selectedTask = state.tasks.find(t => t.id === task && !t.archived && !t.folded)
  const independent = selectedTask ? selectedTask.project === 'chat' : page === 'chat'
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
    nav('chat')
    const next = session || byProject.get(id)?.filter(t => !t.folded).sort(recentFirst)[0]?.id
    if (next) setTask(next)
    else if (id) show(true)
  }
  async function add() {
    const id = await call('add')
    if (id && !modal) {
      const exists = store.getState().state.tasks.some(t => t.project === id && !t.archived && !t.folded)
      if (exists) choose(id)
      else { select(id); selectGroup(''); show(true) }
    }
    return id
  }
  const side = [
    ['chat', '新聊天', MessageSquare],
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
  const visibleProjects: State['projects'] = projects
    .filter(p => !p.hidden).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
  const hiddenProjects = projects.filter(p => p.hidden)
  function renderHeader(controls?: React.ReactNode, taskActions?: React.ReactNode) {
    const actions = <>
      <button className="theme" title="用量统计" onClick={() => nav('usage')}><ChartColumn size={18} />{selectedTask && '用量统计'}</button>
      <button
        className="theme"
        title="切换外观"
        onClick={() => mode(theme === 'light' ? 'dark' : 'light')}
      >
        {theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}{selectedTask && '切换外观'}
      </button>
    </>
    return <header className={selectedTask ? 'drag detailhead' : 'drag'}>
      {selectedTask ? <>
        <div className="sessionTitle">
          <ActionMenu label="更多选项" name={selectedTask.title + '，更多选项'} trigger={<>
            <span title={'AG-' + selectedTask.seq + ' · ' + selectedTask.title}>{selectedTask.title}</span>
            <ChevronDown size={13} />
          </>}>
            {taskActions}
            <button onClick={() => show(true)}><SquarePen />新建任务</button>
            {actions}
          </ActionMenu>
        </div>
        <div className="spacer" />
        {controls}
      </> : <>
        {independent ? <MessageSquare size={15} /> : <Folder size={15} />}
        <strong>{independent ? '独立聊天' : page === 'usage' || !project ? 'abf' : project.name}</strong>
        <ChevronRight size={14} />
        <span>
          {page === 'settings'
              ? '设置'
              : page === 'usage' ? '用量统计' : side.find((x) => x[0] === page)?.[1]}
        </span>
        <div className="spacer" />
        {actions}
        <button className="primary" onClick={() => show(true)}>
          <Plus />
          新建任务
        </button>
      </>}
    </header>
  }
  return (
    <div className="shell">
      <div className="sidebar">
        <div className="traffic drag" />
        <div className="brand">
          <Brand />
          abf
        </div>
        <nav>
          {side.map(([id, label, I]) => (
            <button
              key={id}
              className={page === id && !selectedTask ? 'active' : ''}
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
          <button title="打开项目" onClick={add}>
            <Plus size={16} />
          </button>
        </div>
        <nav className="projects">
          {visibleProjects.filter(p => !group || group.projects.includes(p.id)).map((p) => (
            <SidebarProject
              key={p.id}
              project={p}
              active={!independent && p === project}
              tasks={byProject.get(p.id) ?? []}
              archiveCount={counts.get(p.id) ?? 0}
              showArchive={() => showArchive(p.id)}
              selectedTask={selectedTask}
              create={() => { select(p.id); show(true) }}
              choose={choose}
              open={open}
            />
          ))}
          {hiddenProjects.length > 0 && (
            <details className="hiddenProjects">
              <summary>已隐藏的项目 · {hiddenProjects.length}</summary>
              {hiddenProjects.map(p => (
                <button key={p.id} title={'恢复显示 ' + p.name}
                  onClick={() => call('manageProject', { id: p.id, action: 'restore' })}>
                  <Folder /><span>{p.name}</span><Plus />
                </button>
              ))}
            </details>
          )}
          {(chats.length > 0 || counts.has('chat')) && (
            <div>
              <div className="row"><span className="chatLabel spacer">独立聊天</span>
                {counts.has('chat') && <button className="projectMore" title="独立聊天的已归档会话"
                  onClick={() => showArchive('chat')}><Archive /></button>}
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
          <button onClick={add}>
            <FolderPlus />
            打开项目
          </button>
          <button onClick={() => nav('settings')} className={page === 'settings' ? 'active' : ''}>
            <Settings2 />
            设置
          </button>
        </nav>
      </div>
      <main>
        {!selectedTask && renderHeader()}
        {!ready ? (
          <div className="empty">正在加载…</div>
        ) : selectedTask ? (
          <DraftGate key={selectedTask.id} id={selectedTask.id}>
            {initial => <Detail renderHeader={renderHeader} t={selectedTask} initial={initial} open={open} />}
          </DraftGate>
        ) : page === 'chat' ? (
          <DraftGate key="new-chat" id="new-chat">
            {initial => <NewChat initial={initial} open={setTask} />}
          </DraftGate>
        ) : page === 'github' ? (
          <React.Suspense><GitHub key={project?.id} project={project} projects={projects} tasks={tasks} allTasks={projectTasks} open={open}
            onOpen={select} onDraft={show} /></React.Suspense>
        ) : page === 'schedules' ? (
          <Schedules state={state} call={call} open={open} />
        ) : page === 'usage' ? (
          <Usage state={state} open={open} />
        ) : (
          <div className="page">
            <h1>设置</h1>
            <div className="tabs preferences">
              <button aria-pressed={!agentSettings} className={!agentSettings ? 'active' : ''} onClick={() => showAgents(false)}>
                <Settings2 />通用
              </button>
              <button aria-pressed={agentSettings} className={agentSettings ? 'active' : ''} onClick={() => showAgents(true)}>
                <Boxes />Agent 管理
              </button>
            </div>
            {agentSettings ? <Agents /> : <>
            <div className="setup">
              <div className="row">
                <Sun size={17} />
                外观
                <span className="spacer" />
                <select value={theme} onChange={(e) => mode(e.target.value)}>
                  <option value="light">浅色</option>
                  <option value="dark">深色</option>
                </select>
              </div>
            </div>
            {project && <Extensions key={project.id} project={project} call={call} />}
            <div className="setup">
              <h3>GitHub CLI</h3>
              <p>
                {state.gh
                  ? '已检测到 gh，请确保已登录。'
                  : '未检测到 gh。安装并运行 gh auth login 后重启应用即可启用 PR。'}
              </p>
            </div>
            </>}
          </div>
        )}
      </main>
      {groupDialog && <GroupDialog projects={projects} group={groupDialog === 'edit' ? group : undefined}
        scope={project?.id} select={filterProjects} close={() => editGroup(undefined)} />}
      {modal && (
        <NewTask
          current={project?.id ?? ''}
          draft={typeof modal === 'object' ? modal : undefined}
          close={() => show(false)}
          add={add}
          open={(id, p) => {
            show(false)
            choose(p, id)
          }}
        />
      )}
      {notice && (
        <button className="toast" onClick={() => store.setState({ toast: '' })}>
          {notice}
          <X size={16} />
        </button>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
