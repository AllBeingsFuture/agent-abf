import { briefs } from './prompts'
import { useState } from 'react'
import { Plus, Trash2, X } from 'lucide-react'
import { type Agent, type PlanStep, type CodexChannel } from '../desktop/shared'
import { ChannelSelect } from './Channels'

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
export function TeamTemplates({ project, agents, executor, steps, update, channels, workerChannel }: {
  project: string; agents: Agent[]; executor: string; steps?: PlanStep[]
  channels?: CodexChannel[]; workerChannel?: string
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
      setNote('本地存储不可用，无法保存模板。')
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
    update(presets[value]?.map(([title, brief]) => ({ title, brief, agent: executor })))
  }
  function edit(index: number, patch: Partial<PlanStep>) {
    update(steps?.map((s, i) => i === index ? { ...s, ...patch } : s))
  }
  return <div className="teamTemplates">
    <label className="inline">团队模板
      <select aria-label="团队模板" value={steps ? choice : ''} onChange={e => select(e.target.value)}>
        <option value="">由规划 AI 拆分</option>
        {Object.keys(presets).map(v => <option key={v}>{v}</option>)}
        {saved.map(item => <option key={item.name} value={'saved-' + item.name}>我的 · {item.name}</option>)}
      </select>
    </label>
    {!steps && <div className="hint">规划助手和各执行成员都会收到原始附图。</div>}
    {steps && <>
      <div className="hint">按角色直接并行分派，每位成员都将收到原始需求和附图。</div>
      {steps.map((s, i) => <div className="templateStep" key={i}>
        <input aria-label={'角色 ' + (i + 1)} maxLength={50} value={s.title} placeholder="角色"
          onChange={e => edit(i, { title: e.target.value })} />
        <textarea aria-label={'职责 ' + (i + 1)} maxLength={2000} rows={1} value={s.brief}
          onChange={e => edit(i, { brief: e.target.value })} placeholder="职责" />
        <div className="templateAgent">
          <select aria-label={'执行者 ' + (i + 1)} value={s.agent} onChange={e => edit(i, { agent: e.target.value })}>
            {!s.agent && <option value="">重新选择</option>}
            {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          {s.agent === 'codex' && <ChannelSelect label={'角色渠道 ' + (i + 1)} channels={channels}
            value={s.channel ?? workerChannel} change={channel => edit(i, { channel })}/>}
        </div>
        <button disabled={steps.length === 1} onClick={() => update(steps.filter((_, j) => i !== j))}
          title="删除角色"><X size={15}/></button>
      </div>)}
      <div className="row">
        <button disabled={steps.length >= 6} onClick={() => update([...steps, { title: '', brief: '', agent: executor }])}>
          <Plus size={14}/>添加角色
        </button>
        <input aria-label="新模板名称" placeholder="新模板名称" maxLength={32}
          value={name} onChange={e => { setName(e.target.value); setNote('') }} />
        <button disabled={!name.trim() || steps.some(s => !s.agent || !s.title.trim() || !s.brief.trim())}
          onClick={() => {
            const value = name.trim()
            if (saved.some(item => item.name === value)) return setNote('模板名称已使用，请换个名称。')
            if (save([...saved, { name: value, steps }])) {
              choose('saved-' + value)
              setNote('已保存到本机的当前项目。')
              setName('')
            }
          }}>保存模板</button>
        {choice.startsWith('saved-') && <button title="删除当前模板" onClick={() => {
          if (window.confirm('删除已保存的团队模板「' + choice.slice(6) + '」？') &&
              save(saved.filter(item => item.name !== choice.slice(6)))) select('')
        }}><Trash2 size={15}/></button>}
      </div>
    </>}
    {note && <div role="status">{note}</div>}
  </div>
}
