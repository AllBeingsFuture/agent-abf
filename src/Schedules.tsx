import { isWindows, metaGap } from './platform'
import { drafts, reportPrompt } from './prompts'
import { useState } from 'react'
import { CalendarClock, Plus, GitPullRequest, CircleDot, FileText, Play } from 'lucide-react'
import { phases, type State, type Task } from '../desktop/shared'
import type { Schedule } from '../desktop/schedules'
import { localZone, nextRun } from '../desktop/scheduleTime'
import { disconnectedMagpie } from './Channels'
import './schedules.css'

type Props = {
  state: State
  call: (op: string, data: object) => Promise<unknown>
  open?: (task: Task) => void
}
type Draft = Pick<Schedule, 'project' | 'agent' | 'channel' | 'day' | 'weekdays' | 'time' | 'title' | 'text' |
  'fixedZone' | 'zone' | 'continueLast' | 'readOnly'> & { id?: string }
const days = ['工作日', '每天', '每周日', '每周一', '每周二', '每周三', '每周四', '每周五', '每周六']
const week = [1, 2, 3, 4, 5, 6, 0]
const frequency = (item: Schedule) => item.day === -3 ?
  '每周' + week.filter(n => item.weekdays?.includes(n)).map(n => '日一二三四五六'[n]).join('、') : days[item.day + 2]
const when = (at: number) => new Date(at).toLocaleString('zh-CN', {dateStyle: 'short', timeStyle: 'short'})
const zones = [...new Set(['UTC', localZone(), ...Intl.supportedValuesOf('timeZone')])]
const templates = [
  { title: '待我审查的 PR', day: -2, time: '09:00', icon: GitPullRequest,
    goal: drafts.reviewQueue },
  { title: '每日 Issue 分类', day: -1, time: '09:15', icon: CircleDot,
    goal: drafts.triage },
  { title: '每周发布说明', day: 5, time: '16:00', icon: FileText,
    goal: drafts.release },
]
function upcoming(draft: Draft) {
  if (!draft.time) return '请选择时间'
  if (draft.day === -3 && !draft.weekdays?.length) return '请至少选择一天'
  const next = nextRun({ ...draft, zone: draft.fixedZone ? draft.zone : localZone() }, Date.now())
  return '下次预计 ' + when(next) + (isWindows ? '（本地时间）' : '（Mac 本地时间）')
}

