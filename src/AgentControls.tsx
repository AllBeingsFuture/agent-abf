import { ui, uiLabel } from './i18n'
import { codexModes, isCodexMode } from '../desktop/permissions'
import { useState } from 'react'
import type { Agent, Task } from '../desktop/shared'
import './agent-controls.css'

type Props = {
  t: Task
  agents: Agent[]
  action: (op: string, data: object) => Promise<unknown>
  busy: boolean
}

export function AgentControls({ t, agents, action, busy }: Props) {
  const [pending, setPending] = useState(false)
  const [candidate, choose] = useState('')
  const locked = busy || pending || t.archived
  async function change(op: string, data: object) {
    setPending(true)
    try {
      if ((await action(op, data)) !== null) choose('')
    } finally {
      setPending(false)
    }
  }
  const target = agents.find((a) => a.id === candidate && a.id !== t.agent)
  return (
    <div className="agentControls">
      {t.role === 'worker' && agents.length > 1 && (
        <>
          <select
            aria-label={ui('切换执行 Agent')}
            disabled={locked}
            value={target?.id || ''}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">{ui('切换执行 Agent…')}</option>
            {agents.filter((a) => a.id !== t.agent).map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
          {target && (
            <div className="handoffNotice">
              {ui('下一轮会将最近 6 条对话文本（最多 1 万字符）交给')} {target.name}{ui('，继续使用当前工作目录。')}
              <div className="row">
                <button disabled={locked} className="secondary" onClick={() => choose('')}>{ui('取消')}</button>
                <button disabled={locked} className="primary" onClick={() => change('handoff', { agent: target.id })}>
                  {ui('确认切换')}
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {t.controls?.map((c) => {
        if (c.kind === 'mode' && t.role !== 'worker') return null
        const permissions = c.kind === 'mode' && t.agent === 'codex'
        const label = permissions ? ui('执行权限') : c.kind === 'mode' ? ui('会话模式') : ui('思考强度')
        const options = c.options.map(o => permissions && isCodexMode(o.id)
          ? { ...o, name: uiLabel(codexModes[o.id].name), description: uiLabel(codexModes[o.id].detail) } : o)
        return (
          <label key={c.key}>
            {label}
            <select
              disabled={locked}
              value={c.value}
              title={options.find((o) => o.id === c.value)?.description}
              onChange={(e) => {
                const value = e.target.value
                const option = options.find((o) => o.id === value)
                if (c.kind === 'mode' && !window.confirm(
                  ui('切换至「') + option?.name + ui('」可能改变 Agent 的操作权限。\n') + (option?.description || '')
                )) return
                void change('config', { key: c.key, value })
              }}
            >
              {options.map((o) => (
                <option key={o.id} value={o.id} title={o.description}>{o.name}</option>
              ))}
            </select>
            {permissions && isCodexMode(c.value) && <span>{uiLabel(codexModes[c.value].detail)}</span>}
          </label>
        )
      })}
    </div>
  )
}
