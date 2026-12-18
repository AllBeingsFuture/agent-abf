import { ui, locale } from './i18n'
import { useState } from 'react'
import type { Project } from '../desktop/shared'
import './githubIntake.css'

const stamp = (ms: number) => new Date(ms).toLocaleString(locale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

export function GitHubIntake({ project }: { project: Project }) {
  return <IntakeForm key={project.id} project={project}/>
}

function IntakeForm({ project }: { project: Project }) {
  const options = project.githubIntake
  const [label, setLabel] = useState(options?.label ?? '')
  const [assignee, setAssignee] = useState(options?.assignee ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function change(action: 'save' | 'disable') {
    setBusy(true)
    setError('')
    try {
      await window.relay.call('githubIntake', { project: project.id, action, label, assignee })
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^.*Error: /, '') : ui('无法更新自动收件。'))
    } finally {
      setBusy(false)
    }
  }
  const enabled = !!options?.enabled
  return <details className="githubIntake">
    <summary>{ui('Issue 自动收件')}
      <span className={options?.error ? 'problem' : enabled ? 'enabled' : ''}>
        {options?.error || (enabled ? ui('已启用 · ') + options.repo : ui('已关闭'))}
      </span>
    </summary>
    <p>{ui('每 5 分钟检查最近 30 条匹配的开放 Issue，每次最多新收 5 条。只添加到「待处理」，确认继续后才会启动只读 Codex。')}</p>
    <div className="intakeFields">
      <label>{ui('标签')}<input value={label} maxLength={50} placeholder={ui('例如 bug')} onChange={e => setLabel(e.target.value)}/></label>
      <label>{ui('负责人')}<input value={assignee} maxLength={100} placeholder={ui('GitHub 登录名，不带 @')} onChange={e => setAssignee(e.target.value)}/></label>
    </div>
    <p>{ui('至少填一项，同时填写时需全部匹配。保存后绑定当前 origin，地址变更会停止收件。')}</p>
    <div className="row wrap">
      <span className="spacer">{enabled && <>
        {options.checked && <>{ui('上次')} {stamp(options.checked)} {ui('· 新增')} {options.received} {ui('条')}　</>}
        {options.next > Date.now() ? ui('下次 ') + stamp(options.next) : ui('等待检查')}
      </>}</span>
      {enabled && <button className="secondary" disabled={busy} onClick={() => change('disable')}>{ui('关闭收件')}</button>}
      <button className="primary" disabled={busy || !(label.trim() || assignee.trim())}
        onClick={() => change('save')}>{enabled ? ui('更新条件') : ui('启用收件')}</button>
    </div>
    {error && <p role="alert" className="problem">{error}</p>}
  </details>
}
