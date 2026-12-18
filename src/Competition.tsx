import { ui, uiLabel } from './i18n'
import { briefs } from './prompts'
import { useState } from 'react'
import { Check, Plus, Trash2, X } from 'lucide-react'
import { phases, type Agent, type Contender, type PlanStep, type State, type Task } from '../desktop/shared'
import './competition.css'

const presets: Record<string, [string, string][]> = {
  全栈开发: [
    ['架构师', briefs.architecture],
    ['前端', briefs.frontend],
    ['后端', briefs.backend],
    ['测试', briefs.integration],
  ],
  UI优化: [
    ['设计师', briefs.design],
    ['前端', briefs.ui],
    ['视觉审查', briefs.visual],
  ],
  Bug修复: [
    ['问题排查', briefs.diagnosis],
    ['修复', briefs.fix],
    ['回归测试', briefs.regression],
  ],
  代码重构: [
    ['分析', briefs.analysis],
    ['重构', briefs.refactor],
    ['独立审查', briefs.independent],
  ],
}

type Template = { name: string; steps: PlanStep[] }
export function TeamTemplates({ project, agents, executor, steps, update }: {
  project: string; agents: Agent[]; executor: string; steps?: PlanStep[]
  update: (steps?: PlanStep[]) => void
}) {
  const key = 'abf.teams.' + project
  const [saved, setSaved] = useState<Template[]>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(key) || '[]')
      return Array.isArray(value) ? value.filter(item => item?.name && Array.isArray(item.steps)) : []
    } catch { return [] }
  })
  const [choice, choose] = useState('')
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  function save(next: Template[]) {
    try {
      localStorage.setItem(key, JSON.stringify(next))
      setSaved(next)
      return true
    } catch {
      setNote(ui('本地存储不可用，无法保存模板。'))
      return false
    }
  }
  function select(value: string) {
    choose(value)
    setName('')
    setNote('')
    const item = saved.find(item => 'saved-' + item.name === value)
    if (item) {
      update(item.steps.map(s => agents.some(a => a.id === s.agent) ? s : { ...s, agent: '' }))
      return
    }
    update(presets[value]?.map(([title, brief]) => ({ title: uiLabel(title), brief, agent: executor })))
  }
  function edit(index: number, patch: Partial<PlanStep>) {
    update(steps?.map((s, i) => i === index ? { ...s, ...patch } : s))
  }
  return <div className="teamTemplates">
    <label className="inline">{ui('团队模板')}
      <select aria-label={ui('团队模板')} value={steps ? choice : ''} onChange={e => select(e.target.value)}>
        <option value="">{ui('由规划 AI 拆分')}</option>
        {Object.keys(presets).map(v => <option key={v} value={v}>{uiLabel(v)}</option>)}
        {saved.map(item => <option key={item.name} value={'saved-' + item.name}>{ui('我的 ·')} {item.name}</option>)}
      </select>
    </label>
    {steps && <>
      <div className="hint">{ui('按角色直接并行分派，每位成员都将收到原始需求和附图。')}</div>
      {steps.map((s, i) => <div className="templateStep" key={i}>
        <input aria-label={ui('角色 ') + (i + 1)} maxLength={50} value={s.title} placeholder={ui('角色')}
          onChange={e => edit(i, { title: e.target.value })} />
        <textarea aria-label={ui('职责 ') + (i + 1)} maxLength={2000} rows={1} value={s.brief}
          onChange={e => edit(i, { brief: e.target.value })} placeholder={ui('职责')} />
        <select aria-label={ui('执行者 ') + (i + 1)} value={s.agent} onChange={e => edit(i, { agent: e.target.value })}>
          {!s.agent && <option value="">{ui('重新选择')}</option>}
          {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <button disabled={steps.length === 1} onClick={() => update(steps.filter((_, j) => i !== j))}
          title={ui('删除角色')}><X size={15}/></button>
      </div>)}
      <div className="row">
        <button disabled={steps.length >= 6} onClick={() => update([...steps, { title: '', brief: '', agent: executor }])}>
          <Plus size={14}/>{ui('添加角色')}
        </button>
        <input aria-label={ui('新模板名称')} placeholder={ui('新模板名称')} maxLength={32}
          value={name} onChange={e => { setName(e.target.value); setNote('') }} />
        <button disabled={!name.trim() || steps.some(s => !s.agent || !s.title.trim() || !s.brief.trim())}
          onClick={() => {
            const value = name.trim()
            if (saved.some(item => item.name === value)) return setNote(ui('模板名称已使用，请换个名称。'))
            if (save([...saved, { name: value, steps }])) {
              choose('saved-' + value)
              setNote(ui('已保存到本机的当前项目。'))
              setName('')
            }
          }}>{ui('保存模板')}</button>
        {choice.startsWith('saved-') && <button title={ui('删除当前模板')} onClick={() => {
          if (window.confirm(ui('删除已保存的团队模板「') + choice.slice(6) + ui('」？')) &&
              save(saved.filter(item => item.name !== choice.slice(6)))) select('')
        }}><Trash2 size={15}/></button>}
      </div>
    </>}
    {note && <div role="status">{note}</div>}
  </div>
}

