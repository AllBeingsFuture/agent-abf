import { isWindows } from '../platform'
import { useState } from 'react'
import type { State } from '../../desktop/shared'
import { enhancementModels } from '../../desktop/modelEnhancement'

type Props = {
  state: State
  call: (op: string, data: object) => Promise<unknown>
}

function updateStatus(updates: State['enhancementUpdates']) {
  const source = updates?.current ? '本地缓存' : '内置配置'
  switch (updates?.result) {
    case 'failed': return '检查失败，继续使用' + source
    case 'incompatible': return '资源校验未通过，继续使用' + source
    case 'recovered': return '缓存异常，已恢复至' + source
    case 'updated': return '资源已更新，下轮生效'
    case 'current': return '资源已是最新'
    default: return '正在使用' + source
  }
}

export function ModelEnhancementSettings({ state, call }: Props) {
  const [saving, setSaving] = useState(false)
  const [checking, setChecking] = useState(false)
  const { enabled, models } = state.modelEnhancement ?? { enabled: false, models: [] }
  const updates = state.enhancementUpdates
  async function save(op: string, data: object) {
    setSaving(true)
    try {
      await call(op, data)
    } finally {
      setSaving(false)
    }
  }
  async function check() {
    setChecking(true)
    try {
      await call('enhancementUpdates', { action: 'check' })
    } finally {
      setChecking(false)
    }
  }
  return <>
    <div className="settingRow">
      <div>
        <h3>启用模型增强</h3>
        <p>让选中的 Codex 模型核对任务要求和验证结果。从下一轮开始生效，关闭后保留选择。</p>
      </div>
      <input type="checkbox" role="switch" aria-label="启用模型增强" checked={enabled}
        disabled={saving} onChange={e => save('modelEnhancement', { enabled: e.target.checked })} />
    </div>
    {(!isWindows || enabled) && enhancementModels(state).map(({ id, name }) => (
      <div className="settingRow" key={id}>
        <h3 title={id} style={{ overflowWrap: 'anywhere' }}>{name}</h3>
        <input type="checkbox" role="switch" aria-label={name} checked={enabled && models.includes(id)}
          disabled={!enabled || saving}
          onChange={e => save('modelEnhancement', { enabled: e.target.checked, model: id })} />
      </div>
    ))}
    <div className="settingRow">
      <div>
        <h3>自动检查更新</h3>
        <p>启用增强时，每 6 小时从 GitHub 检查模型清单和兼容性设置。可用模型以 Codex 为准。</p>
        <div className="notificationActions">
          <button disabled={checking} onClick={check}>{checking ? '检查中…' : '检查更新'}</button>
        </div>
        <p role="status">{checking ? '正在检查资源…' : updateStatus(updates)}
          {!checking && updates?.checkedAt ? ' · ' + new Date(updates.checkedAt).toLocaleString() : ''}
        </p>
      </div>
      <input type="checkbox" role="switch" aria-label="自动检查更新" checked={updates?.automatic !== false}
        disabled={saving} onChange={e => save('enhancementUpdates', { action: 'automatic', enabled: e.target.checked })} />
    </div>
  </>
}
