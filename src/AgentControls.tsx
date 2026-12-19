import { codexModes, isCodexMode } from '../desktop/permissions'
import { useState } from 'react'
import type { Task } from '../desktop/shared'
import './agent-controls.css'

type Props = {
  t: Task
  action: (op: string, data: object) => Promise<unknown>
  busy: boolean
}

export function AgentControls({ t, action, busy }: Props) {
  const [pending, setPending] = useState(false)
  const locked = busy || pending || t.archived
  async function change(op: string, data: object) {
    setPending(true)
    try {
      await action(op, data)
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="agentControls">
      {t.controls?.map((c) => {
        if (c.kind === 'mode' && t.role !== 'worker') return null
        const permissions = c.kind === 'mode' && t.agent === 'codex'
        const label = permissions ? '执行权限' : c.kind === 'mode' ? '会话模式' : '思考强度'
        const options = c.options.map(o => permissions && isCodexMode(o.id)
          ? { ...o, name: codexModes[o.id].name, description: codexModes[o.id].detail } : o)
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
                  '切换至「' + option?.name + '」可能改变 Agent 的操作权限。\n' + (option?.description || '')
                )) return
                void change('config', { key: c.key, value })
              }}
            >
              {options.map((o) => (
                <option key={o.id} value={o.id} title={o.description}>{o.name}</option>
              ))}
            </select>
            {permissions && isCodexMode(c.value) && <span>{codexModes[c.value].detail}</span>}
          </label>
        )
      })}
    </div>
  )
}
