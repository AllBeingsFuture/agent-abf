import { ModelPicker } from './ModelPicker'
import { Team } from './Team'
import { codexModes, defaultTaskMode, type CodexMode } from '../desktop/permissions'
import type { Workflow as WorkflowOptions } from '../desktop/shared'
import { PanelRight } from 'lucide-react'
import { useImages } from './images'
import { Schedules } from './Schedules'
import { Extensions } from './Extensions'
import { Issues } from './Issues'
import { Mobile } from './Mobile'
import { Files } from './Files'
import { Terminal } from './Terminal'
import { Preview } from './Preview'
import { AgentControls } from './AgentControls'
import { Sessions, recentFirst } from './Sessions'
import { Pin as SessionPin } from 'lucide-react'
import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { create } from 'zustand'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Bot,
  Boxes,
  Check,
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
  GitMerge,
  GitPullRequest,
  Inbox,
  Layers3,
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
  lane,
  type Agent,
  type State,
  type Task,
  type Bridge,
  type Probe,
  type LocalCli,
  type PlanStep,
} from '../desktop/shared'
import { demos, sample } from './demo'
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
function ago(time: number) {
  const m = Math.floor((Date.now() - time) / 60000)
  return m < 1
    ? '刚刚'
    : m < 60
      ? m + ' 分钟前'
      : m < 1440
        ? Math.floor(m / 60) + ' 小时前'
        : Math.floor(m / 1440) + ' 天前'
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
  return <span className={'tag c' + lane(t.phase)}>{phases[t.phase]}</span>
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
  tasks,
  open,
  create,
  filter,
  setFilter,
  query,
  setQuery,
}: {
  tasks: Task[]
  open: (t: Task) => void
  create: () => void
  filter: string
  setFilter: (s: string) => void
  query: string
  setQuery: (s: string) => void
}) {
  const [list, setList] = useState(false)
  const agents = store((s) => s.state.agents)
  const shown = tasks.filter(
    (t) =>
      (!filter || t.agent === filter) &&
      [t.title, t.branch, 'AG-' + t.seq, phases[t.phase]]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  return (
    <>
      <div className="heading">
        <h1>任务看板</h1>
        <span className="total">{shown.length}</span>
        <div className="spacer" />
        <div className="search">
          <Search size={15} />
          <input
            id="search"
            placeholder="搜索任务"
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
          <Filter size={14} />
          {filter ? agents.find((a) => a.id === filter)?.name : '全部 Agent'}
          <ChevronDown size={13} />
          <select title="筛选 Agent" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="">全部 Agent</option>
            {agents.map((a) => (
              <option value={a.id} key={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        <div className="views">
          <button title="看板" className={!list ? 'on' : ''} onClick={() => setList(false)}>
            <Columns3 size={16} />
          </button>
          <button title="列表" className={list ? 'on' : ''} onClick={() => setList(true)}>
            <List size={17} />
          </button>
        </div>
      </div>
      {!tasks.length ? (
        <div className="empty">
          <Workflow size={36} />
          <h2>从一个需求开始</h2>
          <p>选择一个 Agent，或让主助手拆分任务并行开发。</p>
          <button className="primary" onClick={create}>
            <Plus />
            新建任务
          </button>
        </div>
      ) : !shown.length ? (
        <div className="empty">
          <Search />
          <p>没有匹配的任务</p>
          <button
            className="secondary"
            onClick={() => {
              setFilter('')
              setQuery('')
            }}
          >
            清除筛选
          </button>
        </div>
      ) : (
        <div className={list ? 'board aslist' : 'board'}>
          {lanes.map((label, i) => {
            const ts = shown.filter((t) => lane(t.phase) === i)
            const Icon = laneIcons[i]
            return (
              <section className={'lane l' + i} key={i}>
                <div className="lanehead">
                  <span className={'ico c' + i}>
                    <Icon size={16} />
                  </span>
                  {label}
                  <span className="count">{ts.length}</span>
                </div>
                {ts.map((t) => (
                  <button className="card" key={t.id} onClick={() => open(t)}>
                    <div className="cardtop">
                      <span className="mono">AG-{String(t.seq).padStart(3, '0')}</span>
                      {t.role !== 'worker' && (
                        <span className="mini">{t.role === 'lead' ? '主助手' : '审查者'}</span>
                      )}
                      <span className="spacer" />
                      <span className="age">{ago(t.updated)}</span>
                    </div>
                    <h3>{t.title}</h3>
                    <div className={'context ' + (i === 0 ? 'warn' : '')}>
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
                      <span>
                        {t.extra ||
                          t.error ||
                          t.approvals[0]?.title ||
                          (t.phase === 'queued' && t.after
                            ? '等待前置任务'
                            : t.pr
                              ? 'PR #' + t.pr.number + ' · ' + t.pr.state
                              : phases[t.phase])}
                      </span>
                    </div>
                    <div className="cardbottom">
                      <AgentName id={t.agent} />
                      <span className="spacer" />
                      <span className="branch" title={t.branch}>
                        <GitBranch size={12} />
                        <span>{t.branch || '本地'}</span>
                      </span>
                    </div>
                  </button>
                ))}
                {!ts.length && <div className="blank">暂无任务</div>}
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
    : a.exe ? '自定义' : scanning ? '检测中…' : items ? '未检测到本机 CLI' : '检测失败'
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
        {!a.exe && !hideLogin && !scanning && busy !== 'login' && (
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
          <p className="mono">适配器　{a.exe || '@agentclientprotocol/' +
            (a.id === 'claude' ? 'claude-agent-acp' : 'codex-acp')}{info?.version && ' · ' + info.version}</p>
          <div className="row">
            <button className="secondary" disabled={!!busy} onClick={() => run('probe')}>
              {busy === 'probe' ? <LoaderCircle className="spin" /> : <Activity />}
              {busy === 'probe' ? '检测中…' : '检测连接'}
            </button>
            {info && <span className="ok"><Check size={14} />连接正常{info.load && ' · 支持恢复会话'}</span>}
            {a.exe && !hideLogin && info?.auth.filter(x => /chat-gpt|oauth|browser/i.test(x.id)).map(x => (
              <button className="secondary" key={x.id} disabled={!!busy} onClick={() => run('login', x.id)}>
                登录 {x.name}
              </button>
            ))}
            <span className="spacer" />
            {a.exe && <button title="删除 Agent" onClick={() => call('remove', { id: a.id })}><Trash2 size={16} /></button>}
          </div>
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
        <strong>已添加的 Agent · {agents.length}</strong>
        <span className="spacer" />
        <button className="secondary" disabled={scanning} onClick={scan}>
          <RefreshCw className={scanning ? 'spin' : ''} />
          {scanning ? '检测中…' : '刷新检测'}
        </button>
        <button className="primary" onClick={() => s(!show)}>
          {show ? <X /> : <Plus />}
          {show ? '取消' : '添加 Agent'}
        </button>
      </div>
      {show && (
        <div className="setup form" ref={form}>
          <label>
            名称
            <input value={name} placeholder="例如 Gemini CLI" onChange={(e) => n(e.target.value)} />
          </label>
          <label>
            Agent 启动文件（需支持 ACP）
            <div className="row">
              <input
                value={exe}
                placeholder="/绝对路径/agent"
                onChange={(e) => x(e.target.value)}
              />
              <button className="secondary" onClick={async () => x((await call('pick')) || exe)}>
                选择
              </button>
            </div>
          </label>
          <label>
            启动参数，每行一个，请勿填写密钥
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
            保存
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
            <span className="mini">本机发现</span>
            <div className="spacer" />
            {c.args && <button className="secondary" onClick={() => {
              n(c.name)
              x(c.path)
              g(c.args!.join('\n'))
              s(true)
              requestAnimationFrame(() => form.current?.scrollIntoView({ block: 'nearest' }))
            }}>添加 Agent</button>}
          </div>
          <LocalStatus cli={c} />
          <div className="hint">{c.args ? '请确认当前版本支持 ACP，添加后检测连接。' : '需另行添加兼容的 ACP 适配器。'}</div>
        </div>
      ))}
    </div>
  )
}
function NewTask({
  current,
  close,
  open,
  add,
}: {
  current: string
  close: () => void
  open: (id: string, p: string) => void
  add: () => Promise<string | null>
}) {
  const projects = store((s) => s.state.projects)
  const [id, p] = useState(current === 'sample' ? projects[0]?.id || '' : current),
    [options, configure] = useState<Record<string, WorkflowOptions>>({}),
    [text, x] = useState(''),
    [team, b] = useState<boolean | undefined>(),
    [manual, m] = useState(false),
    [busy, s] = useState(false)
  const repo = projects.find((v) => v.id === id)
  const multi = !!repo && (team ?? !!repo.base)
  const media = useImages(toast)
  const workflow = options[id] ?? repo?.workflow ?? {}
  function update(values: WorkflowOptions) {
    configure({ ...options, [id]: { ...workflow, ...values } })
  }
  const codexMode = workflow.codexMode ?? defaultTaskMode
  const usesCodex = !workflow.executor || workflow.executor === 'codex'
  const agent = (multi ? workflow.planner : workflow.executor) || 'codex'
  const agents = store((s) => s.state.agents)
  async function submit() {
    if (busy || media.loading || !repo || !text.trim()) return
    s(true)
    const task = await call('create', { project: id, agent, text, team: multi, manual, workflow, images: media.images })
    if (task) open(task, id)
    s(false)
  }
  return (
    <div className="veil" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal form taskForm" {...media.props}>
        <div className="row">
          <h2>新建任务</h2>
          <span className="spacer" />
          <button onClick={close} title="关闭">
            <X size={18} />
          </button>
        </div>
        <label>
          本地项目
          <div className="row">
            {!!projects.length && (
              <select value={id} onChange={(e) => p(e.target.value)}>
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
                if (r) p(r)
              }}
            >
              <FolderPlus />
              打开文件夹
            </button>
          </div>
        </label>
        {repo ? (
          <div className="hint">
            {repo.base
              ? '从 ' + repo.base + ' 最新本地提交创建独立工作区，不含未提交的改动。'
              : '普通文件夹 · 并行任务共用同一目录，请避免同时修改同一文件。'}
          </div>
        ) : (
          <div className="hint">请选择可信的本地项目。普通文件夹也支持多 Agent 协作。</div>
        )}
        <div className="modes">
          {[true, false].map((v) => (
            <button
              key={String(v)}
              disabled={v && !repo}
              className={multi === v ? 'sel' : ''}
              onClick={() => b(v)}
            >
              {v ? <Users /> : <SquareTerminal />}
              {v ? '多 Agent 协作' : '单 Agent 执行'}
            </button>
          ))}
        </div>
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
          {repo?.base && <Issues key={repo.id} project={repo} call={call}
            onImport={value => x(draft => draft ? draft + '\n\n' + value : value)} />}
        </div>
        {repo && <div className="roleGrid">
          {multi && <label>制定计划
            <AgentSelect value={agent} set={planner => update({ planner })} />
          </label>}
          <label>执行任务
            {multi ? <select value={workflow.executor || ''} onChange={e => update({ executor: e.target.value, model: '' })}>
              <option value="">由规划 AI 分配</option>
              {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select> : <AgentSelect value={agent} set={executor => update({executor, model: ''})} />}
          </label>
          {repo?.base && <label>审查改动
            <select value={workflow.reviewer || ''} onChange={e => update({ reviewer: e.target.value })}>
              <option value="">跟随执行者</option>
              {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>}
        </div>}
        {repo && usesCodex && <label>Codex 执行权限
          <select value={codexMode} onChange={e => update({ codexMode: e.target.value as CodexMode })}>
            {Object.entries(codexModes).map(([id, mode]) => <option key={id} value={id}>{mode.name}</option>)}
          </select>
          <span className="hint">{codexModes[codexMode].detail}</span>
        </label>}
        {(multi || repo?.base) && <div className="row wrap taskChecks">
          {multi && <label className="inline">
            <input type="checkbox" checked={manual} onChange={e => m(e.target.checked)} />分派前确认计划
          </label>}
          {repo?.base && <label className="inline"><input type="checkbox" checked={!!workflow.autoReview}
            onChange={e => update({ autoReview: e.target.checked })} />自动审查</label>}
          {workflow.autoReview && <label className="inline">自动修复
            <select value={workflow.maxFixes ?? 1} onChange={e => update({ maxFixes: Number(e.target.value) })}>
              {[0,1,2,3].map(n => <option key={n} value={n}>{n} 次</option>)}
            </select>
          </label>}
        </div>}
        {repo && <details className="taskDefaults">
          <summary>项目规则与默认配置</summary>
          <label>项目规则（可选）
            <textarea maxLength={12000} placeholder="例如：提交前运行项目测试" value={workflow.rules ?? ''}
              onChange={e => update({ rules: e.target.value })} />
          </label>
          {(!multi || workflow.executor) && <label>执行模型 ID（可选）
            <input type="text" placeholder="使用执行者的默认模型" value={workflow.model ?? ''}
              onChange={e => update({ model: e.target.value })}/>
          </label>}
          <button className="secondary" onClick={async () => {
            if (await call('workflow', { project: id, workflow }) !== null) toast('已保存当前项目的默认配置')
          }}>保存为项目默认配置</button>
        </details>}
        <div className="row">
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
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          img: () => null,
          a: ({ children }) => <span>{children}</span>,
        }}
      >
        {live ? shown : text}
      </Markdown>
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
    <div className="usageBar" role="group" aria-label="会话用量">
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
  )
}

function Conversation({ t, children }: { t: Task; children: React.ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const lastTop = useRef(0)
  const [paused, pause] = useState(false)
  const live = t.phase === 'running' && t.project !== 'sample' && !t.approvals.length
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
  for (let i = 0; i < t.messages.length; i++) {
    const m = t.messages[i]
    if (m.role === 'tool') {
      const start = i
      while (t.messages[i + 1]?.role === 'tool') i++
      const tools = t.messages.slice(start, i + 1)
      const failures = tools.filter(tool => tool.text.endsWith(' · 失败')).length
      rows.push(
        <details key={start} className="toolGroup">
          <summary>
            <SquareTerminal size={14} />
            {tools.length} 次工具调用
            {failures > 0 && <span>{failures} 次失败</span>}
            <ChevronRight size={14} />
          </summary>
          {tools.map((tool, index) => <div className="tool" key={index}>{tool.text}</div>)}
        </details>,
      )
    } else if (m.role === 'agent') {
      rows.push(<Reply key={i} agent={m.agent || t.agent} text={m.text} live={live && m === last} />)
    } else {
      rows.push(
        <div key={i} className={m.role}>
          {!!m.images?.length && (
            <div className="sentImages">
              {m.images.map((image) => <img key={image.id} src={image.preview} alt="附图" />)}
            </div>
          )}
          {m.text}
        </div>,
      )
    }
  }
  return (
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
  )
}

const quickPrompts = [
  { icon: Lightbulb, label: '制定计划', prompt: '请先列出实施步骤和验证方法，等我确认后再动手。' },
  { icon: ListChecks, label: '审查改动', prompt: '请审查当前未提交的改动，按严重程度列出问题、位置和修复建议。' },
  { icon: FileText, label: '总结会话', prompt: '请总结本次会话的关键决定、已完成的工作和下一步。' },
]

function ComposerTools({ append, pick }: { append: (value: string) => void; pick: () => void }) {
  const menu = useRef<HTMLDivElement>(null)
  async function pickReferences() {
    menu.current?.hidePopover()
    const paths: string[] | null = await call('pickReferences')
    if (paths?.length) append('参考路径：\n' + paths.map((path) => JSON.stringify(path)).join('\n'))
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

function Detail({
  t,
  open,
  back,
  create,
}: {
  t: Task
  open: (t: Task) => void
  back: () => void
  create: () => void
}) {
  const [text, set] = useState(''),
    [patch, setPatch] = useState(''),
    [tab, change] = useState('chat'),
    [reviewer, agent] = useState(t.workflow?.reviewer || t.agent),
    [inspect, setInspect] = useState(localStorage.inspector !== 'hidden')
  const state = store((s) => s.state),
    sample = t.project === 'sample',
    busy = ['waiting', 'queued', 'running', 'team'].includes(t.phase)
  const action = (op: string, extra: any = {}) => call(op, { id: t.id, ...extra })
  const related = state.tasks.filter(
    (c) =>
      c.parent === t.id ||
      c.origin === t.id ||
      c.id === t.parent ||
      c.id === t.origin ||
      c.id === t.after,
  )
  async function refresh() {
    setPatch('读取中…')
    const patch = await action('diff')
    setPatch(patch || '没有文件改动')
  }
  useEffect(() => {
    if (tab === 'changes') void refresh()
  }, [tab, t.phase])
  const input = useRef<HTMLTextAreaElement>(null)
  function append(value: string) {
    set((draft) => (draft ? draft + '\n' : '') + value + '\n')
    input.current?.focus()
  }
  const attachments = useImages(toast)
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
  const canQueue = t.role === 'worker' || t.role === 'lead'
  const hasDraft = !!text.trim() || !!attachments.images.length
  async function send() {
    if (!hasDraft || (busy && !canQueue) || attachments.loading || submitting || configuring) return
    setSubmitting(true)
    try {
      if ((await action('send', { text, images: attachments.images })) !== null) {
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
        <button title="返回看板" onClick={back}>
          <ArrowLeft size={19} />
        </button>
        <span className="mono">AG-{t.seq}</span>
        <h2>{t.title}</h2>
        <Tag t={t} />
        <span className="spacer" />
        {!sample && t.cwd && (
          <button className="secondary" onClick={() => action('reveal')}>
            <FolderOpen />
            工作目录
          </button>
        )}
        <button title={inspect ? '收起任务详情' : '展开任务详情'} aria-expanded={inspect} onClick={() => {
          localStorage.inspector = inspect ? 'hidden' : 'visible'
          setInspect(!inspect)
        }}><PanelRight size={18} /></button>
      </div>
      <div className="detail">
        <div className="thread">
          <div className="tabs">
            <button className={tab === 'chat' ? 'active' : ''} onClick={() => change('chat')}>
              <MessageSquare />
              对话
            </button>
            {!sample && t.cwd && ([['files','文件'],['terminal','终端'],['preview','预览'],['artifacts','产物']]).map(([key,label]) =>
              <button key={key} className={tab === key ? 'active' : ''} onClick={() => change(key)}>{label}</button>)}
            {!sample && t.cwd && t.branch && (
              <button
                className={tab === 'changes' ? 'active' : ''}
                onClick={() => change('changes')}
              >
                <FileCode2 />
                文件改动
              </button>
            )}
            <span className="spacer" />
            {tab === 'changes' && (
              <button onClick={refresh}>
                <RefreshCw />
                刷新
              </button>
            )}
          </div>
          {tab === 'files' || tab === 'artifacts' ? (
            <Files key={tab} t={t} action={action} artifacts={tab === 'artifacts'} />
          ) : tab === 'terminal' ? (
            <Terminal t={t} action={action} />
          ) : tab === 'preview' ? (
            <Preview onAnnotate={async (text, file) => {
              if (await attachments.add([file])) { append(text); change('chat') }
            }} />
          ) : tab === 'changes' ? (
            <div className="scroll patch">
              {patch.split('\n').map((l, i) => (
                <div
                  key={i}
                  className={
                    l.startsWith('+')
                      ? 'added'
                      : l.startsWith('-')
                        ? 'deleted'
                        : l.startsWith('diff ')
                          ? 'file'
                          : ''
                  }
                >
                  {l || ' '}
                </div>
              ))}
            </div>
          ) : (
            <>
              {!sample && <Team t={t} state={state} open={open} call={call} />}
              <Conversation t={t}>
                {t.phase === 'plan' && <Plan t={t} />}
                {t.approvals.map((q) => (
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
                        取消请求
                      </button>
                    </div>
                  </div>
                ))}
              </Conversation>
              {sample ? (
                <div className="composer row">
                  这是只读示例。
                  <span className="spacer" />
                  <button className="primary" onClick={create}>
                    开始真实任务
                  </button>
                </div>
              ) : (
                <div className="composer" {...attachments.props}>
                  {!!t.followups?.length && (
                    <div className="followups">
                      {t.followups.map((item, index) => (
                        <div key={item.id} className="row">
                          <span>待发送 {index + 1}</span>
                          <div title={item.text}>{item.images?.length ? '[图片] ' : ''}{item.text}</div>
                          <button title="取消排队" onClick={() => action('unqueue', { key: item.id })}>
                            <X size={15} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {attachments.thumbnails}
                  <textarea
                    ref={input}
                    value={text}
                    onChange={(e) => set(e.target.value)}
                    placeholder={t.role === 'lead' && t.phase === 'team' ? '向主助手提问或调整分工…' : busy && canQueue ? '按回车排队，当前任务结束后依次发送…' : '发送后续指令…'}
                    onKeyDown={(e) => {
                      if (!e.nativeEvent.isComposing && e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault()
                        void send()
                      }
                    }}
                  />
                  <div className="row">
                    <ComposerTools append={append} pick={attachments.pick} />
                    <div className="spacer" />
                    <ModelPicker task={t} disabled={busy || submitting || !!t.archived}
                      pending={configuring} change={configure} focusComposer={() => input.current?.focus()} />
                    {busy ? (
                      <button className="secondary" onClick={() => action('stop')}>
                        <Square />
                        停止
                      </button>
                    ) : null}
                    {(!busy || (canQueue && hasDraft)) && (
                      <button
                        className="primary send"
                        title={busy && t.phase !== 'team' ? '加入队列' : '发送'}
                        disabled={!hasDraft || attachments.loading || submitting || configuring}
                        onClick={send}
                      >
                        <ArrowUp />
                      </button>
                    )}
                  </div>
                </div>
              )}
              {!sample && <UsageBar t={t} />}
            </>
          )}
        </div>
        <aside className="inspector" hidden={!inspect}>
          <h3>任务详情</h3>
          <p>执行 Agent</p>
          <AgentName id={t.agent} />
          {!sample && <AgentControls t={t} agents={state.agents} action={configure} busy={busy || submitting || configuring} />}
          {t.branch && t.cwd && t.phase === 'done' && t.role === 'worker' &&
            <button className="secondary finish" onClick={async () => {
              if (await action('cleanupTree') !== false) change('chat')
            }}>清理工作区</button>}
          <p>工作分支</p>
          <div className="row mono">
            <GitBranch size={15} />
            {t.branch || '本地目录'}
          </div>
          {!sample && (
            <>
              {t.phase === 'paused' || t.phase === 'failed' ? (
                <div className="stack">
                  <button className="primary" onClick={() => action('resume')}>
                    <Play />
                    继续任务
                  </button>
                  {t.session && (
                    <button className="secondary" onClick={() => action('fresh')}>
                      新会话继续
                    </button>
                  )}
                </div>
              ) : null}
              {t.after && t.phase === 'queued' && <p>等待前置任务完成并提交改动。</p>}
              {related.length > 0 && (
                <>
                  <p>关联会话</p>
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
                  <h3>审查与交付</h3>
                  <AgentSelect value={reviewer} set={agent} />
                  <button
                    className="secondary"
                    onClick={async () => {
                      const id = await action('review', { agent: reviewer })
                      if (id) toast('已创建审查任务')
                    }}
                  >
                    <ShieldCheck />
                    请求审查
                  </button>
                  <button className="secondary" onClick={() => action('commit')}>
                    <Check />
                    提交工作区改动
                  </button>
                  <button className="secondary" onClick={() => action('merge')}>
                    <GitMerge />
                    合并到本地
                  </button>
                  <button
                    className="secondary"
                    disabled={!state.gh}
                    onClick={() => action('publish')}
                  >
                    <GitPullRequest />
                    {t.pr ? '推送更新' : '推送并创建 PR'}
                  </button>
                  {!state.gh && (
                    <div className="hint">
                      安装 GitHub CLI 并完成登录后重启应用，可启用 PR 功能。
                    </div>
                  )}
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
                      <button
                        className="secondary"
                        onClick={() =>
                          action('send', {
                            text: '请检查并修复以下 CI 问题，不推送改动。\n' + t.pr?.checks,
                          })
                        }
                      >
                        交回 Agent 处理
                      </button>
                    </>
                  )}
                </div>
              )}
              {!busy && t.phase !== 'done' && (
                <button className="secondary finish" onClick={() => action('done')}>
                  <CircleCheck />
                  标记完成
                </button>
              )}
            </>
          )}
        </aside>
      </div>
    </>
  )
}
function NewChat({ open }: { open: (id: string) => void }) {
  const agents = store(s => s.state.agents)
  const [agent, setAgent] = useState(() => agents.find(a => a.id === localStorage.chatAgent)?.id || agents[0]?.id)
  const [draft, setDraft] = useState('')
  const [team, setTeam] = useState(false)
  const attachments = useImages(toast)
  const ready = !attachments.loading && (!!draft.trim() || !!attachments.images.length)
  const [sending, setSending] = useState(false)
  async function send() {
    if (!ready || sending) return
    setSending(true)
    const id = await call('chat', { agent, team, text: draft, images: attachments.images })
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
          <label className="inline"><input type="checkbox" checked={team} onChange={e => setTeam(e.target.checked)} />多 Agent 协作</label>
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

function SidebarSessions({ tasks, current, open, sample, create, chat }: {
  tasks: Task[]
  current?: string
  open: (task: Task) => void
  sample?: boolean
  create?: () => void
  chat?: boolean
}) {
  const [all, setAll] = useState(false)
  const [showFolded, setShowFolded] = useState(false)
  const ordered = tasks.toSorted(recentFirst)
  const visible = ordered.filter(t => !t.folded)
  const folded = ordered.filter(t => t.folded)
  const limit = Math.max(sample ? 8 : 5, visible.filter(t => t.pinned).length)
  function row(t: Task) {
    return (
      <div className="sidebarSession" key={t.id}>
        <button className={t.id === current ? 'selected' : ''} title={t.title} onClick={() => open(t)}>
          {t.pinned ? <SessionPin className="sessionPin" /> : chat && <Mark id={t.agent} />}
          <span>{t.title}</span>
          {t.phase === 'running' && <i className="runningDot" title="执行中" />}
        </button>
        {!sample && <SessionMenu task={t} />}
      </div>
    )
  }
  return (
    <div className="recent">
      {!tasks.length && create && <button className="startProject" onClick={create}><Plus />新建任务</button>}
      {visible.filter((t, i) => all || i < limit || t.id === current).map(row)}
      {visible.length > limit && (
        <button className="moreSessions" onClick={() => setAll(!all)}>
          {all ? '收起列表' : '查看全部 ' + visible.length + ' 条会话'}
        </button>
      )}
      {folded.length > 0 && <>
        <button className="moreSessions" aria-expanded={showFolded} onClick={() => setShowFolded(!showFolded)}>
          {showFolded ? <ChevronDown /> : <ChevronRight />}已折叠 · {folded.length}
          {folded.some(t => t.phase === 'running') && <i className="runningDot" title="执行中" />}
        </button>
        {showFolded && folded.map(row)}
      </>}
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
    <button className="sessionMore" aria-label={'管理会话 ' + task.title}
      popoverTarget={'session-' + task.id}
      onClick={e => { e.preventDefault(); toggleMenu(e.currentTarget, menu.current!) }}>
      <Ellipsis />
    </button>
    <div className="projectMenu" id={'session-' + task.id} popover="auto" ref={menu}>
      <button onClick={() => change('pin')}><SessionPin />{task.pinned ? '取消置顶' : '置顶会话'}</button>
      <button onClick={() => change('fold')}>
        {task.folded ? <ChevronDown /> : <ChevronRight />}{task.folded ? '取消折叠' : '折叠会话'}
      </button>
    </div>
  </>
}

function SidebarProject({
  project, active, tasks, selectedTask, choose, open, create,
}: {
  project: State['projects'][number]
  active: boolean
  tasks: Task[]
  selectedTask?: Task
  choose: (id: string) => void
  open: (task: Task) => void
  create: () => void
}) {
  const key = 'projectExpanded.' + project.id
  const [expanded, setExpanded] = useState(() => localStorage.getItem(key) !== 'false')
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
    if (await call('manageProject', { id: project.id, action, name })) edit(false)
  }
  return (
    <div className="projectGroup">
      <div className={active && !current ? 'project selected' : 'project'}>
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
          <button className="projectName" onClick={() => { expand(true); choose(project.id) }}
            title={project.name + '\n' + project.path}>
            <span>{project.name}</span>
            {project.pinned && <SessionPin size={12} />}
          </button>
          {project.id === 'sample' ? <span className="mini">示例项目</span> : <>
            <button className="projectMore" aria-label={'管理项目 ' + project.name}
              title="管理项目" popoverTarget={'project-' + project.id}
              onClick={e => { e.preventDefault(); toggleMenu(e.currentTarget, menu.current!) }}>
              <Ellipsis />
            </button>
            <div className="projectMenu" id={'project-' + project.id} popover="auto" ref={menu}>
              <button onClick={() => { menu.current?.hidePopover(); expand(true); create() }}>
                <Plus />新建任务
              </button>
              <button onClick={() => manage('pin')}>
                <SessionPin />{project.pinned ? '取消置顶' : '置顶项目'}
              </button>
              <button onClick={() => { menu.current?.hidePopover(); edit(true) }}>
                <Pencil />重命名
              </button>
              <button onClick={() => manage('hide')}><EyeOff />从侧栏隐藏</button>
            </div>
          </>}
        </>}
      </div>
      {expanded && (
        <SidebarSessions tasks={tasks} current={current} open={open} sample={project.id === 'sample'} create={create} />
      )}
    </div>
  )
}

function App() {
  const [agentSettings, showAgents] = useState(false)
  const { state, toast: notice } = store()
  const [page, go] = useState('board'),
    [selected, select] = useState(localStorage.project || ''),
    [task, view] = useState(''),
    [modal, show] = useState(false),
    [filter, setFilter] = useState(''),
    [query, setQuery] = useState(''),
    [small, fold] = useState(false),
    [theme, mode] = useState(localStorage.theme || 'light')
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
      if (e.key === 'Escape') {
        if (document.querySelector(':popover-open')) return
        if (modal) show(false)
        else if (task) view('')
      }
      if (e.metaKey && e.key === 'n') {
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
  useEffect(() => {
    localStorage.theme = theme
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])
  const project = state.projects.find((p) => p.id === selected) || state.projects[0] || sample
  const demo = project.id === 'sample'
  const byProject = new Map<string, Task[]>()
  for (const t of demo ? [...demos, ...state.tasks] : state.tasks) {
    if (t.archived) continue
    const group = byProject.get(t.project)
    if (group) group.push(t)
    else byProject.set(t.project, [t])
  }
  const tasks = byProject.get(project.id) ?? []
  const chats = byProject.get('chat') ?? []
  const selectedTask = tasks.find((t) => t.id === task) ?? chats.find(t => t.id === task)
  const independent = selectedTask?.project === 'chat' || page === 'chat'
  function nav(p: string) {
    go(p)
    view('')
    setQuery('')
    setFilter('')
  }
  function choose(id: string) {
    select(id)
    localStorage.project = id
    nav('board')
  }
  async function add() {
    const id = await call('add')
    if (id) choose(id)
    return id
  }
  const pending = [...tasks, ...chats].filter((t) => lane(t.phase) === 0)
  const side = [
    ['chat', '新聊天', MessageSquare],
    ['sessions', '全部会话', Search],
    ['board', '任务看板', Columns3],
    ['inbox', '待处理', Inbox],
    ['schedules', '自动化', Clock3],
  ] as const
  const open = (t: Task) => {
    if (t.archived) {
      toast('请在「全部会话」的归档中恢复此会话。')
      return
    }
    if (t.project !== 'chat' && t.project !== project.id) choose(t.project)
    go(t.project === 'chat' ? 'sessions' : 'board')
    view(t.id)
  }
  const visibleProjects: State['projects'] = demo ? [sample] : state.projects
    .filter(p => !p.hidden).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
  const hiddenProjects = state.projects.filter(p => p.hidden)
  const sampleMark = demo && <span className="mini">示例项目</span>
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
              className={page === id && !task ? 'active' : ''}
              onClick={() => nav(id)}
            >
              <I />
              {label}
              {id === 'inbox' && pending.length > 0 && <em>{pending.length}</em>}
            </button>
          ))}
        </nav>
        <div className="sidetitle">
          项目
          <button title="打开项目" onClick={add}>
            <Plus size={16} />
          </button>
        </div>
        <nav className="projects">
          {visibleProjects.map((p) => (
            <SidebarProject
              key={p.id}
              project={p}
              active={!independent && p === project}
              tasks={byProject.get(p.id) ?? []}
              selectedTask={selectedTask}
              create={() => { choose(p.id); show(true) }}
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
          {chats.length > 0 && (
            <div>
              <span className="chatLabel">独立聊天</span>
              <SidebarSessions tasks={chats} current={selectedTask?.id} open={open} chat />
            </div>
          )}
        </nav>
        <div className="spacer" />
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
        <header className="drag">
          <button title="切换侧栏" className="collapse" onClick={() => fold(!small)}>
            <PanelLeft size={17} />
          </button>
          <span className="vert" />
          {independent ? <MessageSquare size={15} /> : <Folder size={15} />}
          <strong>{independent ? '独立聊天' : page === 'sessions' ? 'abf' : project.name}</strong>
          {!independent && page !== 'sessions' && sampleMark}
          <ChevronRight size={14} />
          <span>
            {selectedTask
              ? '任务会话'
              : page === 'settings'
                ? '设置'
                : side.find((x) => x[0] === page)?.[1]}
          </span>
          <div className="spacer" />
          <button
            className="theme"
            title="切换外观"
            onClick={() => mode(theme === 'light' ? 'dark' : 'light')}
          >
            {theme === 'light' ? <Moon size={17} /> : <Sun size={17} />}
          </button>
          <button className="primary" onClick={() => show(true)}>
            <Plus />
            新建任务<kbd>⌘ N</kbd>
          </button>
        </header>
        {!ready ? (
          <div className="empty">正在连接本地后台…</div>
        ) : selectedTask ? (
          <Detail
            t={selectedTask}
            key={selectedTask.id}
            open={open}
            back={() => nav(independent ? 'sessions' : 'board')}
            create={() => show(true)}
          />
        ) : page === 'chat' ? (
          <NewChat open={id => { go('sessions'); view(id) }} />
        ) : page === 'sessions' ? (
          <Sessions state={state} open={open} call={call} />
        ) : page === 'board' ? (
          <>
            {demo && (
              <div className="demo">
                <div className="demoicon">
                  <Layers3 size={18} />
                </div>
                <span>当前展示示例任务，打开本地项目即可开始协作。</span>
                <div className="spacer" />
                <button onClick={add}>
                  打开项目 <ArrowUpRight size={15} />
                </button>
              </div>
            )}
            <Board
              tasks={tasks}
              open={open}
              create={() => show(true)}
              {...{ filter, setFilter, query, setQuery }}
            />
          </>
        ) : page === 'schedules' ? (
          <Schedules state={state} call={call} open={open} />
        ) : page === 'inbox' ? (
          <div className="page">
            <h1>待处理</h1>
            <p>授权、计划和中断的任务会出现在这里。</p>
            {pending.map((t) => (
              <button className="initem" key={t.id} onClick={() => open(t)}>
                <AgentName id={t.agent} />
                <strong>{t.title}</strong>
                <span className="spacer" />
                <Tag t={t} />
                <ChevronRight size={15} />
              </button>
            ))}
            {!pending.length && <div className="blank">没有待处理任务</div>}
          </div>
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
            <div className="setup">
              <label className="inline"><input type="checkbox" checked={!!state.notifications}
                onChange={e => call('notifications', { enabled: e.target.checked })} />Mac 通知 · 任务完成、失败、待确认或需要授权</label>
            </div>
            <Mobile state={state} call={call} />
            {state.projects.some(p => p.id === project.id) && <Extensions key={project.id} project={project} call={call} />}
            <div className="setup">
              <h3>本地运行</h3>
              <p>关闭窗口后继续执行，按 ⌘ Q 退出时暂停任务。重新打开后在「待处理」中继续。</p>
              <p>聊天、任务与 Git 工作区保存在本机。模型服务会收到任务内容及执行所需的上下文。</p>
            </div>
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
      {modal && (
        <NewTask
          current={project.id}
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
createRoot(document.getElementById('root')!).render(<App />)