export function Schedules({ state, call, open }: Props) {
  const projects = state.projects.filter(p => p.id !== 'sample' && !p.removed)
  const [draft, setDraft] = useState<Draft>()
  const [deleting, setDeleting] = useState('')
  const [run, setRun] = useState('')
  const [busy, setBusy] = useState(false)
  const schedules = state.schedules ?? []
  const current = projects.find(p => p.id === draft?.project)
  const original = draft?.id && schedules.find(s => s.id === draft.id)
  const pinned = original && original.agent === 'codex' && original.agent === draft?.agent &&
    original.project === draft.project && original.channel !== 'magpie' && original.channel
  const magpie = state.codexChannels?.find(c => c.id === 'magpie')
  const channelName = (id: string) => state.codexChannels?.find(c => c.id === id)?.name ??
    (id === 'magpie' ? disconnectedMagpie.name : '渠道已删除，请重选')
  function start(item?: Schedule, template?: typeof templates[number]) {
    const selected = projects.find(p => p.id === localStorage.project) ?? projects[0]
    setDeleting('')
    setRun('')
    setDraft({
      id: item?.id, title: item?.title ?? template?.title ?? '', text: item?.text ?? (template ? reportPrompt(template.goal) : ''),
      project: item?.project ?? selected.id,
      agent: item ? state.agents.find(a => a.id === item.agent)?.id ?? '' : state.agents[0]?.id,
      channel: item?.channel ?? '',
      time: item?.time ?? template?.time ?? '09:00', day: item?.day ?? template?.day ?? -1,
      weekdays: item?.weekdays ?? [1, 3, 5],
      zone: item?.zone ?? localZone(), fixedZone: item?.fixedZone ?? false,
      continueLast: item?.continueLast ?? false, readOnly: item?.readOnly ?? !!template,
    })
    document.querySelector('.schedules')?.scrollTo(0, 0)
  }
  async function change(action: string, data: object) {
    if (busy) return
    setBusy(true)
    try {
      if (await call('schedule', {action, ...data}) !== null) {
        setDeleting('')
        setRun('')
        setDraft(undefined)
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="page schedules">
      <div className="row">
        <h1>自动化</h1>
        <span className="spacer" />
        {!draft && <button className="primary" disabled={busy || !projects.length} onClick={() => start()}>
          <Plus size={16} />新建定时任务
        </button>}
      </div>
      <p>请保持 abf 运行和电脑唤醒。错过的任务不会补跑，上次任务仍在执行时会跳过本次。上次执行已中断时会新建会话。</p>
      {!draft && projects.length > 0 && <div className="scheduleStarters">
        {templates.map(t => <button key={t.title} disabled={busy} onClick={() => start(undefined, t)}>
          <t.icon size={16} /><strong>{t.title}</strong><span>{days[t.day + 2]} {t.time} · 使用模板</span>
        </button>)}
      </div>}
      {draft && <form className="setup form" onSubmit={e => { e.preventDefault(); void change('save', draft) }}>
        <label>名称
          <input required autoFocus maxLength={100} placeholder="例如，每日项目检查" value={draft.title}
            onChange={e => setDraft({...draft, title: e.target.value})} />
        </label>
        <div className="scheduleFields">
          <label>项目
            <select required value={draft.project} onChange={e => setDraft({...draft, project: e.target.value, channel: ''})}>
              {!current && <option value="">请选择项目</option>}
              {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>执行 Agent
            <select required value={draft.agent} onChange={e => setDraft({...draft, agent: e.target.value, channel: ''})}>
              {!draft.agent && <option value="">请重新选择 Agent</option>}
              {state.agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <label>重复
            <select value={draft.day} onChange={e => setDraft({...draft, day: Number(e.target.value)})}>
              {days.map((label, i) => <option key={label} value={i-2}>{label}</option>)}
              <option value={-3}>自选星期</option>
            </select>
          </label>
          <label>时间
            <input type="time" required value={draft.time} onChange={e => setDraft({...draft, time: e.target.value})} />
          </label>
        </div>
        {(draft.agent === 'codex' || draft.agent === 'claude') && <label>执行渠道
          <select value={draft.channel} onChange={e => setDraft({ ...draft, channel: e.target.value })}>
            <option value="">{draft.agent === 'codex' ? 'Codex' : 'Claude'} 默认配置</option>
            <option value="magpie">{magpie?.name ?? disconnectedMagpie.name}</option>
            {pinned && <option value={pinned}>{channelName(pinned)}</option>}
          </select>
        </label>}
        {draft.channel === 'magpie' && <span className="hint" role="status">
          {!magpie && disconnectedMagpie.hint}网关未连接时会跳过本次执行，不会切换到其他渠道。
          {draft.agent === 'claude' && 'Claude 使用隔离配置，不会自动加载 CLAUDE.md 或额外的 MCP 服务。'}
        </span>}
        {draft.day === -3 && <div role="group" aria-label="选择执行日期" className="scheduleWeek">
          {week.map(n => {
            const picked = draft.weekdays?.includes(n) ?? false
            return <button key={n} type="button" aria-pressed={picked} onClick={() => setDraft({ ...draft,
              weekdays: picked ? draft.weekdays?.filter(d => d !== n) : [...draft.weekdays ?? [], n] })}>
              周{'日一二三四五六'[n]}
            </button>
          })}
        </div>}
        <div className="scheduleOptions">
          <label>时区
            <select aria-label="时区" value={draft.fixedZone ? draft.zone : ''} onChange={e =>
              setDraft({ ...draft, zone: e.target.value || localZone(), fixedZone: !!e.target.value })}>
              <option value="">{isWindows ? '跟随系统' : '跟随 Mac'}{metaGap}{localZone()}</option>
              {[...new Set([...zones, draft.zone])].map(zone => <option key={zone}>{zone}</option>)}
            </select>
          </label>
          <label>每次执行
            <select aria-label="每次执行" value={draft.continueLast ? 'continue' : 'new'} onChange={e =>
              setDraft({ ...draft, continueLast: e.target.value === 'continue' })}>
              <option value="new">新建独立会话</option>
              <option value="continue">沿用上次会话</option>
            </select>
          </label>
        </div>
        <span className="hint">{upcoming(draft)}{draft.continueLast && '。沿用原工作区，若已归档或配置不兼容则新建。'}</span>
        <label>执行指令
          <textarea required value={draft.text} onChange={e => setDraft({...draft, text: e.target.value})} />
        </label>
        <label className="inline"><input type="checkbox" checked={!!draft.readOnly}
          onChange={e => setDraft({ ...draft, readOnly: e.target.checked })}/>报告模式 · 只读分析</label>
        <div className="hint">
          {draft.readOnly && (draft.agent === 'codex' ? 'Codex 使用只读模式。' : '优先使用只读或规划模式，实际权限由适配器控制。')}
          任务会自动调用所选 Agent，可能消耗额度。{current && !current.base && '此项目没有 Git 隔离，Agent 可直接修改本地文件。'}
        </div>
        <div className="row">
          <span className="spacer" />
          <button type="button" className="secondary" disabled={busy} onClick={() => setDraft(undefined)}>取消</button>
          <button className="primary" disabled={busy || !draft.title.trim() || !draft.text.trim() ||
            (draft.day === -3 && !draft.weekdays?.length)}>{draft.id ? '保存修改' : '创建并启用'}</button>
        </div>
      </form>}
      {!draft && !schedules.length && <div className="setup">
        <div className="row"><CalendarClock size={18} /><strong>还没有定时任务</strong></div>
        <p>{projects.length ? '可以定期运行测试、检查项目或生成周报。' : '请先在侧栏打开一个本地项目。'}</p>
      </div>}
      {schedules.map(item => {
        const last = state.tasks.find(t => t.id === item.lastTask)
        const agent = state.agents.find(a => a.id === item.agent)
        const active = last && !last.archived && (!['done', 'review', 'failed', 'paused'].includes(last.phase) || !!last.teamInbox?.length)
        return (
        <section className="setup" key={item.id}>
          <div className="row scheduleHeader">
            <strong className="scheduleTitle">{item.title}</strong>
            {!draft && <>
              <button className="secondary" disabled={busy || active || !agent} onClick={() => { setRun(item.id); setDeleting('') }}>
                <Play size={13}/>{active ? '等待上次结束' : '立即运行'}
              </button>
              <button className="secondary" disabled={busy || !agent} onClick={() => change('toggle', {id:item.id})}>{item.enabled ? '暂停' : '启用'}</button>
              <button className="secondary" disabled={busy} onClick={() => start(item)}>编辑</button>
              <button disabled={busy} onClick={() => { setDeleting(item.id); setRun('') }}>删除</button>
            </>}
          </div>
          <p>{state.projects.find(p => p.id === item.project)?.name ?? '项目不可用'}{metaGap}{agent?.name ?? '请编辑日程并重新选择 Agent'}
            {item.channel && metaGap + channelName(item.channel)}{metaGap}{frequency(item)} {item.time} {item.fixedZone ? item.zone : '本地时间'}
            {item.continueLast && metaGap + '沿用会话'}{item.readOnly && metaGap + '报告模式'}{metaGap}{item.enabled ? '本地下次 ' + when(item.next) : '已暂停'}</p>
          {run === item.id && <div className="row scheduleConfirm">
            <span className="spacer">运行一次可能消耗额度，原定时设置保持不变。</span>
            <button disabled={busy} onClick={() => setRun('')}>取消</button>
            <button className="primary" disabled={busy} onClick={() => change('run', {id:item.id})}>确认运行</button>
          </div>}
          {deleting === item.id && <div className="row">
            删除定时设置和执行记录？已创建的会话会保留。
            <button className="secondary" disabled={busy} onClick={() => setDeleting('')}>取消</button>
            <button className="secondary" disabled={busy} onClick={() => change('delete', {id:item.id})}>确认删除</button>
          </div>}
          {!!item.history.length && <details>
            <summary>执行记录{metaGap}{item.history.length}</summary>
            {item.history.map((run, index) => {
              const task = state.tasks.find(t => t.id === run.task)
              return <div key={run.at + '-' + index} className="row muted">
                {when(run.at)} {run.manual && '手动'} {run.continued && '续接'}
                {task ? <button disabled={!open || !!task.archived} onClick={() => open?.(task)}>AG-{task.seq}{metaGap}{phases[run.phase ?? task.phase]}</button> : run.note ?? '会话已删除'}
              </div>
            })}
          </details>}
        </section>
      )})}
    </div>
  )
}
