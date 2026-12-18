import { ui, uiLabel, setLanguage, useLanguage } from './i18n'
import { drafts } from './prompts'
import { Competition, Contestants, TeamTemplates } from './Competition'
import type { Contender } from '../desktop/shared'
import { Trophy } from 'lucide-react'
import { ProjectMemory } from './ProjectMemory'
import { GroupDialog } from './ProjectGroups'
import { SideChat } from './SideChat'
import { Resident } from './Resident'
import { AutomationSettings, AutomationStatus } from './Automation'
import { BranchPicker, RoleDefaults, ReviewPanel, SetupStatus } from './Workflow'
import { ModelPicker } from './ModelPicker'
import { Team } from './Team'
import { codexModes, defaultTaskMode, type CodexMode } from '../desktop/permissions'
import type { Workflow as WorkflowOptions } from '../desktop/shared'
import { Archive, FolderMinus, PanelRight } from 'lucide-react'
import { useImages } from './images'
import { DraftGate, Queue, useDraft, type LocalDraft } from './Drafts'
import { Schedules } from './Schedules'
import { Extensions } from './Extensions'
import { Issues } from './Issues'
import type { GitHubDraft } from '../desktop/githubTypes'
import { Mobile } from './Mobile'
import { Files } from './Files'
import { Terminal } from './Terminal'
import { Preview } from './Preview'
import { AgentControls } from './AgentControls'
import { AgentHints, AgentProgress, useCommandMenu } from './AgentUpdates'
import { useReferenceMenu } from './References'
import { PullTracking } from './PullTracking'
import { Sessions, recentFirst } from './Sessions'
import { Changes } from './Changes'
import { Fork } from './Fork'
import { Usage } from './Usage'
import { Palette, FindInChat } from './Navigate'
import { InboxPage } from './Inbox'
import { Pin as SessionPin } from 'lucide-react'
import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { create } from 'zustand'
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Bell,
  ChartColumn,
  Command,
  Bot,
  Boxes,
  Check,
  Copy,
  Quote,
  GitFork,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDot,
  CirclePause,
  Clock3,
  Code2,
  Columns3,
  Database,
  FileCode2,
  Folder,
  Ellipsis,
  EyeOff,
  Pencil,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Github,
  GitMerge,
  GitPullRequest,
  Inbox,
  List,
  LoaderCircle,
  MessageSquare,
  Moon,
  PanelLeft,
  Play,
  Plus,
  ImagePlus,
  Paperclip,
  Lightbulb,
  Languages,
  Sunset,
  ListChecks,
  FileText,
  Search,
  Settings2,
  ShieldCheck,
  Square,
  SquareTerminal,
  Sun,
  TriangleAlert,
  Users,
  Workflow,
  X,
  Filter,
  RefreshCw,
  Trash2,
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
import { taskStatus } from '../desktop/taskStatus'
import { BoardOverview, CardInsights, useBoardInsights } from './Insights'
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
function ago(time: number) {
  const m = Math.floor((Date.now() - time) / 60000)
  return m < 1
    ? ui('刚刚')
    : m < 60
      ? m + ui(' 分钟前')
      : m < 1440
        ? Math.floor(m / 60) + ui(' 小时前')
        : Math.floor(m / 1440) + ui(' 天前')
}
function Brand() {
  return (
    <svg width="29" height="29" viewBox="0 0 32 32" fill="none">
      <rect width="32" height="32" rx="9" fill="var(--brand)" />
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
  const status = taskStatus(t)
  return <span className={'tag c' + status.lane}>{uiLabel(status.label)}</span>
}
function AgentSelect({ value, set }: { value: string; set: (id: string) => void }) {
  const agents = store((s) => s.state.agents)
  return (
    <div className="aselect">
      <Mark id={value} />
      <select value={value} onChange={(e) => set(e.target.value)}>
        {agents.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
    </div>
  )
}
const lanes = ['需要你处理', '执行中', '待审查', '已完成']
const laneIcons = [CircleDot, Activity, GitPullRequest, CircleCheck]
function Board({
  projects, scope, setScope,
  tasks,
  open,
  create,
  filter,
  setFilter,
  query,
  setQuery,
}: {
  projects: State['projects']
  scope?: string
  setScope: (id: string) => void
  tasks: Task[]
  open: (t: Task) => void
  create: () => void
  filter: string
  setFilter: (s: string) => void
  query: string
  setQuery: (s: string) => void
}) {
  const [list, setList] = useState(localStorage.boardView === 'list')
  const [groupAction, manage] = useState<'new' | 'edit' | 'dispatch'>()
  const names = new Map(projects.map(p => [p.id, p.name]))
  const agents = store((s) => s.state.agents)
  const groups = store(s => s.state.projectGroups)
  const group = groups?.find(g => g.id === scope)
  const single = !!scope && !group
  const repositories = projects.filter(p => p.base)
  const members = repositories.filter(p => group?.projects.includes(p.id))
  const { status, report } = useBoardInsights(tasks, scope)
  function cardTitle(t: Task) {
    const name = names.get(t.project)
    const prefix = name + ' · '
    return !single && name && t.batch && t.title.startsWith(prefix) ? t.title.slice(prefix.length) : t.title
  }
  const shown = tasks.filter(
    (t) =>
      (!filter || t.agent === filter) &&
      [t.title, names.get(t.project), t.branch, 'AG-' + t.seq, 'AG-' + String(t.seq).padStart(3, '0'),
        t.pr && '#' + t.pr.number, uiLabel(phases[t.phase]), uiLabel(status(t).label)]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  return (
    <>
      <div className="heading">
        <h1>{ui('任务看板')}</h1>
        <span className="total">{shown.length}</span>
        <div className="spacer" />
        {repositories.length >= 2 && <button className="newGroup" title={ui('新建项目组')} onClick={() => manage('new')}>
          <FolderPlus size={15}/>{ui('项目组')}
        </button>}
        {(!!projects.length || !!groups?.length) && <label className="filter boardScope">
          <Folder size={18} /><span>{group?.name ?? (scope ? names.get(scope) : ui('全部项目'))}</span><ChevronDown size={14} />
          <select aria-label={ui('看板范围')} value={scope ?? ''} onChange={e => setScope(e.target.value)}>
            <option value="">{ui('全部项目')}</option>
            {!!groups?.length && <optgroup label={ui('项目组')}>
              {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </optgroup>}
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>}
        <div className="search">
          <Search size={18} />
          <input
            id="search"
            placeholder={ui('搜索任务')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query ? (
            <button onClick={() => setQuery('')}>
              <X size={14} />
            </button>
          ) : (
            <kbd>⌘ K</kbd>
          )}
        </div>
        <div className={'filter ' + (filter ? 'chosen' : '')}>
          <Filter size={18} />
          {filter ? agents.find((a) => a.id === filter)?.name : ui('全部 Agent')}
          <ChevronDown size={14} />
          <select title={ui('筛选 Agent')} value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">{ui('全部 Agent')}</option>
            {agents.map((a) => (
              <option value={a.id} key={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        <div className="views">
          <button title={ui('看板')} className={!list ? 'on' : ''} onClick={() => { setList(false); localStorage.boardView = 'cards' }}>
            <Columns3 size={18} />
          </button>
          <button title={ui('列表')} className={list ? 'on' : ''} onClick={() => { setList(true); localStorage.boardView = 'list' }}>
            <List size={18} />
          </button>
        </div>
      </div>
      {groupAction && <GroupDialog group={groupAction === 'new' ? undefined : group} action={groupAction}
        projects={projects} scope={scope} agents={agents} select={setScope} close={() => manage(undefined)}/>}
      {group && <div className="row groupStrip">
        <span className="spacer">{members.map(p => p.name).join(' · ')}
          {members.length < group.projects.length && ui(' · 部分仓库不可用')}</span>
        <button onClick={() => manage('edit')}>{ui('编辑项目组')}</button>
        <button disabled={members.length < 2} onClick={() => manage('dispatch')}>{ui('跨仓库分派')}</button>
      </div>}
      {!!shown.length && <BoardOverview key={scope ?? 'all'} names={single ? undefined : names}
        {...{ shown, tasks, status, report, open }} />}
      {!tasks.length ? (
        <div className="empty">
          <Workflow size={36} />
          <h2>{ui('从一个需求开始')}</h2>
          <p>{ui('选择一个 Agent，或让主助手拆分任务并行开发。')}</p>
          <button className="primary" onClick={create}>
            <Plus />
            {ui('新建任务')}
          </button>
        </div>
      ) : !shown.length ? (
        <div className="empty">
          <Search />
          <p>{ui('没有匹配的任务')}</p>
          <button
            className="secondary"
            onClick={() => {
              setFilter('')
              setQuery('')
            }}
          >
            {ui('清除筛选')}
          </button>
        </div>
      ) : (
        <div className={list ? 'board aslist' : 'board'}>
          {lanes.map((label, i) => {
            const ts = shown.filter((t) => status(t).lane === i)
            const Icon = laneIcons[i]
            return (
              <section className={'lane l' + i} key={i}>
                <div className="lanehead">
                  <span className={'ico c' + i}>
                    <Icon size={16} />
                  </span>
                  {uiLabel(label)}
                  <span className="count">{ts.length}</span>
                </div>
                {ts.map((t) => (
                  <button className="card" key={t.id} onClick={() => open(t)}>
                    <div className="cardtop">
                      <span className="mono">AG-{String(t.seq).padStart(3, '0')}</span>
                      {t.role !== 'worker' && (
                        <span className="mini">{t.role === 'lead' ? ui('主助手') : ui('审查者')}</span>
                      )}
                      <span className="spacer" />
                      <span className="age">{ago(t.updated)}</span>
                    </div>
                    <h3>{!single && <span className="cardProject">{names.get(t.project)}</span>}{cardTitle(t)}</h3>
                    <div className={'context ' + (status(t).issue ? 'issue' : status(t).ready ? 'ready' : i === 0 ? 'warn' : '')}>
                      {i === 0 ? (
                        t.phase === 'paused' ? (
                          <CirclePause />
                        ) : (
                          <TriangleAlert />
                        )
                      ) : t.phase === 'queued' ? (
                        <Clock3 />
                      ) : i === 1 ? (
                        <span className="equalizer">
                          <i />
                          <i />
                          <i />
                          <i />
                        </span>
                      ) : i === 2 ? (
                        <GitPullRequest />
                      ) : (
                        <GitMerge />
                      )}
                      <span title={t.error || t.approvals[0]?.title || t.extra || uiLabel(status(t).label)}>
                        {uiLabel(status(t).label)}
                        {t.pr && ' · PR #' + t.pr.number}
                        {(t.error || t.approvals[0]?.title || t.extra) && ' · ' + (t.error || t.approvals[0]?.title || t.extra)}
                      </span>
                    </div>
                    <CardInsights t={t} stats={report.stats[t.id]} />
                    <div className="cardbottom">
                      <AgentName id={t.agent} />
                      <span className="spacer" />
                      <span className="branch" title={t.branch}>
                        <GitBranch size={12} />
                        <span>{t.branch || ui('本地')}</span>
                      </span>
                    </div>
                  </button>
                ))}
                {!ts.length && <div className="blank">{ui('暂无任务')}</div>}
              </section>
            )
          })}
        </div>
      )}
    </>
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
      <span>{ui('本机 CLI ·')} {cli.version ? 'v' + cli.version : ui('版本未知')}</span>
      <span className={'auth-' + cli.auth}>
        {{ in: ui('已登录'), out: ui('未登录'), external: ui('无需登录'), unknown: ui('登录状态未知') }[cli.auth]}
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
  const status = cli ? { in: ui('已登录'), out: ui('未登录'), external: ui('无需登录'), unknown: ui('登录状态未知') }[cli.auth]
    : a.exe ? ui('自定义') : scanning ? ui('检测中…') : items ? ui('未检测到本机 CLI') : ui('检测失败')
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
          <span className="row muted"><LoaderCircle size={14} className="spin" />{ui('等待授权…')}</span>
        ) : (
          <span className={'loginState auth-' + cli?.auth}>{status}</span>
        )}
        {!a.exe && !hideLogin && !scanning && busy !== 'login' && (
          <button className="secondary" disabled={!!busy} onClick={() => run('login')}>{ui('登录')}</button>
        )}
        <button className="agentExpand" aria-label={a.name + ui(' 详情')} aria-expanded={expanded}
          onClick={() => expand(!expanded)}>
          {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        </button>
      </div>
      {expanded && (
        <div className="agentDetail">
          {cli?.auth === 'external' && <p>{ui('当前服务商无需登录 OpenAI 账号。中转服务的授权由本机配置管理。')}</p>}
          {cli && <p className="mono">{ui('本机 CLI')}　{cli.path}</p>}
          <p className="mono">{ui('适配器')}　{a.exe || '@agentclientprotocol/' +
            (a.id === 'claude' ? 'claude-agent-acp' : 'codex-acp')}{info?.version && ' · ' + info.version}</p>
          <div className="row">
            <button className="secondary" disabled={!!busy} onClick={() => run('probe')}>
              {busy === 'probe' ? <LoaderCircle className="spin" /> : <Activity />}
              {busy === 'probe' ? ui('检测中…') : ui('检测连接')}
            </button>
            {info && <span className="ok"><Check size={14} />{ui('连接正常')}{info.load && ui(' · 支持恢复会话')}</span>}
            {a.exe && !hideLogin && info?.auth.filter(x => /chat-gpt|oauth|browser/i.test(x.id)).map(x => (
              <button className="secondary" key={x.id} disabled={!!busy} onClick={() => run('login', x.id)}>
                {ui('登录')} {x.name}
              </button>
            ))}
            <span className="spacer" />
            {a.exe && <button title={ui('删除 Agent')} onClick={() => call('remove', { id: a.id })}><Trash2 size={16} /></button>}
          </div>
          {info && <div className="agentCapabilities" aria-label={ui('ACP 能力')}>
            {Object.entries({ 图片输入: info.images, 即时补充: info.steering, 导入历史: info.history,
              系统提示: info.systemPrompt }).map(([name, supported]) =>
              <span key={name} className={supported ? 'ok' : 'muted'}>{uiLabel(name)} · {supported ? ui('支持') : ui('未声明')}</span>)}
          </div>}
        </div>
      )}
      {error && <div role="alert" className="error">{error}</div>}
    </div>
  )
}
function Agents() {
  const { items, scanning } = inventory()
  const form = useRef<HTMLDivElement>(null)
  const agents = store((s) => s.state.agents)
  const [show, s] = useState(false),
    [name, n] = useState(''),
    [exe, x] = useState(''),
    [args, g] = useState('')
  return (
    <div className="agentSettings">
      <div className="row">
        <strong>{ui('已添加的 Agent ·')} {agents.length}</strong>
        <span className="spacer" />
        <button className="secondary" disabled={scanning} onClick={scan}>
          <RefreshCw className={scanning ? 'spin' : ''} />
          {scanning ? ui('检测中…') : ui('刷新检测')}
        </button>
        <button className="primary" onClick={() => s(!show)}>
          {show ? <X /> : <Plus />}
          {show ? ui('取消') : ui('添加 Agent')}
        </button>
      </div>
      {show && (
        <div className="setup form" ref={form}>
          <label>
            {ui('名称')}
            <input value={name} placeholder={ui('例如 Gemini CLI')} onChange={(e) => n(e.target.value)} />
          </label>
          <label>
            {ui('Agent 启动文件（需支持 ACP）')}
            <div className="row">
              <input
                value={exe}
                placeholder={ui('/绝对路径/agent')}
                onChange={(e) => x(e.target.value)}
              />
              <button className="secondary" onClick={async () => x((await call('pick')) || exe)}>
                {ui('选择')}
              </button>
            </div>
          </label>
          <label>
            {ui('启动参数，每行一个，请勿填写密钥')}
            <textarea value={args} onChange={(e) => g(e.target.value)} placeholder="--acp" />
          </label>
          <button
            className="primary"
            disabled={!name || !exe}
            onClick={async () => {
              const r = await call('adapter', { name, exe, args: args.split('\n').filter(Boolean) })
              if (r === undefined) {
                s(false)
                n('')
                x('')
                g('')
              }
            }}
          >
            {ui('保存')}
          </button>
        </div>
      )}
      <div className="setup agentList">
      {agents.map((a) => (
        <Setup key={a.id} a={a} cli={items?.find((c) => c.id === a.id || c.path === a.exe)} />
      ))}
      </div>
      {items?.filter((c) => !agents.some((a) => a.id === c.id || a.exe === c.path)).map((c) => (
        <div className="setup" key={c.id}>
          <div className="row">
            <strong>{c.name}</strong>
            <span className="mini">{ui('本机发现')}</span>
            <div className="spacer" />
            {c.args && <button className="secondary" onClick={() => {
              n(c.name)
              x(c.path)
              g(c.args!.join('\n'))
              s(true)
              requestAnimationFrame(() => form.current?.scrollIntoView({ block: 'nearest' }))
            }}>{ui('添加 Agent')}</button>}
          </div>
          <LocalStatus cli={c} />
          <div className="hint">{c.unverified ? ui('仅匹配到文件名，可能是同名工具。请先核实程序来源，再添加并检测连接。') :
            c.args ? ui('请确认当前版本支持 ACP，添加后检测连接。') : ui('需另行添加兼容的 ACP 适配器。')}</div>
        </div>
      ))}
    </div>
  )
}
const GitHub = React.lazy(() => import('./GitHub').then(m => ({ default: m.GitHub })))
const TaskGitHub = React.lazy(() => import('./GitHub').then(m => ({ default: m.TaskGitHub })))
const Question = React.lazy(() => import('./Question'))
const RewindHistory = React.lazy(() => import('./RewindHistory'))
const DevicePreview = React.lazy(() => import('./Device').then(m => ({ default: m.DevicePreview })))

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
    [team, b] = useState<boolean | undefined>(),
    [race, setRace] = useState(false),
    [candidates, setCandidates] = useState<Contender[]>([{ agent: 'codex' }, { agent: 'claude' }]),
    [steps, setSteps] = useState<PlanStep[]>(),
    [manual, m] = useState(false),
    [busy, s] = useState(false)
  const repo = projects.find((v) => v.id === id)
  const competing = race && !!repo?.base
  const multi = !draft && !!repo && (competing || (team ?? !!repo.base))
  const contenders = competing ? candidates : undefined
  const template = multi && !competing ? steps : undefined
  const custom = contenders || template
  function selectProject(value: string) {
    setSteps(undefined)
    setRace(false)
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
  const usesCodex = custom ? custom.some(item => item.agent === 'codex') || (!!template && manual)
    : !workflow.executor || workflow.executor === 'codex'
  const agent = (multi ? workflow.planner : workflow.executor) || 'codex'
  const agents = store((s) => s.state.agents)
  async function submit() {
    if (busy || media.loading || !repo || !text.trim()) return
    s(true)
    const task = await call('create', { project: id, agent, text, team: multi, manual: manual && !competing,
      workflow, images: media.images, contenders, template, github: draft?.source, title: draft?.title })
    if (task) open(task, id)
    s(false)
  }
  return (
    <div className="veil" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal form taskForm" {...media.props}>
        <div className="row">
          <h2>{draft ? ui('新建任务 · ') + draft.title : ui('新建任务')}</h2>
          <span className="spacer" />
          <button onClick={close} title={ui('关闭')}>
            <X size={18} />
          </button>
        </div>
        {draft ? <div className="ghImport">
          {draft.source.repo} · {draft.source.sha ? ui('检出提交 ') + draft.source.sha.slice(0, 10) + ui(' 的独立快照，仅供本地处理') : ui('从项目本地分支创建工作区')}{ui('。 请先核对外部代码、描述及日志，确认可信后再启动 Agent。')}
        </div> : <><label>
          {ui('本地项目')}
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
              {ui('打开文件夹')}
            </button>
          </div>
        </label>
        {repo?.base ? <BranchPicker key={repo.id} project={repo} workflow={workflow} update={update}/> : repo ? (
          <div className="hint">
            {ui('普通文件夹 · 并行任务共用同一目录，请避免同时修改同一文件。')}
          </div>
        ) : (
          <div className="hint">{ui('请选择可信的本地项目。普通文件夹也支持多 Agent 协作。')}</div>
        )}
        <div className="modes">
          {[true, false].map((v) => (
            <button
              key={String(v)}
              disabled={v && !repo}
              className={!competing && multi === v ? 'sel' : ''}
              onClick={() => { b(v); setRace(false); setSteps(undefined) }}
            >
              {v ? <Users /> : <SquareTerminal />}
              {v ? ui('多 Agent 协作') : ui('单 Agent 执行')}
            </button>
          ))}
          {repo?.base && <button className={competing ? 'sel' : ''} onClick={() => { setRace(true); setSteps(undefined) }}>
            <Trophy/>{ui('多模型竞技')}
          </button>}
        </div></>}
        <textarea
          autoFocus
          className="prompt"
          value={text}
          onChange={(e) => x(e.target.value)}
          placeholder={ui('描述你希望完成的工作…')}
          onKeyDown={(e) => {
            if (e.metaKey && e.key === 'Enter') void submit()
          }}
        />
        {media.thumbnails}
        <div className="row taskTools">
          <button onClick={media.pick}><ImagePlus size={15}/>{ui('添加图片')}</button>
          {!draft && repo?.base && <Issues key={repo.id} project={repo} call={call}
            onImport={value => x(draft => draft ? draft + '\n\n' + value : value)} />}
        </div>
        {competing && <Contestants agents={agents} entries={candidates} update={setCandidates}/>}
        {multi && !competing && <TeamTemplates key={id} project={id} agents={agents}
          executor={workflow.executor || agent} steps={steps} update={setSteps}/>}
        {repo && <div className="roleGrid">
          {multi && <label>{competing ? ui('独立评审') : template ? ui('协调与汇总') : ui('制定计划')}
            <AgentSelect value={agent} set={planner => update({ planner, plannerModel: '' })} />
          </label>}
          {!custom && <label>{ui('执行任务')}
            {multi ? <select value={workflow.executor || ''} onChange={e => update({ executor: e.target.value, model: '' })}>
              <option value="">{ui('由规划 AI 分配')}</option>
              {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select> : <AgentSelect value={agent} set={executor => update({executor, model: ''})} />}
          </label>}
          {repo?.base && <label>{ui('审查改动')}
            <select value={workflow.reviewer || ''} onChange={e => update({ reviewer: e.target.value, reviewerModel: '' })}>
              <option value="">{ui('跟随执行者')}</option>
              {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>}
        </div>}
        {repo && usesCodex && <label>{ui('Codex 执行权限')}
          <select value={codexMode} onChange={e => update({ codexMode: e.target.value as CodexMode })}>
            {Object.entries(codexModes).map(([id, mode]) => <option key={id} value={id}>{uiLabel(mode.name)}</option>)}
          </select>
          <span className="hint">{uiLabel(codexModes[codexMode].detail)}</span>
        </label>}
        {(multi || repo?.base) && <div className="row wrap taskChecks">
          {multi && !competing && <label className="inline">
            <input type="checkbox" checked={manual} onChange={e => m(e.target.checked)} />{ui('分派前确认计划')}
          </label>}
          {repo?.base && <label className="inline"><input type="checkbox" checked={!!workflow.autoReview}
            onChange={e => update({ autoReview: e.target.checked })} />{ui('自动审查')}</label>}
          {workflow.autoReview && <label className="inline">{ui('自动修复')}
            <select value={workflow.maxFixes ?? 1} onChange={e => update({ maxFixes: Number(e.target.value) })}>
              {[0,1,2,3].map(n => <option key={n} value={n}>{n} {ui('次')}</option>)}
            </select>
          </label>}
        </div>}
        {repo && <AutomationSettings workflow={workflow} update={update} git={!!repo.base} />}
        {repo && !draft && <details className="taskDefaults">
          <summary>{ui('项目规则与默认配置')}{workflow.setupCommand?.trim() && ui(' · 将运行初始化命令')}</summary>
          <RoleDefaults workflow={workflow} update={update} git={!!repo.base} />
          <button className="secondary" onClick={async () => {
            if (await call('workflow', { project: id, workflow }) !== null) toast(ui('已保存当前项目的默认配置'))
          }}>{ui('保存为项目默认配置')}</button>
        </details>}
        <div className="row taskFooter">
          <div className="hint">{multi ? ui('任务和上下文可能发给多家模型服务。') : ui('仅在点击开始后发送。')}</div>
          <span className="spacer" />
          <button className="primary" disabled={!repo || !text.trim() || busy || media.loading} onClick={submit}>
            {ui('开始任务')} <span>⌘ ↵</span>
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
      <h3>{ui('确认分工')}</h3>
      {steps.map((s, i) => (
        <div key={i}>
          <div className="row">
            <strong>
              {i + 1}. {s.title}
            </strong>
            <span className="spacer" />
            <AgentSelect value={s.agent} set={(agent) => edit(i, { agent })} />
          </div>
          {s.after && <p>{ui('依赖任务')} {s.after}</p>}
          <textarea value={s.brief} onChange={(e) => edit(i, { brief: e.target.value })} />
        </div>
      ))}
      <button className="primary" onClick={() => call('launch', { id: t.id, steps })}>
        {ui('启动')} {steps.length} {ui('项任务')}
      </button>
    </div>
  )
}
const ReplyContent = React.lazy(() => import('./ReplyContent'))
const Reply = React.memo(function Reply({
  agent, text, live,
}: { agent: string; text: string; live: boolean }) {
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
      <AgentName id={agent} />
      <React.Suspense fallback={<span>{live ? shown : text}</span>}>
        <ReplyContent text={live ? shown : text} />
      </React.Suspense>
    </article>
  )
})

const tokenCount = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

function UsageBar({ t }: { t: Task }) {
  const ctx = t.contextUsage
  const { cacheHit, tokensPerSecond } = t.turnUsage ?? {}
  const fraction = ctx && ctx.size > 0 ? ctx.used / ctx.size : undefined
  const percent = (value?: number) => value == null ? '—' : Math.round(value * 100) + '%'
  return (
    <div className="usageBar" role="group" aria-label={ui('会话用量')}>
      <span title={ui('本轮平均输出速度，含工具执行和等待时间')}>
        <Activity size={13} /> {tokensPerSecond?.toFixed(1) ?? '—'} tok/s
      </span>
      <span title={ctx ? ui('上下文已用 ') + ctx.used + ' / ' + (ctx.size || '—') + ' tokens' : ui('等待 Agent 上报上下文用量')}>
        <Database size={13} />
        {ctx ? tokenCount.format(ctx.used) : '—'} / {ctx?.size ? tokenCount.format(ctx.size) : '—'} tok
      </span>
      <span title={ui('本轮从缓存读取的输入 token 占全部输入的比例')}>{ui('缓存命中')} {percent(cacheHit)}</span>
      <span title={ui('上下文窗口使用率')}>
        {ui('上下文')} {percent(fraction)}
      </span>
    </div>
  )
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
        {commands ? (running ? ui('正在运行命令') : ui('运行了命令')) : tools.length + ui(' 次工具调用')}
        {failed > 0 && <span className="toolError">{failed} {ui('次失败')}</span>}
        <ChevronRight size={14} />
      </summary>
      <div className="toolList">
        {items.map(({ title, shell, status, output }, index) => (
          <details className="tool" key={index}>
            <summary>
              <SquareTerminal size={14} />
              <span className={status === '失败' ? 'toolError' : ''}>
                {status === '完成' ? (shell ? ui('已运行') : ui('已完成')) : status && uiLabel(status)}
              </span>
              <span className="toolTitle">{title}</span>
              <ChevronRight size={14} />
            </summary>
            <div className="toolPanel">
              <div>{shell ? 'Shell' : ui('工具详情')}</div>
              <pre>{shell && '$ '}{title}{output && <span>{'\n'}{output}</span>}</pre>
              {status && <div className={status === '失败' ? 'toolError' : ''}>
                {status === '完成' ? <><Check size={14} />{ui('成功')}</> : status && uiLabel(status)}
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
    const node = content.current?.querySelector(':scope > :not(.loadHistory)')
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
  const live = t.phase === 'running' && !t.approvals.length
  const last = t.messages.at(-1)
  function jump() {
    follow.current = true
    pause(false)
    const el = viewport.current!
    el.scrollTop = el.scrollHeight
    lastTop.current = el.scrollTop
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

  const rows: React.ReactNode[] = []
  for (let i = start; i < t.messages.length; i++) {
    const m = t.messages[i]
    if (m.rewound) {
      rows.push(<React.Suspense key={m.rewound.key} fallback={<p>{m.text}</p>}>
        <RewindHistory id={t.id} record={m.rewound} append={append}/>
      </React.Suspense>)
    } else if (m.compact) {
      rows.push(<details key={i} className="agentPlan">
        <summary>{m.text}</summary><div className="planText">{m.compact.error || m.compact.summary || ui('Agent 未提供摘要。')}</div>
      </details>)
    } else if (m.role === 'tool') {
      const start = i
      while ((i + 1) % historyPageSize && t.messages[i + 1]?.role === 'tool') i++
      const tools = t.messages.slice(start, i + 1)
      rows.push(<ToolGroup key={start} tools={tools} />)
    } else if (m.role === 'agent') {
      const index = i
      rows.push(<div key={i} className="replyTurn">
        <Reply agent={m.agent || t.agent} text={m.text} live={live && m === last} />
        {(!live || m !== last) && <div className="replyActions">
          <button title={ui('复制回复')} onClick={() => void navigator.clipboard.writeText(m.text)
            .then(() => toast(ui('已复制回复')), () => toast(ui('无法复制，请手动选择文本。')))}><Copy size={13} /></button>
          <button title={ui('引用回复')} onClick={() => append(m.text.split('\n').map(s => '> ' + s).join('\n'))}>
            <Quote size={13} />
          </button>
          {fork && <button title={ui('从这条回复分支')} onClick={() => fork(index)}><GitFork size={13} />{ui('分支')}</button>}
        </div>}
      </div>)
    } else {
      const point = rewind && m.role === 'user' && t.rewindPoints?.find(p => p.index === i)
      rows.push(
        <div key={i} className={m.role}>
          {!!m.images?.length && (
            <div className="sentImages">
              {m.images.map((image) => <img key={image.id} src={image.preview} alt={ui('附图')} />)}
            </div>
          )}
          {m.steered && <small className="steered">{ui('本轮补充')}</small>}
          {m.text}
          {rewind && point && <button className="rewindButton" title={ui('回到此轮之前，工作区文件保持原样')}
            onClick={() => rewind(point)}>{ui('回退到此轮之前')}</button>}
        </div>,
      )
    }
  }
  return (
    <>
    {finding && <FindInChat content={content} pause={() => { follow.current = false; pause(true) }} close={closeFind} />}
    <div className="conversation">
      <div
        className="scroll messages"
        ref={viewport}
        onScroll={({ currentTarget: el }) => {
          // Content can grow between our scroll write and its delayed scroll event.
          if (el.scrollHeight - el.scrollTop - el.clientHeight <= 6) follow.current = true
          else if (el.scrollTop < lastTop.current) follow.current = false
          lastTop.current = el.scrollTop
          pause(!follow.current)
        }}
      >
        <div ref={content} className="transcript">
          {start > 0 && <button className="loadHistory" onClick={() => {
            follow.current = false
            pause(true)
            earlier(historyPageSize)
          }}>{ui('显示更早的消息 · 还有')} {start} {ui('条')}</button>}
          {rows}
          {live && last?.role !== 'agent' && (
            <div className="thinking" role="status">
              {last?.role === 'tool' ? ui('正在处理') : ui('正在思考')}
              <i /><i /><i />
            </div>
          )}
          {children}
        </div>
      </div>
      {paused && (
        <button className="jumpLatest" onClick={jump} title={ui('回到最新消息')}>
          <ArrowDown size={16} />
        </button>
      )}
    </div>
    </>
  )
}

const quickPrompts = [
  { icon: Lightbulb, label: '制定计划', prompt: drafts.plan },
  { icon: ListChecks, label: '审查改动', prompt: drafts.review },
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
      <button className="addTool" popoverTarget="composerTools" aria-label={ui('添加')} title={ui('添加')}>
        <Plus size={19} />
      </button>
      <div id="composerTools" ref={menu} popover="auto" aria-label={ui('添加')}>
        <strong>{ui('添加')}</strong>
        <button onClick={() => { menu.current?.hidePopover(); pick() }}>
          <ImagePlus size={17} />{ui('添加图片')}<span>{ui('也可粘贴或拖入')}</span>
        </button>
        <button onClick={pickReferences}>
          <Paperclip size={17} />{ui('文件和文件夹')}<span>{ui('插入本地路径')}</span>
        </button>
        <strong>{ui('快捷指令')}</strong>
        {quickPrompts.map(({ icon: Icon, label, prompt }) => (
          <button key={label} onClick={() => {
            menu.current?.hidePopover()
            append(prompt)
          }}>
            <Icon size={17} />{uiLabel(label)}
          </button>
        ))}
      </div>
    </>
  )
}

function Detail({
  initial,
  t,
  open,
  back,
}: {
  t: Task
  open: (t: Task) => void
  back: () => void
  initial: LocalDraft
}) {
  const { text, set, attachments, saved } = useDraft(t.id, initial, toast)
  const commands = useCommandMenu(t, text, set)
  const [forkIndex, setForkIndex] = useState<number>()
  const [finding, find] = useState(false)
  const [tab, change] = useState('chat'),
    [side, setSide] = useState<'details' | 'reviews' | 'chat'>('details'),
    [inspect, setInspect] = useState(localStorage.inspector !== 'hidden')
  const state = store((s) => s.state),
    busy = ['waiting', 'queued', 'running', 'team'].includes(t.phase)
  const action = (op: string, extra: any = {}) => call(op, { id: t.id, ...extra })
  const related = state.tasks.filter(
    (c) =>
      c.parent === t.id ||
      (!!t.batch && c.id !== t.id && c.batch?.id === t.batch.id && !c.archived && !c.folded) ||
      c.forkOf?.id === t.id ||
      t.forkOf?.id === c.id ||
      c.origin === t.id ||
      c.id === t.parent ||
      c.id === t.origin ||
      c.id === t.after,
  )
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
  const canQueue = t.role === 'worker' || t.role === 'lead'
  const canReview = t.role === 'worker' && !!t.branch && !!t.cwd
  const reviews = related.filter(r => r.role === 'reviewer' && r.origin === t.id)
  const githubProject = (t.github || t.pr) && state.projects.find(p => p.id === t.project && p.base)
  const snapshot = t.github?.sha || t.legacyImport?.sha
  const hasDraft = !!text.trim() || !!attachments.images.length
  const canSteer = !!t.steerTurn && t.phase === 'running' && !origin && !t.approvals.length &&
    !attachments.images.length && !text.trim().startsWith('/') && text.trim().length <= 24000
  async function send(steer = false) {
    if (t.folded || !hasDraft || (busy && !canQueue) || attachments.loading || submitting || configuring) return
    if (steer && !canSteer) return
    setSubmitting(true)
    const draftVersion = saved.current.version
    try {
      const result = steer ? await action('steer', { text, turn: t.steerTurn, draftVersion })
        : await action('send', { text, images: attachments.images, draftVersion })
      if (result !== null && saved.current.version === draftVersion) {
        set((current) => current === text ? '' : current)
        attachments.clear()
      }
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <>
      <div className="heading detailhead">
        <button title={ui('返回看板')} onClick={back}>
          <ArrowLeft size={19} />
        </button>
        <span className="mono">AG-{t.seq}</span>
        <h2>{t.title}</h2>
        <Tag t={t} />
        <span className="spacer" />
        {tab === 'chat' && <button title={ui('查找对话 ⌘F')} aria-pressed={finding} onClick={() => find(!finding)}>
          <Search size={16} />
        </button>}
        {t.cwd && (
          <button className="secondary" onClick={() => action('reveal')}>
            <FolderOpen />
            {ui('工作目录')}
          </button>
        )}
        <button title={inspect ? ui('收起任务详情') : ui('展开任务详情')} aria-expanded={inspect} onClick={() => {
          localStorage.inspector = inspect ? 'hidden' : 'visible'
          setInspect(!inspect)
        }}><PanelRight size={18} /></button>
      </div>
      <div className="detail">
        <div className="thread">
          <div className="tabs">
            <button className={tab === 'chat' ? 'active' : ''} onClick={() => change('chat')}>
              <MessageSquare />
              {ui('对话')}
            </button>
            {githubProject && <button className={tab === 'github' ? 'active' : ''} onClick={() => change('github')}>
              <Github />{t.pr ? 'PR #' + t.pr.number : t.github?.kind === 'issue' ? 'Issue #' + t.github.number : 'CI'}
            </button>}
            {t.cwd && ([['files',ui('文件')],['terminal',ui('终端')],['preview',ui('预览')],['artifacts',ui('产物')]]).map(([key,label]) =>
              <button key={key} className={tab === key ? 'active' : ''} onClick={() => change(key)}>{label}</button>)}
            {t.cwd && t.role === 'worker' && <button className={tab === 'device' ? 'active' : ''}
              onClick={() => change('device')}>{ui('设备')}</button>}
            {t.cwd && t.branch && (
              <button
                className={tab === 'changes' ? 'active' : ''}
                onClick={() => change('changes')}
              >
                <FileCode2 />
                {ui('文件改动')}
              </button>
            )}
            <span className="spacer" />
          </div>
          {tab === 'github' && githubProject ? (
            <React.Suspense><TaskGitHub t={t} project={githubProject} append={value => { append(value); change('chat') }}/></React.Suspense>
          ) : tab === 'files' || tab === 'artifacts' ? (
            <Files key={tab} t={t} action={action} artifacts={tab === 'artifacts'}
              quote={value => {
                if (text.length + value.length + 2 > 256000) { toast(ui('草稿过长，请缩短选区或先处理现有草稿。')); return }
                append(value); change('chat'); requestAnimationFrame(() => input.current?.focus())
              }} />
          ) : tab === 'terminal' ? (
            <Terminal t={t} action={action} />
          ) : tab === 'device' ? (
            <React.Suspense><DevicePreview key={t.id} id={t.id} onAttach={async (text, file) => {
              if (await attachments.add([file])) { append(text); change('chat') }
            }} /></React.Suspense>
          ) : tab === 'preview' ? (
            <Preview t={t} onAnnotate={async (text, file) => {
              if (await attachments.add([file])) { append(text); change('chat') }
            }} />
          ) : tab === 'changes' ? (
            <Changes task={t} append={append} chat={() => change('chat')} />
          ) : (
            <>
              {t.competition ? <Competition t={t} state={state} open={open} call={call} />
                : <Team t={t} state={state} open={open} call={call} />}
              <Conversation t={t} append={append} finding={finding} closeFind={() => find(false)}
                rewind={t.phase !== 'review' || t.followups?.length || submitting || configuring || t.rewindPending ? undefined : async point => {
                  const version = saved.current.version
                  if (await configure('rewind', { ...point, updated: t.updated })) {
                    if (!hasDraft && version === saved.current.version) {
                      set(t.messages[point.index].text)
                      input.current?.focus()
                    }
                    toast(ui('会话已回退，原消息保存在本地回退记录中。'))
                  }
                }}
                fork={busy || t.phase === 'plan' ? undefined : setForkIndex}>
                <AgentHints task={t} insert={!busy && t.phase !== 'plan' && t.role !== 'reviewer' ? append : undefined}/>
                {t.phase === 'plan' && <Plan t={t} />}
                {t.approvals.map((q) => q.fields ? (
                  <React.Suspense key={q.id} fallback={<p>{ui('正在载入问题…')}</p>}>
                    <Question request={q} submit={answer => action('answer', { key: q.id, ...answer })}/>
                  </React.Suspense>
                ) : (
                  <div className="setup permission" key={q.id}>
                    <strong>{q.title}</strong>
                    <pre>{q.detail}</pre>
                    <div className="row wrap">
                      {q.choices.map((c) => (
                        <button
                          key={c.id}
                          className="secondary"
                          onClick={() => action('permission', { key: q.id, choice: c.id })}
                        >
                          {c.name}
                        </button>
                      ))}
                      <button
                        className="secondary"
                        onClick={() => action('permission', { key: q.id })}
                      >
                        {ui('取消请求')}
                      </button>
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
              <div className="composer" {...attachments.props}>
                {origin && <div className="row previewAccess">
                  <Bot size={15} /><span>{ui('AI 可操作')} {origin}</span>
                  <button onClick={() => action('preview', { action: 'allow', enabled: false })}>{ui('关闭授权')}</button>
                </div>}
                <Queue items={t.followups ?? []} action={action} />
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
                  title={[t.cwd && ui('输入 @ 引用工作区文件和技能'), t.commands?.length && ui('输入 / 查看可用的 Agent 指令')].filter(Boolean).join(' · ')}
                  value={text}
                  onChange={e => { set(e.target.value); references.track(e.currentTarget) }}
                  placeholder={canSteer ? ui('回车排队，⌘ ↵ 补充本轮要求…') : t.role === 'lead' && t.phase === 'team' ? ui('向主助手提问或调整分工…') : busy && canQueue ? ui('按回车排队，当前任务结束后依次发送…') : ui('发送后续指令…')}
                  onKeyDown={(e) => {
                    if (references.key(e) || commands.key(e)) return
                    if (!e.nativeEvent.isComposing && e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      void send(e.metaKey && canSteer)
                    }
                  }}
                />
                <div className="row">
                  <ComposerTools append={append} pick={attachments.pick} />
                  <div className="spacer" />
                  <ModelPicker task={t} disabled={busy || submitting || !!t.archived}
                    pending={configuring} change={configure} focusComposer={() => input.current?.focus()} />
                  {canSteer && hasDraft && <button className="steer" title={ui('立即补充到本轮 ⌘ ↵')}
                    disabled={submitting || configuring || attachments.loading} onClick={() => void send(true)}>{ui('补充本轮')}</button>}
                  {busy ? (
                    <button className="secondary" onClick={() => action('stop')}>
                      <Square />
                      {ui('停止')}
                    </button>
                  ) : null}
                  {(!busy || (canQueue && hasDraft)) && (
                    <button
                      className="primary send"
                      title={busy && t.phase !== 'team' ? ui('加入队列') : ui('发送')}
                      disabled={!hasDraft || attachments.loading || submitting || configuring}
                      onClick={() => void send()}
                    >
                      <ArrowUp />
                    </button>
                  )}
                </div>
              </div>
              <UsageBar t={t} />
            </>
          )}
        </div>
        <aside className="inspector" hidden={!inspect}>
          <div className="tabs inspectorTabs">
            <button className={side === 'details' ? 'active' : ''} onClick={() => setSide('details')}>{ui('任务详情')}</button>
            {canReview && <button className={side === 'reviews' ? 'active' : ''} onClick={() => setSide('reviews')}>
              {ui('审查')}{reviews.length ? ' ' + reviews.length : ''}
            </button>}
            <button className={side === 'chat' ? 'active' : ''} onClick={() => setSide('chat')}>{ui('侧聊')}</button>
          </div>
          {side === 'chat' ? <SideChat t={t} state={state} onInsert={value => { append(value); change('chat') }} /> :
            side === 'reviews' && canReview ? <ReviewPanel task={t} agents={state.agents} reviews={reviews}
              busy={busy || configuring || submitting} action={configure} open={open}
              insert={value => { append(value); change('chat'); toast(ui('审查意见已加入草稿')) }} /> : <>
          <ProjectMemory t={t} />
          <p>{ui('执行 Agent')}</p>
          <AgentName id={t.agent} />
          <AgentControls t={t} agents={state.agents} action={configure} busy={busy || submitting || configuring} />
          <AgentProgress task={t} />
          <SetupStatus key={t.workflow?.setupCommand} task={t} action={configure}/>
          <AutomationStatus t={t} />
          {t.branch && t.cwd && t.phase === 'done' && t.role === 'worker' &&
            <button className="secondary finish" onClick={async () => {
              if (await action('cleanupTree') !== false) change('chat')
            }}>{ui('清理工作区')}</button>}
          <p>{ui('工作分支')}</p>
          <div className="row mono">
            <GitBranch size={15} />
            <span className="branchTarget">{t.branch || ui('本地目录')}</span>
          </div>
          {t.base && !snapshot && <div className="hint branchTarget">{ui('目标')} {t.base} {ui('· 起点')} {t.start.slice(0, 8)}</div>}
          {t.phase === 'paused' || t.phase === 'failed' ? (
            <div className="stack">
              <button className="primary" onClick={() => action('resume')}>
                <Play />
                {t.mobilePending ? ui('确认并启动手机任务') : ui('继续任务')}
              </button>
              {t.session && (
                <button className="secondary" onClick={() => action('fresh')}>
                  {ui('新会话继续')}
                </button>
              )}
            </div>
          ) : null}
          {t.after && t.phase === 'queued' && <p>{ui('等待前置任务完成并提交改动。')}</p>}
          {related.length > 0 && (
            <>
              <p>{ui('关联会话')}{t.batch && ' · ' + t.batch.group}</p>
              {related.map((c) => (
                <button className="child" key={c.id} onClick={() => open(c)}>
                  <span>{c.title}</span>
                  <Tag t={c} />
                </button>
              ))}
            </>
          )}
          {t.role === 'worker' && t.cwd && t.branch && !busy && (
            <div className="stack">
              {t.proposalBase && <div className="hint">
                {state.tasks.find(c => c.id === t.parent)?.competition?.winner === t.id
                  ? ui('已选定此方案') : ui('竞技候选方案，交付前请在主对话中核对选择。')}
              </div>}
              <h3>{ui('审查与交付')}</h3>
              <button className="secondary" onClick={() => setSide('reviews')}>
                <ShieldCheck />
                {ui('审查设置与记录')}
              </button>
              <button className="secondary" onClick={() => action('commit')}>
                <Check />
                {ui('提交工作区改动')}
              </button>
              {snapshot ? <div className="hint">{ui('基于')}{t.github ? ' GitHub ' : ui('本地')}{ui('快照')} {snapshot.slice(0, 8)}{ui('，本地提交不会更新源分支。')}</div> : <>
              <button className="secondary" onClick={() => action('merge')}>
                <GitMerge />
                {ui('合并到本地')}
              </button>
              {!t.legacyImport && t.prTracking !== 'watch' && <button
                className="secondary"
                disabled={!state.gh}
                onClick={() => action('publish')}
              >
                <GitPullRequest />
                {t.pr ? ui('推送更新') : ui('推送并创建 PR')}
              </button>}</>}
              {!t.legacyImport && !state.gh && (
                <div className="hint">
                  {ui('安装 GitHub CLI 并完成登录后重启应用，可启用 PR 功能。')}
                </div>
              )}
              {!t.legacyImport && !snapshot && (state.gh || t.pr) && <PullTracking key={t.pr?.url || 'none'} t={t} action={action}/>}
              {t.pr && (
                <>
                  <div className="row">
                    <button className="textbtn" onClick={() => action('pr')}>
                      PR #{t.pr.number} <ArrowUpRight size={14} />
                    </button>
                    <span>{t.pr.state}</span>
                    <button onClick={() => action('refresh')}>
                      <RefreshCw size={15} />
                    </button>
                  </div>
                  <pre>{t.pr.checks + '\n' + t.pr.review}</pre>
                  {t.prTracking === 'watch' && <div className="hint">{ui('仅跟踪状态。不会推送到这个 PR、自动修复或随合并结束任务。')}</div>}
                  {t.github?.sha && t.github.sha !== t.pr.headRefOid &&
                    <div className="hint">{ui('远端提交已经变化，请从 GitHub 页面重新导入最新快照。')}</div>}
                  {t.prTracking !== 'watch' && <button
                    className="secondary"
                    disabled={!!t.github?.sha && t.github.sha !== t.pr.headRefOid}
                    onClick={() =>
                      action('send', {
                        text: drafts.feedback +
                          [t.pr?.checks, t.pr?.review, t.pr?.feedback, t.pr?.mergeable].filter(Boolean).join('\n'),
                      })
                    }
                  >
                    {ui('交回 Agent 处理')}
                  </button>}
                </>
              )}
            </div>
          )}
          {!busy && t.phase !== 'done' && (
            <button className="secondary finish" onClick={() => action('done')}>
              <CircleCheck />
              {ui('标记完成')}
            </button>
          )}
          </>}
        </aside>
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
    const id = await call('chat', { agent, team, text: draft, images: attachments.images, draftVersion: saved.current.version })
    setSending(false)
    if (id) {
      localStorage.chatAgent = agent
      open(id)
    }
  }
  return (
    <div className="page newChat">
      <h1>{ui('新聊天')}</h1>
      <p>{ui('无需打开项目，每个会话使用独立的本地工作目录。')}</p>
      <div className="composer" {...attachments.props}>
        {attachments.thumbnails}
        <textarea autoFocus placeholder={ui('输入消息…')} value={draft} onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (!e.nativeEvent.isComposing && e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void send()
            }
          }} />
        <div className="row">
          <ComposerTools pick={attachments.pick} append={value => setDraft(text => (text ? text + '\n' : '') + value + '\n')} />
          <AgentSelect value={agent} set={setAgent} />
          <label className="inline"><input type="checkbox" checked={team} onChange={e => setTeam(e.target.checked)} />{ui('多 Agent 协作')}</label>
          <div className="spacer" />
          <button className="primary send" title={ui('发送')} onClick={send} disabled={!ready || sending}>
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
  const [all, setAll] = useState(false)
  const selectedRow = useRef<HTMLButtonElement>(null)
  // Reveal on navigation only. A manual fold must survive subsequent task updates.
  useEffect(() => {
    if (!current) return
    const frame = requestAnimationFrame(() => selectedRow.current?.scrollIntoView({ block: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }, [current])
  const visible = [...tasks].sort(recentFirst)
  const limit = Math.max(5, visible.filter(t => t.pinned).length)
  function row(t: Task) {
    return (
      <div className="sidebarSession" key={t.id}>
        <button ref={t.id === current ? selectedRow : undefined} className={t.id === current ? 'selected' : ''} title={t.title} onClick={() => open(t)}>
          {t.pinned ? <SessionPin className="sessionPin" /> : chat && <Mark id={t.agent} />}
          <span>{t.title}</span>
          {t.phase === 'running' && <i className="runningDot" title={ui('执行中')} />}
        </button>
        <SessionMenu task={t} />
      </div>
    )
  }
  return (
    <div className="recent">
      {!tasks.length && create && <button className="startProject" onClick={create}><Plus />{ui('新建任务')}</button>}
      {visible.filter((t, i) => all || i < limit || t.id === current).map(row)}
      {visible.length > limit && (
        <button className="moreSessions" onClick={() => setAll(!all)}>
          {all ? ui('收起列表') : ui('查看全部 ') + visible.length + ui(' 条会话')}
        </button>
      )}
    </div>
  )
}

function SessionMenu({ task }: { task: Task }) {
  const menu = useRef<HTMLDivElement>(null)
  function change(action: 'pin' | 'fold') {
    menu.current?.hidePopover()
    void call('session', { id: task.id, action })
  }
  return <>
    <button className="sessionMore" aria-label={ui('管理会话 ') + task.title}
      popoverTarget={'session-' + task.id}
      onClick={e => { e.preventDefault(); toggleMenu(e.currentTarget, menu.current!) }}>
      <Ellipsis />
    </button>
    <div className="projectMenu" id={'session-' + task.id} popover="auto" ref={menu}>
      <button onClick={() => change('pin')}><SessionPin />{task.pinned ? ui('取消置顶') : ui('置顶会话')}</button>
      <button onClick={() => change('fold')}>
        <Archive />{ui('归档会话')}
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
      toast(ui('项目已移除，会话已归档，本地文件已保留。'))
    }
  }
  return (
    <div className="projectGroup">
      <div className={active && (!current || !expanded) ? 'project selected' : 'project'}>
        <button className="projectToggle"
          aria-expanded={expanded}
          aria-label={(expanded ? ui('收起{project}的会话') : ui('展开{project}的会话')).replace('{project}', () => project.name)}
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
            <input name="projectName" aria-label={ui('项目名称')} autoFocus required maxLength={80}
              defaultValue={project.name} onFocus={e => e.target.select()} />
            <button title={ui('保存名称')}><Check /></button>
            <button type="button" title={ui('取消重命名')} onClick={() => edit(false)}><X /></button>
          </form>
        ) : <>
          <button className="projectName" onClick={() => choose(project.id)}
            title={project.name + '\n' + project.path}>
            <span>{project.name}</span>
            {project.pinned && <SessionPin size={12} />}
          </button>
          {!expanded && tasks.some(t => t.phase === 'waiting')
            ? <em title={ui('等待授权')}>{tasks.filter(t => t.phase === 'waiting').length}</em>
            : !expanded && tasks.some(t => t.phase === 'running') && <i className="runningDot" title={ui('执行中')} />}
          <button className="projectMore" aria-label={ui('管理项目 ') + project.name}
            title={ui('管理项目')} popoverTarget={'project-' + project.id}
            onClick={e => { e.preventDefault(); toggleMenu(e.currentTarget, menu.current!) }}>
            <Ellipsis />
          </button>
          <div className="projectMenu" id={'project-' + project.id} popover="auto" ref={menu}>
            <button onClick={() => { menu.current?.hidePopover(); create() }}>
              <Plus />{ui('新建任务')}
            </button>
            <button onClick={() => manage('pin')}>
              <SessionPin />{project.pinned ? ui('取消置顶') : ui('置顶项目')}
            </button>
            <button onClick={() => { menu.current?.hidePopover(); edit(true) }}>
              <Pencil />{ui('重命名')}
            </button>
            {archiveCount > 0 && <button onClick={() => { menu.current?.hidePopover(); showArchive() }}>
              <Archive />{ui('已归档会话')}<em>{archiveCount}</em>
            </button>}
            <button onClick={() => manage('hide')}><EyeOff />{ui('从侧栏隐藏')}</button>
            <button title={ui('归档所有会话，保留本地文件')} onClick={() => manage('remove')}>
              <FolderMinus />{ui('移除项目')}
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

const themes = ['light', 'dark', 'warm'] as const
type Theme = typeof themes[number]
const themeLabels = { light: '浅色', dark: '深色', warm: '暖色' } as const
const themeIcons = { light: Sun, dark: Moon, warm: Sunset }

function App() {
  const language = useLanguage()
  const [theme, setTheme] = useState<Theme>(() => themes.find(t => t === localStorage.theme) ?? 'light')
  const nextTheme = themes[(themes.indexOf(theme) + 1) % themes.length]
  const NextThemeIcon = themeIcons[nextTheme]
  const cycleTheme = () => setTheme(nextTheme)
  const [palette, setPalette] = useState(false)
  const [boardScope, setBoardScope] = useState(localStorage.boardScope || 'project')
  const [clickedNotice, setClickedNotice] = useState('')
  useEffect(() => bridge.onNotice(setClickedNotice), [])
  const [agentSettings, showAgents] = useState(false)
  const { state, toast: notice } = store()
  const [page, go] = useState('board'),
    [selected, select] = useState(localStorage.project || ''),
    [task, view] = useState(''),
    [modal, show] = useState<boolean | GitHubDraft>(false),
    [filter, setFilter] = useState(''),
    [query, setQuery] = useState(''),
    [small, fold] = useState(false)
  const [archiveProject, setArchiveProject] = useState('')
  const archiveDialog = useRef<HTMLDialogElement>(null)
  function showArchive(id: string) {
    setArchiveProject(id)
    archiveDialog.current?.showModal()
  }
  const [ready, init] = useState(false)
  const [, tick] = useState(0)
  useEffect(() => {
    const unsubscribe = bridge.on((state) => store.setState({ state }))
    void call('state').then((state) => {
      if (state) {
        store.setState({ state })
        init(true)
        void scan()
      }
    })
    const interval = setInterval(() => tick((x) => x + 1), 30000)
    return () => {
      unsubscribe()
      clearInterval(interval)
    }
  }, [])
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return
      if (!modal && e.metaKey && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        setPalette(true)
      }
      if (e.key === 'Escape') {
        if (document.querySelector(':popover-open')) return
        if (modal) show(false)
        else if (task) view('')
      }
      if (e.metaKey && e.key === 'n' && !modal) {
        e.preventDefault()
        show(true)
      }
      if (e.metaKey && e.key === 'k' && !modal) {
        e.preventDefault()
        nav('sessions')
        setTimeout(() => document.getElementById('sessionSearch')?.focus(), 0)
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  })
  React.useLayoutEffect(() => {
    document.documentElement.lang = language
  }, [language])
  React.useLayoutEffect(() => {
    localStorage.theme = theme
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])
  const projects = state.projects.filter(p => !p.removed)
  const group = state.projectGroups?.find(g => g.id === boardScope)
  const allProjects = boardScope === 'all' || !!group
  const project = projects.find(p => p.id === selected) || projects.find(p => !p.hidden) || projects[0]
  const counts = new Map<string, number>()
  const byProject = new Map<string, Task[]>()
  for (const t of state.tasks) {
    if (t.archived || t.folded) {
      counts.set(t.project, (counts.get(t.project) ?? 0) + 1)
      continue
    }
    const group = byProject.get(t.project)
    if (group) group.push(t)
    else byProject.set(t.project, [t])
  }
  const tasks = project ? (byProject.get(project.id) ?? []) : []
  const chats = byProject.get('chat') ?? []
  const projectTasks = projects.flatMap(p => byProject.get(p.id) ?? [])
  const visibleTasks = [...projectTasks, ...chats]
  const visibleIds = new Set(visibleTasks.map(t => t.id))
  const unread = state.notices?.filter(n => !n.read && visibleIds.has(n.task)) ?? []
  const selectedTask = tasks.find((t) => t.id === task) ?? chats.find(t => t.id === task)
  // Clear only an archived selection. A newly created task may still be awaiting its first snapshot.
  useEffect(() => {
    if (task && state.tasks.some(t => t.id === task && (t.archived || t.folded))) view('')
  }, [task, state.tasks])
  const independent = selectedTask?.project === 'chat' || page === 'chat'
  function nav(p: string) {
    go(p)
    view('')
    setQuery('')
    setFilter('')
  }
  function choose(id: string) {
    setBoardScope('project')
    localStorage.boardScope = 'project'
    select(id)
    localStorage.project = id
    nav('board')
  }
  function selectScope(id: string) {
    if (id && !id.startsWith('group-')) return choose(id)
    localStorage.boardScope = id || 'all'
    setBoardScope(id || 'all')
    nav('board')
  }
  async function add() {
    const id = await call('add')
    if (id) choose(id)
    return id
  }
  const pending = visibleTasks.filter(t => taskStatus(t).lane === 0)
  const side = [
    ['chat', ui('新聊天'), MessageSquare],
    ['sessions', ui('全部会话'), Search],
    ['board', ui('任务看板'), Columns3],
    ['github', 'GitHub', Github],
    ['inbox', ui('待处理'), Inbox],
    ['schedules', ui('自动化'), Clock3],
  ] as const
  const open = (t: Task) => {
    if (t.archived || t.folded) {
      toast(ui('请在「全部会话」的归档中恢复此会话。'))
      return
    }
    if (t.project !== 'chat' && t.project !== project?.id) {
      select(t.project)
      localStorage.project = t.project
    }
    if (!['inbox', 'notices', 'sessions', 'board', 'usage'].includes(page)) go(t.project === 'chat' ? 'sessions' : 'board')
    view(t.id)
  }
  useEffect(() => {
    if (!clickedNotice || !ready) return
    setClickedNotice('')
    if (modal || document.querySelector('dialog[open]')) {
      toast(ui('有新的任务提醒，请在通知中心查看。'))
      return
    }
    const note = state.notices?.find(n => n.id === clickedNotice)
    const target = visibleTasks.find(t => t.id === note?.task)
    if (target) open(target)
    else nav('notices')
  }, [clickedNotice, ready])
  useEffect(() => {
    if (!selectedTask || document.hidden) return
    const ids = unread.filter(n => n.task === selectedTask.id).map(n => n.id)
    if (ids.length) void call('notices', { action: 'read', ids })
  }, [selectedTask?.id, state.notices?.[0]?.id])
  const globalBoard = allProjects && page === 'board' && !selectedTask
  const inbox = page === 'inbox' || page === 'notices'
  const visibleProjects: State['projects'] = projects
    .filter(p => !p.hidden).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
  const hiddenProjects = projects.filter(p => p.hidden)
  return (
    <div className={'shell ' + (small ? 'small' : '')}>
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
              className={(page === id || (inbox && id === 'inbox')) && !task ? 'active' : ''}
              onClick={() => nav(id)}
            >
              <I />
              {label}
              {id === 'inbox' && pending.length > 0 && <em>{pending.length}</em>}
            </button>
          ))}
        </nav>
        <div className="sidetitle">
          {language === 'en' ? ui('项目列表') : ui('项目')}
          <button title={ui('打开项目')} onClick={add}>
            <Plus size={16} />
          </button>
        </div>
        <nav className="projects">
          {visibleProjects.map((p) => (
            <SidebarProject
              key={p.id}
              project={p}
              active={!independent && !globalBoard && (!inbox || !!task) && p === project}
              tasks={byProject.get(p.id) ?? []}
              archiveCount={counts.get(p.id) ?? 0}
              showArchive={() => showArchive(p.id)}
              selectedTask={selectedTask}
              create={() => { choose(p.id); show(true) }}
              choose={choose}
              open={open}
            />
          ))}
          {hiddenProjects.length > 0 && (
            <details className="hiddenProjects">
              <summary>{ui('已隐藏的项目 ·')} {hiddenProjects.length}</summary>
              {hiddenProjects.map(p => (
                <button key={p.id} title={ui('恢复显示 ') + p.name}
                  onClick={() => call('manageProject', { id: p.id, action: 'restore' })}>
                  <Folder /><span>{p.name}</span><Plus />
                </button>
              ))}
            </details>
          )}
          {(chats.length > 0 || counts.has('chat')) && (
            <div>
              <div className="row"><span className="chatLabel spacer">{ui('独立聊天')}</span>
                {counts.has('chat') && <button className="projectMore" title={ui('独立聊天的已归档会话')}
                  onClick={() => showArchive('chat')}><Archive /></button>}
              </div>
              <SidebarSessions tasks={chats} current={selectedTask?.id} open={open} chat />
            </div>
          )}
        </nav>
        <div className="spacer" />
        <dialog className="sessionArchive" ref={archiveDialog} aria-label={ui('已归档会话')} onClose={() => setArchiveProject('')}>
          {archiveProject && <Sessions state={state} open={open} call={call} scope={archiveProject}
            close={() => archiveDialog.current?.close()} />}
        </dialog>
        <nav className="foot">
          <button onClick={add}>
            <FolderPlus />
            {ui('打开项目')}
          </button>
          <button onClick={() => nav('settings')} className={page === 'settings' ? 'active' : ''}>
            <Settings2 />
            {ui('设置')}
          </button>
        </nav>
      </div>
      <main>
        <header className="drag">
          <button title={ui('切换侧栏')} className="collapse" onClick={() => fold(!small)}>
            <PanelLeft size={18} />
          </button>
          <span className="vert" />
          {independent ? <MessageSquare size={15} /> : <Folder size={15} />}
          <strong>{independent ? ui('独立聊天') : globalBoard ? group?.name ?? ui('全部项目') :
            (!selectedTask && (page === 'sessions' || page === 'usage' || inbox)) || !project ? 'abf' : project.name}</strong>
          <ChevronRight size={14} />
          <span>
            {selectedTask
              ? ui('任务会话')
              : page === 'settings'
                ? ui('设置')
                : page === 'notices' ? ui('通知中心') : page === 'usage' ? ui('用量统计') : side.find((x) => x[0] === page)?.[1]}
          </span>
          <div className="spacer" />
          <button className="theme" title={ui('命令面板 ⇧⌘P')} onClick={() => setPalette(true)}><Command size={18} /></button>
          <button className="theme" title={ui('用量统计')} onClick={() => nav('usage')}><ChartColumn size={18} /></button>
          <button className="theme noticeBell" title={ui('通知中心')} aria-label={ui('通知中心，') + unread.length + ui(' 条未读')}
            onClick={() => nav('notices')}>
            <Bell size={18} />{!!unread.length && <b>{unread.length > 99 ? '99+' : unread.length}</b>}
          </button>
          <button
            className="theme"
            title={ui('切换外观')}
            onClick={cycleTheme}
          >
            <NextThemeIcon size={18} />
          </button>
          <button className="primary" onClick={() => show(true)}>
            <Plus />
            {ui('新建任务')}<kbd>⌘ N</kbd>
          </button>
        </header>
        {!ready ? (
          <div className="empty">{ui('正在连接本地后台…')}</div>
        ) : selectedTask ? (
          <DraftGate key={selectedTask.id} id={selectedTask.id}>
            {initial => <Detail t={selectedTask} initial={initial} open={open} back={() => view('')} />}
          </DraftGate>
        ) : page === 'chat' ? (
          <DraftGate key="new-chat" id="new-chat">
            {initial => <NewChat initial={initial} open={id => { go('sessions'); view(id) }} />}
          </DraftGate>
        ) : page === 'sessions' ? (
          <Sessions state={state} open={open} call={call} />
        ) : page === 'board' ? (
          <Board
            projects={projects}
            scope={allProjects ? group?.id : project?.id}
            setScope={selectScope}
            tasks={allProjects ? projectTasks.filter(t => !group || group.projects.includes(t.project)).sort(recentFirst)
              : tasks}
            open={open}
            create={() => show(true)}
            {...{ filter, setFilter, query, setQuery }}
          />
        ) : page === 'github' ? (
          <React.Suspense><GitHub key={project?.id} project={project} projects={projects} tasks={tasks} allTasks={projectTasks} open={open}
            onOpen={id => { choose(id); nav('github') }} onDraft={show} /></React.Suspense>
        ) : page === 'schedules' ? (
          <Schedules state={state} call={call} open={open} />
        ) : page === 'usage' ? (
          <Usage state={state} open={open} />
        ) : inbox ? (
          <InboxPage state={state} open={open} pending={pending} history={page === 'notices'} call={call}
            toggle={history => nav(history ? 'notices' : 'inbox')} />
        ) : (
          <div className="page">
            <h1>{ui('设置')}</h1>
            <div className="tabs preferences">
              <button aria-pressed={!agentSettings} className={!agentSettings ? 'active' : ''} onClick={() => showAgents(false)}>
                <Settings2 />{ui('通用')}
              </button>
              <button aria-pressed={agentSettings} className={agentSettings ? 'active' : ''} onClick={() => showAgents(true)}>
                <Boxes />{ui('Agent 管理')}
              </button>
            </div>
            {agentSettings ? <Agents /> : <>
            <div className="setup displaySettings">
              <label className="row">
                <Sun size={17} />
                {ui('外观')}
                <select value={theme} onChange={e => setTheme(e.target.value as Theme)}>
                  {themes.map(t => <option key={t} value={t}>{ui(themeLabels[t])}</option>)}
                </select>
              </label>
              <label className="row">
                <Languages size={17} />
                {ui('语言')}
                <select value={language} onChange={e => {
                  void setLanguage(e.target.value).catch(() => toast(ui('无法保存语言设置。')))
                }}>
                  <option value="zh-CN" lang="zh-CN">简体中文</option>
                  <option value="en" lang="en">English</option>
                </select>
              </label>
            </div>
            <div className="setup">
              <label className="inline"><input type="checkbox" checked={!!state.notifications}
                onChange={e => call('notifications', { enabled: e.target.checked })} />{ui('Mac 通知 · 任务完成、失败、待确认或需要授权')}</label>
            </div>
            <Mobile state={state} call={call} />
            {project && <div className="setup"><h3>{project.name}</h3><ProjectMemory project={project} /></div>}
            {project && <Extensions key={project.id} project={project} call={call} />}
            <Resident />
            <div className="setup">
              <h3>GitHub CLI</h3>
              <p>
                {state.gh
                  ? ui('已检测到 gh，请确保已登录。')
                  : ui('未检测到 gh。安装并运行 gh auth login 后重启应用即可启用 PR。')}
              </p>
            </div>
            </>}
          </div>
        )}
      </main>
      {palette && <Palette tasks={visibleTasks} projects={projects} choose={choose} open={open}
        close={() => setPalette(false)} actions={[
          { name: ui('新建任务'), icon: Plus, detail: '⌘ N', run: () => show(true) },
          { name: ui('全部项目看板'), icon: Columns3, detail: ui('跨项目'), run: () => selectScope('') },
          ...(state.projectGroups ?? []).map(g => ({ name: g.name, icon: Folder, detail: ui('项目组'), run: () => selectScope(g.id) })),
          ...side.map(([id, name, icon]) => ({ name, icon, detail: id === 'sessions' ? '⌘ K' : ui('导航'), run: () => nav(id) })),
          { name: ui('通知中心'), icon: Bell, detail: unread.length + ui(' 条未读'), run: () => nav('notices') },
          { name: ui('用量统计'), icon: ChartColumn, detail: ui('导航'), run: () => nav('usage') },
          { name: ui('打开项目'), icon: FolderPlus, detail: ui('操作'), run: () => void add() },
          { name: ui('设置'), icon: Settings2, detail: ui('导航'), run: () => { showAgents(false); nav('settings') } },
          { name: ui('Agent 管理'), icon: Boxes, detail: ui('设置'), run: () => { showAgents(true); nav('settings') } },
          { name: ui('切换外观'), icon: Sun, detail: themes.map(t => ui(themeLabels[t])).join(' / '), run: cycleTheme },
        ]} />}
      {modal && (
        <NewTask
          current={globalBoard && group && !group.projects.includes(project?.id) ?
            projects.find(p => group.projects.includes(p.id))?.id ?? '' : project?.id ?? ''}
          draft={typeof modal === 'object' ? modal : undefined}
          close={() => show(false)}
          add={add}
          open={(id, p) => {
            show(false)
            choose(p)
            view(id)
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
void setLanguage().catch(() => {
  toast(ui('无法读取语言设置。'))
}).then(() => createRoot(document.getElementById('root')!).render(<App />))
