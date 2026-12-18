import { ui, uiLabel, locale } from './i18n'
import { useState } from 'react'
import { Bell, CheckCheck, ChevronRight, CircleCheck, CircleDot, Inbox, X } from 'lucide-react'
import type { State, Task } from '../desktop/shared'
import { taskStatus } from '../desktop/taskStatus'
import './inbox.css'

type Props = {
  state: State
  pending: Task[]
  history: boolean
  toggle: (history: boolean) => void
  open: (task: Task) => void
  call: (op: string, data: object) => Promise<unknown>
}
export function InboxPage({ state, pending, history, toggle, open, call }: Props) {
  const date = new Intl.DateTimeFormat(locale(), {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  })
  const [project, select] = useState('')
  const [onlyUnread, setUnread] = useState(false)
  const tasks = new Map(state.tasks.map(t => [t.id, t]))
  const agents = new Map(state.agents.map(a => [a.id, a.name]))
  const names = new Map(state.projects.filter(p => !p.removed).map(p => [p.id, p.name]))
  names.set('chat', ui('独立聊天'))
  const scope = names.has(project) ? project : ''
  const active = pending.filter(t => !scope || t.project === scope).sort((a, b) =>
    Number(b.phase === 'waiting') - Number(a.phase === 'waiting') || b.updated - a.updated)
  const items = (state.notices ?? []).flatMap(n => {
    const task = tasks.get(n.task)
    if (!task || task.archived || task.folded || !names.has(task.project) || (scope && task.project !== scope)) return []
    return [{ n, task }]
  })
  const unread = items.filter(({ n }) => !n.read)
  const edit = (action: string, ids: string[]) => call('notices', { action, ids })
  const rows = onlyUnread ? unread : items
  const info = (t: Task) => <small>{names.get(t.project)} · AG-{t.seq} · {agents.get(t.agent)}</small>
  return <div className="page inboxPage">
    <div className="row">
      <h1 className="spacer">{history ? ui('通知中心') : ui('待处理')}</h1>
      <select value={scope} aria-label={ui('收件箱范围')} onChange={e => select(e.target.value)}>
        <option value="">{ui('全部项目和聊天')}</option>
        {[...names].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </div>
    <div className="tabs">
      <button className={!history ? 'active' : ''} onClick={() => toggle(false)}>
        <Inbox />{ui('待处理')} {active.length}
      </button>
      <button className={history ? 'active' : ''} onClick={() => toggle(true)}>
        <Bell />{ui('通知记录')} {unread.length > 0 && <b>{unread.length}</b>}
      </button>
      <span className="spacer" />
      {history && <>
        <label className="inline"><input type="checkbox" checked={onlyUnread}
          onChange={e => setUnread(e.target.checked)} />{ui('仅未读')}</label>
        <button disabled={!unread.length} onClick={() => edit('read', unread.map(({ n }) => n.id))}>
          <CheckCheck />{ui('全部已读')}
        </button>
      </>}
    </div>
    {history ? <>
      <p>{ui('保留最近 250 条本地提醒。记录反映当时的状态，请打开任务查看最新进展。')}</p>
      {rows.map(({ n, task }) => <div className={'inboxRow ' + (n.read ? '' : 'unread')} key={n.id}>
        <button className="inboxTarget" onClick={() => open(task)}>
          <span className={'noticeStatus ' + n.kind}>{uiLabel(n.label)}{n.pr && ' · #' + n.pr}</span>
          <span><strong>{task.title}</strong>{info(task)}</span>
          <time title={new Date(n.at).toLocaleString(locale())}>{date.format(n.at)}</time>
        </button>
        {!n.read && <button title={ui('标为已读')} onClick={() => edit('read', [n.id])}><CircleCheck size={15} /></button>}
        <button title={ui('移除此条通知')} onClick={() => edit('dismiss', [n.id])}><X size={15} /></button>
      </div>)}
      {!rows.length && <div className="blank">{onlyUnread ? ui('没有未读通知') : ui('暂无通知记录')}</div>}
    </> : <>
      <p>{ui('等待回答或授权的任务优先显示。这里也会列出暂停、计划确认、超时和审查中发现的问题。')}</p>
      {active.map(t => <div className="inboxRow" key={t.id}>
        <button className="inboxTarget" onClick={() => open(t)}>
          <span className="noticeStatus attention"><CircleDot size={13} />{uiLabel(taskStatus(t).label)}</span>
          <span><strong>{t.title}</strong>{info(t)}</span>
          <time>{date.format(t.updated)}</time>
          <ChevronRight size={15} />
        </button>
      </div>)}
      {!active.length && <div className="blank">{ui('没有待处理任务')}</div>}
    </>}
  </div>
}
