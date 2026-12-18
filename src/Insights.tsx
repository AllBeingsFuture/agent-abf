import { ui } from './i18n'
import { drafts } from './prompts'
import { useEffect, useState } from 'react'
import { ChevronDown, Files, SquareTerminal } from 'lucide-react'
import type { Task } from '../desktop/shared'
import { taskStatus, type TaskStatus, type ChangeStats, type Insights } from '../desktop/taskStatus'
import './insights.css'

const empty: Insights = { stats: {}, overlaps: [], jobs: [], partial: false }

export function useBoardInsights(tasks: Task[], project?: string) {
  const active = tasks.length > 0
  const [data, setData] = useState({ project, value: empty })
  useEffect(() => {
    if (!active) return
    let closed = false
    let timer: number
    async function poll() {
      if (!document.hidden) {
        const value = await window.relay.call<Insights>('insights', { project })
          .catch(() => ({ ...empty, partial: true }))
        if (!closed) setData({ project, value })
      }
      if (!closed) timer = window.setTimeout(poll, 12000)
    }
    void poll()
    return () => { closed = true; window.clearTimeout(timer) }
  }, [project, active])
  const report = project === data.project ? data.value : empty
  const now = Date.now()
  const status = new Map(tasks.map(t => [t, taskStatus(t, report.stats[t.id], now)]))
  return { report, status: (t: Task) => status.get(t)! }
}

export function BoardOverview({ shown, tasks, status, report, open, names }: {
  shown: Task[]
  tasks: Task[]
  status: (t: Task) => TaskStatus
  report: Insights
  open: (t: Task) => void
  names?: Map<string, string>
}) {
  const [expanded, toggle] = useState('')
  const [stopped, setStopped] = useState<Set<string>>(new Set())
  const [error, setError] = useState('')
  const byId = new Map(tasks.map(t => [t.id, t]))
  const jobs = report.jobs.filter(j => byId.has(j.id) && !stopped.has(j.key))
  async function stop({ kind, id, key }: Insights['jobs'][number]) {
    setError('')
    try {
      await window.relay.call(kind, kind === 'terminal' ? { id, cmd: 'stop', key } : { id, action: 'stop', key })
      setStopped(prev => new Set(prev).add(key))
    } catch { setError(ui('停止失败，任务可能已更换，请稍后重试。')) }
  }
  const lookup = new Map(tasks.filter(t => t.phase !== 'done').map(t => [t.id, t]))
  const overlaps = report.overlaps.filter(item => item.ids.filter(id => lookup.has(id)).length > 1)
  const labels = shown.map(status)
  return <div className="boardOverview">
    <div className="boardCounts">
      <span>{ui('执行中')} <b>{labels.filter(s => s.lane === 1).length}</b></span>
      <span>{ui('需处理')} <b>{labels.filter(s => s.lane === 0).length}</b></span>
      <span>{ui('可合并')} <b>{labels.filter(s => s.ready).length}</b></span>
      <span>{ui('异常')} <b>{labels.filter(s => s.issue).length}</b></span>
      <span className="spacer" />
      {report.partial && <span title={ui('工作区不可用、超时或超出扫描上限，文件重叠结果可能不完整')}>{ui('部分统计不可用')}</span>}
      {!!jobs.length && <button className="jobCount" aria-expanded={expanded === 'jobs'}
        onClick={() => toggle(expanded === 'jobs' ? '' : 'jobs')}>
        <SquareTerminal size={14} />{ui('后台任务')} {jobs.length}<ChevronDown size={13} />
      </button>}
      {!!overlaps.length && <button aria-expanded={expanded === 'files'}
        onClick={() => toggle(expanded === 'files' ? '' : 'files')}>
        <Files size={14} />{overlaps.length} {ui('个文件有重叠改动')}<ChevronDown size={13} />
      </button>}
    </div>
    {expanded === 'jobs' && !!jobs.length && <div className="fileOverlaps">
      <p>{ui('仅列出由 abf 启动的终端和开发服务器。停止终端会中断其中的命令。')}</p>
      {error && <p role="alert">{error}</p>}
      {jobs.map(job => {
        const t = byId.get(job.id)!
        const name = job.kind === 'terminal' ? ui('终端') : ui('开发服务器')
        return <div key={job.key} className="overlapRow">
          <button onClick={() => open(t)} title={t.title}>{names?.get(t.project)} AG-{t.seq}</button>
          <code>{name} {job.kind === 'devserver' && (job.url ?? ui('启动中'))}</code>
          <button onClick={() => void stop(job)}>{ui('停止')}{name}</button>
        </div>
      })}
    </div>}
    {expanded === 'files' && !!overlaps.length && <div className="fileOverlaps">
      <p>{ui('以下任务修改了相同路径。合并前请检查差异，重叠改动可能不会产生冲突。')}</p>
      {overlaps.map(item => <div key={item.ids[0] + ':' + item.path} className="overlapRow">
        <code>{names && names.get(lookup.get(item.ids.find(id => lookup.has(id))!)!.project) + ' / '}{item.path}</code>
        {item.ids.map(id => {
          const t = lookup.get(id)
          return t && <button key={id} onClick={() => open(t)} title={t.title}>AG-{t.seq}</button>
        })}
        <Reminder path={item.path} tasks={item.ids.flatMap(id => lookup.get(id) ?? [])} />
      </div>)}
    </div>}
  </div>
}