export function Contestants({ agents, entries, update }: {
  agents: Agent[]; entries: Contender[]; update: (items: Contender[]) => void
}) {
  function edit(index: number, value: Contender) {
    update(entries.map((item, i) => i === index ? value : item))
  }
  return <div className="teamTemplates">
    <div className="row">
      <strong>{ui('独立方案')}</strong><span className="spacer"/>
      <button disabled={entries.length >= 6} onClick={() => {
        const next = agents.find(a => !entries.some(e => a.id === e.agent)) || agents[0]
        update([...entries, { agent: next.id }])
      }}><Plus size={14}/>{ui('添加方案')}</button>
    </div>
    {entries.map((c, i) => <div className="raceStep" key={i}>
      <b>{String.fromCharCode(65 + i)}</b>
      <select value={c.agent} aria-label={ui('方案执行者 ') + (i + 1)}
        onChange={e => edit(i, { agent: e.target.value })}>
        {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
      <input aria-label={ui('方案模型 ') + (i + 1)} placeholder={ui('模型 ID · 默认模型')} value={c.model ?? ''} maxLength={512}
        onChange={e => edit(i, { ...c, model: e.target.value })} />
      <button title={ui('移除方案')} disabled={entries.length <= 2}
        onClick={() => update(entries.filter((_, k) => i !== k))}><X size={15}/></button>
    </div>)}
    <div className="hint">{ui('各方案从同一提交独立执行，评审将收到代码差异和报告。同一执行者需填写不同模型 ID。每个方案和评审都可能产生费用。')}</div>
  </div>
}

export function Competition({ t, state, open, call }: {
  t: Task; state: State; open: (task: Task) => void; call: (op: string, d: any) => Promise<any>
}) {
  const group = state.tasks.filter(c => c.parent === t.id && !c.archived).reverse()
  const ready = t.summary && ['done', 'failed', 'paused'].includes(t.phase)
  return <details open className="teamPanel raceResults">
    <summary>{ui('多模型竞技 ·')} {group.filter(c => ['done','review'].includes(c.phase)).length}/{group.length} {ui('已返回')}</summary>
    {group.map(c => {
      const chosen = t.competition?.winner === c.id
      return <div key={c.id} className="teamMember">
        <button onClick={() => open(c)} title={ui('打开 ') + c.title}>
          <small>AG-{c.seq}</small>
          <strong>{c.title} · {state.agents.find(a => a.id === c.agent)?.name} {c.model}</strong>
          <span>{uiLabel(phases[c.phase])}</span>
        </button>
        {['failed','paused'].includes(c.phase) ?
          <button onClick={() => call('resume', { id: c.id })}>{ui('继续')}</button> :
          ['review','done'].includes(c.phase) ?
          <button disabled={!ready || chosen} className={chosen ? 'chosen' : 'teamAdd'}
            onClick={() => call('competitionWinner', { id: t.id, winner: c.id })}>
            {chosen ? <><Check size={13}/>{ui('已选定')}</> : ui('选定')}
          </button> :
          <button onClick={() => call('stop', { id: c.id })}>{ui('暂停')}</button>}
      </div>
    })}
    {ready && <div className="row">
      <span className="spacer">{ui('选定后打开对应方案，检查差异并手动合并。')}</span>
      <button disabled={group.length < 2} className="teamAdd"
        onClick={() => call('compareAgain', { id: t.id })}>{ui('重新评比')}</button>
    </div>}
  </details>
}
