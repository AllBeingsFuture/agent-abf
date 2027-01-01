import { useState } from 'react'
import { Bird, Plus, Router } from 'lucide-react'
import type { CodexChannel, Workflow } from '../desktop/shared'
import './channels.css'

type Channels = { channels?: CodexChannel[] }
export const disconnectedMagpie = { name: 'Magpie（未连接）', hint: '请在「设置 → Magpie」中连接。' }
type Selection = Channels & {
  label: string
  claude?: boolean
  value?: string
  disabled?: boolean
  change: (id: string) => void
}

function ChannelSelect({ label, channels = [], value, disabled, change, claude }: Selection) {
  if (!channels.length && !value) return null
  const selected = channels.find(c => c.id === value)
  const offline = value === 'magpie' && !selected
  return <select className="channelSelect" aria-label={label} title={offline ? disconnectedMagpie.hint : selected?.baseUrl || label}
    disabled={disabled} value={value ?? ''} onChange={e => change(e.target.value)}>
    <option value="">{claude ? 'Claude' : 'Codex'} 默认配置</option>
    {value && !selected && <option value={value} disabled>{offline ? disconnectedMagpie.name : '渠道已删除，请重选'}</option>}
    {channels.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
  </select>
}

export function ChannelFields({ channels, workflow, main, workers, claude, disabled, update, session }: Channels & {
  workflow?: Workflow
  main: boolean
  workers: boolean
  claude?: boolean
  disabled?: boolean
  session?: boolean
  update: (value: Workflow) => void
}) {
  const showMain = main && (!!channels?.length || !!workflow?.channel)
  const showWorkers = workers && (!!channels?.length || !!workflow?.workerChannel)
  const magpie = channels?.filter(c => c.id === 'magpie')
  const showClaude = claude && (!!magpie?.length || !!workflow?.claudeChannel)
  if (!showMain && !showWorkers && !showClaude) return null
  const label = workers ? '主助手渠道' : 'Codex 渠道'
  const offline = ((showMain && workflow?.channel === 'magpie') || (showWorkers && workflow?.workerChannel === 'magpie') ||
    (showClaude && workflow?.claudeChannel === 'magpie')) && !magpie?.length
  return <div className="channelFields">
    {showMain && <label>{label}
      <ChannelSelect channels={channels} label={label} value={workflow?.channel} disabled={disabled}
        change={channel => {
          if (session && !window.confirm((!!channel !== !!workflow?.channel
            ? '将新建 Codex 会话，带上最近 12 条以内的对话文本（最多 16000 字符）。'
            : '将沿用当前 Codex 会话。') + '后续请求及上下文会发送至所选渠道，确认切换？')) return
          update({ channel })
        }} />
    </label>}
    {showClaude && <label>Claude 渠道
      <ChannelSelect claude channels={magpie} label="Claude 渠道" value={workflow?.claudeChannel} disabled={disabled}
        change={value => {
          if (session && !window.confirm('将新建 Claude 会话，最近 12 条以内的对话文本（最多 16000 字符）和后续请求会发送至所选渠道。确认切换？')) return
          update({ claudeChannel: value === 'magpie' ? value : undefined })
        }} />
    </label>}
    {showWorkers && <label>{showClaude ? 'Codex 子任务渠道' : '子任务渠道'}
      <ChannelSelect channels={channels} label="子任务渠道" value={workflow?.workerChannel}
        disabled={disabled} change={workerChannel => update({ workerChannel })}/>
    </label>}
    {offline && <span className="hint" role="status">{disconnectedMagpie.hint}</span>}
    {showClaude && workflow?.claudeChannel === 'magpie' && !offline &&
      <span className="hint">Claude 使用隔离配置，不会自动加载 CLAUDE.md 或额外的 MCP 服务。</span>}
  </div>
}

type Draft = { id?: string; name: string; baseUrl: string; apiKey: string }
const empty: Draft = { name: '', baseUrl: '', apiKey: '' }

export function ChannelSettings({ channels = [], call, manageMagpie }: Channels & {
  call: (op: string, data: object) => Promise<unknown>
  manageMagpie: () => void
}) {
  const [draft, set] = useState<Draft>()
  const [busy, wait] = useState(false)
  const [note, show] = useState('')
  function edit(value?: Draft) {
    show('')
    set(value)
  }
  async function submit(action: 'test' | 'save' | 'delete') {
    if (!draft || busy) return
    if (action === 'delete' && !window.confirm('删除渠道后，使用它的任务和模板需要重新选择渠道。确认删除？')) return
    wait(true)
    show('')
    try {
      const result = await call('codexChannels', action === 'delete' ? { action, id: draft.id } : { action, ...draft })
      if (result === null) return
      if (action === 'test') show('已连接，获取到 ' + result + ' 个模型。此测试仅检查 /models 接口。')
      else edit()
    } finally { wait(false) }
  }
  return <div className="channelSettings">
    <p>为主助手和子任务分别选择 Codex 渠道。默认配置沿用本机登录和设置。连接 Magpie 后，Claude 也可选择这个本机网关。</p>
    <div className="settingRow">
      <div><h3>Codex 默认配置</h3><p>在 Agent 管理中查看登录状态</p></div>
      <button className="secondary" disabled={!!draft} onClick={() => edit(empty)}><Plus size={15}/>添加渠道</button>
    </div>
    {channels.map(c => <div className="settingRow" key={c.id}>
      {c.id === 'magpie' ? <Bird size={18}/> : <Router size={18}/>}
      <div><h3>{c.name}</h3><p>{c.baseUrl}</p></div>
      {c.id === 'magpie'
        ? <button className="secondary" disabled={!!draft} onClick={manageMagpie}>管理</button>
        : <button className="secondary" disabled={!!draft} onClick={() => edit({ ...c, apiKey: '' })}>编辑</button>}
    </div>)}
    {draft && <form className="form" onSubmit={e => { e.preventDefault(); void submit('save') }}>
      <h3>{draft.id ? '编辑渠道' : '添加渠道'}</h3>
      <label>渠道名称
        <input autoFocus required maxLength={48} value={draft.name} placeholder="例如，团队中转"
          disabled={busy} onChange={e => edit({ ...draft, name: e.target.value })}/>
      </label>
      <label>API 基础地址
        <input type="url" required maxLength={2048} value={draft.baseUrl} placeholder="https://api.example.com/v1"
          disabled={busy} onChange={e => edit({ ...draft, baseUrl: e.target.value })}/>
        <span className="hint">渠道需兼容 Responses API。使用 HTTPS，本机地址可用 HTTP。</span>
      </label>
      <label>API Key
        <input type="password" autoComplete="off" required={!draft.id} maxLength={4096} value={draft.apiKey}
          placeholder={draft.id ? '留空保留原 Key，更换地址需重新填写' : '填写渠道的 API Key'}
          disabled={busy} onChange={e => edit({ ...draft, apiKey: e.target.value })}/>
        <span className="hint">Key 明文保存在 abf 本机数据库。对话和任务上下文会发给所选服务。</span>
      </label>
      {note && <span role="status">{note}</span>}
      <div className="row">
        {draft.id && <button type="button" className="removeChannel" disabled={busy}
          onClick={() => submit('delete')}>删除渠道</button>}
        <span className="spacer"/>
        <button type="button" disabled={busy} onClick={() => edit()}>取消</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => submit('test')}>测试连接</button>
        <button className="primary" disabled={busy}>保存渠道</button>
      </div>
    </form>}
  </div>
}
