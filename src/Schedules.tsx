import { useState } from 'react'
import { CalendarClock, Plus } from 'lucide-react'
import { phases, type State, type Task } from '../desktop/shared'
import type { Schedule } from '../desktop/schedules'
import './schedules.css'

type Props = {
  state: State
  call: (op: string, data: object) => Promise<unknown>
  open?: (task: Task) => void
}
type Draft = Pick<Schedule, 'project' | 'agent' | 'day' | 'time' | 'title' | 'text'> & { id?: string }
const days = ['工作日', '每天', '每周日', '每周一', '每周二', '每周三', '每周四', '每周五', '每周六']
const when = (at: number) => new Date(at).toLocaleString('zh-CN', {dateStyle: 'short', timeStyle: 'short'})

export function Schedules({ state, call, open }: Props) {
  const projects = state.projects.filter(p => p.id !== 'sample')
  const [draft, setDraft] = useState<Draft>()
  const [deleting, setDeleting] = useState('')
  const [busy, setBusy] = useState(false)
  const schedules = state.schedules ?? []
  const current = projects.find(p => p.id === draft?.project)
  function start(item?: Schedule) {
    const selected = projects.find(p => p.id === localStorage.project) ?? projects[0]
    setDeleting('')
    setDraft({
      id: item?.id, title: item?.title ?? '', text: item?.text ?? '',
      project: item?.project ?? selected.id,
      agent: item?.agent ?? selected.workflow?.executor ?? state.agents[0]?.id, time: item?.time ?? '09:00', day: item?.day ?? -1,
    })
    document.querySelector('.schedules')?.scrollTo(0, 0)
  }
  async function change(action: string, data: object) {
    if (busy) return
    setBusy(true)
    try {
      if (await call('schedule', {action, ...data}) !== null) {
        setDeleting('')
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
      <p>使用 Mac 本地时间。请保持 abf 运行和电脑唤醒。错过的任务不会补跑，上次任务仍在执行或暂停时会跳过本次。</p>
      {draft && <form className="setup form" onSubmit={e => { e.preventDefault(); void change('save', draft) }}>
        <label>名称
          <input required autoFocus maxLength={100} placeholder="例如，每日项目检查" value={draft.title}
            onChange={e => setDraft({...draft, title: e.target.value})} />
        </label>
        <div className="scheduleFields">
          <label>项目
            <select required value={draft.project} onChange={e => setDraft({...draft, project: e.target.value})}>
              {!current && <option value="">请选择项目</option>}
              {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>执行 Agent
            <select required value={draft.agent} onChange={e => setDraft({...draft, agent: e.target.value})}>
              {!state.agents.some(a => a.id === draft.agent) && <option value="">请选择 Agent</option>}
              {state.agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          <label>重复
            <select value={draft.day} onChange={e => setDraft({...draft, day: Number(e.target.value)})}>
              {days.map((label, i) => <option key={label} value={i-2}>{label}</option>)}
            </select>
          </label>
          <label>时间
            <input type="time" required value={draft.time} onChange={e => setDraft({...draft, time: e.target.value})} />
          </label>
        </div>
        <label>执行指令
          <textarea required value={draft.text} onChange={e => setDraft({...draft, text: e.target.value})} />
        </label>
        <div className="hint">任务会自动调用所选 Agent，可能消耗额度。{current && !current.base && '此项目没有 Git 隔离，Agent 可直接修改本地文件。'}</div>
        <div className="row">
          <span className="spacer" />
          <button type="button" className="secondary" disabled={busy} onClick={() => setDraft(undefined)}>取消</button>
          <button className="primary" disabled={busy || !draft.title.trim() || !draft.text.trim()}>{draft.id ? '保存修改' : '创建并启用'}</button>
        </div>
      </form>}
      {!draft && !schedules.length && <div className="setup">
        <div className="row"><CalendarClock size={18} /><strong>还没有定时任务</strong></div>
        <p>{projects.length ? '可以定期运行测试、检查项目或生成周报。' : '请先在侧栏打开一个本地项目。'}</p>
      </div>}
      {schedules.map(item => (
        <section className="setup" key={item.id}>
          <div className="row">
            <strong className="scheduleTitle">{item.title}</strong>
            {!draft && <>
              <button className="secondary" disabled={busy} onClick={() => change('toggle', {id:item.id})}>{item.enabled ? '暂停' : '启用'}</button>
              <button className="secondary" disabled={busy} onClick={() => start(item)}>编辑</button>
              <button disabled={busy} onClick={() => setDeleting(item.id)}>删除</button>
            </>}
          </div>
          <p>{projects.find(p => p.id === item.project)?.name ?? '项目不可用'} · {state.agents.find(a => a.id === item.agent)?.name ?? 'Agent 不可用'} · {days[item.day + 2]} {item.time} · {item.enabled ? '下次 ' + when(item.next) : '已暂停'}</p>
          {deleting === item.id && <div className="row">
            删除定时设置和执行记录？已创建的会话会保留。
            <button className="secondary" disabled={busy} onClick={() => setDeleting('')}>取消</button>
            <button className="secondary" disabled={busy} onClick={() => change('delete', {id:item.id})}>确认删除</button>
          </div>}
          {!!item.history.length && <details>
            <summary>执行记录 · {item.history.length}</summary>
            {item.history.map(run => {
              const task = state.tasks.find(t => t.id === run.task)
              return <div key={run.at} className="row muted">
                {when(run.at)}
                {task ? <button disabled={!open} onClick={() => open?.(task)}>AG-{task.seq} · {phases[task.phase]}</button> : run.note ?? '会话已删除'}
              </div>
            })}
          </details>}
        </section>
      ))}
    </div>
  )
}
