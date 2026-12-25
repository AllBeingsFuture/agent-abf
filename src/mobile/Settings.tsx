import { useEffect, useState } from 'react'
import type { Project } from '../../desktop/shared'
import type { MobileStatus as Status } from '../../desktop/mobile/status'
import './settings.css'

const local = (action: string, args?: object) => window.relay.call<Status>('mobile', { action, ...args })
const reason = (error: unknown) => String(error).split('Error: ').pop() || '操作失败。'

export function MobileSettings({ projects }: { projects: Project[] }) {
  const [state, set] = useState<Status>()
  const [address, edit] = useState<string>()
  const [token, enter] = useState('')
  const [busy, working] = useState(false)
  const [notice, show] = useState('')
  const [revoking, revoke] = useState(false)
  useEffect(() => {
    let open = true
    function refresh() {
      void local('status').then(s => { if (open) set(s) }).catch(e => { if (open) show(reason(e)) })
    }
    refresh()
    const timer = setInterval(refresh, 1000)
    return () => { open = false; clearInterval(timer); void local('cancel').catch(() => {}) }
  }, [])
  async function run(action: string, args?: object) {
    show('')
    working(true)
    try {
      set(await local(action, args))
      if (action === 'configure') { enter(''); edit(undefined); show('中转配置已保存。') }
      if (action === 'test') show('连接与令牌验证通过。')
      if (action === 'revoke') revoke(false)
    } catch (error) { show(reason(error)) }
    finally { working(false) }
  }
  if (!state) return <p>{notice || '正在读取设置…'}</p>
  const config = { url: (address ?? state.url).trim(), token: token.trim() }
  const { enabled, pairing, device, grants, connected, authenticated } = state
  const available = projects.filter(p => p.id !== 'chat' && !p.removed)
  const selected = available.filter(p => grants[p.id])
  const toggle = (key: 'enabled' | 'awake' | 'background', title: string, hint: string) =>
    <label className="settingRow"><div><h3>{title}</h3><p>{hint}</p></div>
      <input type="checkbox" role="switch" aria-label={title} checked={state[key]}
        onChange={e => run(key, { value: e.target.checked })} />
    </label>
  return <fieldset className="mobileSettings" disabled={busy}>
    {toggle('enabled', '启用移动端控制', '允许一台已配对的 iPhone 访问所选项目。关闭后立即断开连接，保留已配对设备。')}
    {(notice || state.error) && <p role="status">{notice || state.error}</p>}
    {enabled && <>
      <div className="settingRow">
        <div><h3>自建中转服务</h3><p>{connected ? '中转已连接' : '中转未连接'} · {authenticated ? '手机已认证' : device ? '手机离线' : '尚未配对'}</p></div>
      </div>
      <div className="mobileFields">
        <label>中转地址<input value={address ?? state.url} placeholder="wss://relay.example.com/v1/relay"
          spellCheck={false} onChange={e => edit(e.target.value)} /></label>
        <label>注册令牌<input type="password" autoComplete="off" value={token} onChange={e => enter(e.target.value)}
          placeholder={state.hasToken ? '已安全保存，留空保持不变' : 'HOST_TOKEN'} /></label>
        <div className="notificationActions">
          <button onClick={() => run('test', config)}>测试连接</button>
          <button onClick={() => run('configure', config)}>保存配置</button>
        </div>
      </div>
      <div className="settingRow"><div><h3>手机新建任务的 Codex 权限</h3>
        <p>完全访问允许联网、运行命令和读写工作区外的文件，无需逐次审批。仅向可信设备开放控制。</p>
      </div>
        <select aria-label="手机新建任务的 Codex 权限" value={state.limit} onChange={e => run('limit', { value: e.target.value })}>
          <option value="agent-full-access">完全访问</option><option value="workspace-write">工作区访问</option>
          <option value="read-only">只读访问</option>
        </select>
      </div>
      <div className="settingRow"><div><h3>项目授权</h3>
        <p>对话正文可能包含敏感信息。勾选后默认仅查看，选择「控制」才可创建和操作任务。原有本地完全访问任务仅供查看。</p></div></div>
      {available.map(p => <div className="settingRow" key={p.id}>
        <label><input type="checkbox" checked={!!grants[p.id]}
          onChange={e => run('grant', { id: p.id, value: e.target.checked ? 'view' : 'none' })}/> {p.name}</label>
        {grants[p.id] && <select aria-label={p.name + ' 权限'} value={grants[p.id]}
          onChange={e => run('grant', { id: p.id, value: e.target.value })}>
          <option value="view">仅查看</option><option value="control">控制</option>
        </select>}
      </div>)}
      <div className="settingRow"><div>
        <h3>{device?.name ?? '配对 iPhone'}</h3>
        {device ? <>
          {device.lastSeen && <p>最近在线 · {new Date(device.lastSeen).toLocaleString()}</p>}
          <div className="notificationActions">
            {revoking ? <><button onClick={() => run('revoke')}>确认撤销并断开</button>
              <button onClick={() => revoke(false)}>取消</button></> : <button onClick={() => revoke(true)}>撤销设备</button>}
          </div>
        </> : pairing ? <>
          {pairing.approving ? <p>{connected ? '正在等待手机完成验证…' : '正在重新连接中转，请保持手机配对页面打开…'}</p> : pairing.name ? <>
            <p>{pairing.name} · 请核对手机上的六位数字</p>
            <strong className="mobileCode">{pairing.code}</strong>
            <p>{selected.map(p => p.name + (grants[p.id] === 'control' ? '（控制）' : '（仅查看）')).join('、')}</p>
            {state.limit === 'agent-full-access' && <p>可控制项目中的手机新任务具有完全访问权限。</p>}
          </> : connected && pairing.qr ? <img width="240" alt="用 abf 手机端扫码配对" src={pairing.qr} /> : <p>正在注册临时房间…</p>}
          <p>剩余 {Math.max(0, Math.ceil((pairing.expiresAt - Date.now()) / 1000))} 秒</p>
          <div className="notificationActions">
            {pairing.code && !pairing.approving && <button onClick={() => run('approve', { code: pairing.code })}>核对一致，允许配对</button>}
            {!pairing.code && <button onClick={() => run('pair')}>刷新二维码</button>}
            <button onClick={() => run('cancel')}>{pairing.code ? '拒绝并关闭' : '取消配对'}</button>
          </div>
        </> : <>
          <p>{selected.length && state.hasToken ? '请用 abf 手机端扫描二维码，并在这里确认。' : '请先保存中转配置并选择允许访问的项目。'}</p>
          <div className="notificationActions"><button disabled={!selected.length || !state.hasToken} onClick={() => run('pair')}>添加设备</button></div>
        </>}
      </div></div>
      {toggle('background', '关闭窗口后在后台运行', '点击 Dock 图标恢复窗口。按 ⌘Q 可完全退出。')}
      {toggle('awake', '防止空闲休眠', '合盖、手动休眠或断电仍会让手机离线。')}
    </>}
  </fieldset>
}