function Reminder({ path, tasks }: { path: string; tasks: Task[] }) {
  const [target, select] = useState('')
  const [sending, setSending] = useState(false)
  const [message, setMessage] = useState('')
  const workers = tasks.filter(t => ['review', 'running', 'waiting'].includes(t.phase))
  if (!workers.length) return null
  const selected = workers.find(t => t.id === target)
  const text = tasks.map(t => 'AG-' + t.seq).join(', ') +
    drafts.overlap +
    JSON.stringify(path)
  async function send(t: Task) {
    setSending(true)
    try {
      await window.relay.call('send', { id: t.id, text })
      setMessage(ui('已提交给 AG-') + t.seq)
      select('')
    } catch { setMessage(ui('发送失败，请检查任务状态。')) }
    finally { setSending(false) }
  }
  return <>
    {message && <span role="status">{message}</span>}
    <select aria-label={ui('提醒执行者 ') + path} value={selected?.id ?? ''} disabled={sending}
      onChange={e => { select(e.target.value); setMessage('') }}>
      <option value="">{ui('提醒执行者…')}</option>
      {workers.map(t => <option key={t.id} value={t.id}>AG-{t.seq}</option>)}
    </select>
    {selected && <div className="overlapConfirm">
      <span>{text}</span>
      <button disabled={sending} onClick={() => select('')}>{ui('取消')}</button>
      <button disabled={sending} onClick={() => void send(selected)}>
        {selected.phase === 'review' ? ui('发送给') : ui('排队发送给')} AG-{selected.seq}
      </button>
    </div>}
  </>
}

function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return s + ui(' 秒')
  if (s < 3600) return Math.floor(s / 60) + ui(' 分')
  return Math.floor(s / 3600) + ui(' 小时 ') + Math.floor(s % 3600 / 60) + ui(' 分')
}

function Runtime({ t }: { t: Task }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const started = t.startedAt ?? t.updated
  const activity = now - (t.lastActivity ?? started)
  const tool = t.messages.slice(-12).findLast(m => m.role === 'tool' && m.text.endsWith(' · 执行中'))
  const command = t.testRun?.status === 'running' ? t.workflow?.testCommand : tool?.text.slice(0, -6)
  const current = t.progress?.find(step => step.status === 'in_progress')
  return <>
    {current && <code title={current.content}>{t.progress?.filter(s => s.status === 'completed').length}/{t.progress?.length} · {current.content}</code>}
    {command && <code title={command}>{command}</code>}
    <span title={ui('最近一次 Agent 活动超出 5 分钟时会提示疑似卡住')}>
      {ui('运行')} {duration(now - started)} · {activity < 2000 ? ui('刚刚活跃') : duration(activity) + ui('前活跃')}
    </span>
  </>
}

export function CardInsights({ t, stats }: { t: Task; stats?: ChangeStats }) {
  if (t.phase === 'done' || (t.phase !== 'running' && !stats?.files)) return null
  return <div className="cardInsights">
    {t.phase === 'running' && <Runtime t={t} />}
    {!!stats?.files && <div title={ui('相对任务起点，增删行仅计已跟踪文件。未跟踪 ') + stats.untracked + ui(' 个')}>
      {stats.files} {ui('个文件')} <b>+{stats.added}</b> <b>−{stats.removed}</b>
      {!!stats.untracked && ui(' · 新增 ') + stats.untracked}
    </div>}
  </div>
}
