import { ui, uiLabel, locale } from './i18n'
import { useState } from 'react'
import { ChevronRight, Plus } from 'lucide-react'
import { phases, type State, type Task } from '../desktop/shared'
import './team.css'

export function Team({ t, state, open, call }: {
  t: Task
  state: State
  open: (t: Task) => void
  call: (op: string, d: any) => Promise<any>
}) {
  const [adding, setAdding] = useState(false)
  const [brief, setBrief] = useState('')
  const [agent, choose] = useState(t.workflow?.executor || t.agent)
  const [saving, save] = useState(false)
  const lead = t.parent ? state.tasks.find(c => c.id === t.parent) : t
  if (!lead || lead.role !== 'lead') return null
  if (t.parent) return <button className="teamBack" onClick={() => open(lead)}>
    {ui('返回主对话 ·')} {lead.title}<ChevronRight size={14}/></button>
  const group = state.tasks.filter(c => c.parent === lead.id && !c.archived).reverse()
  if (!group.length) return null
  const log = lead.teamLog || []
  const finished = group.filter(c => ['done','review'].includes(c.phase)).length
  const canAdd = !lead.summary && (lead.phase === 'team' || lead.coordinating) && group.length < 6
  async function add() {
    if (saving || !brief.trim()) return
    save(true)
    if (await call('teamAdd', { id: t.id, agent, text: brief })) {
      setBrief('')
      setAdding(false)
    }
    save(false)
  }
  return <details className="teamPanel" open>
    <summary>{ui('协作团队 ·')} {finished}/{group.length} {ui('已返回')}　{log.length} {ui('条消息')}</summary>
    {group.map(c => <div className="teamMember" key={c.id}>
      <button onClick={() => open(c)} title={c.title}>
        <small>AG-{c.seq}</small><strong>{c.title}</strong>
        <span>{state.agents.find(a => a.id === c.agent)?.name}</span>
        <span>{uiLabel(phases[c.phase])}{c.followups?.length ? ' · +' + c.followups.length : ''}</span>
      </button>
      {['queued','running','waiting'].includes(c.phase) &&
        <button onClick={() => call('stop',{id:c.id})}>{ui('暂停')}</button>}
      {['paused','failed'].includes(c.phase) &&
        <button onClick={() => call('resume',{id:c.id})}>{ui('继续')}</button>}
    </div>)}
    {canAdd && <button className="teamAdd" onClick={() => setAdding(!adding)}>
      <Plus size={14}/>{adding ? ui('取消添加') : ui('添加成员')}</button>}
    {canAdd && adding && <div className="teamForm">
      <select aria-label={ui('新成员')} value={agent} onChange={e => choose(e.target.value)}>
        {state.agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
      <input autoFocus placeholder={ui('分配一个新任务…')} maxLength={24000} value={brief} onChange={e=>setBrief(e.target.value)}/>
      <button disabled={!brief.trim() || saving} onClick={add}>{ui('分派')}</button>
    </div>}
    {!!log.length && <details><summary>{ui('协作消息 ·')} {log.length}/24</summary>
      {log.map(m => <div className="teamEntry" key={m.key}>
        <small>AG-{m.from} → AG-{m.to}　{new Date(m.time).toLocaleTimeString(locale())}　{({queued:ui('排队中'),sent:ui('已转交'),cancelled:ui('已取消')})[m.status]}</small>
        <div>{m.text}</div>
      </div>)}
    </details>}
  </details>
}
