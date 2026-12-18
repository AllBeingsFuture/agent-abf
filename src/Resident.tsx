import { ui, uiLabel } from './i18n'
import { useEffect, useState } from 'react'
import type { AwakeState } from '../desktop/awake'

const awakeLabels: Record<AwakeState, string> = {
  off: '默认关闭', idle: '等待执行任务', battery: '使用电池，已暂停防休眠',
  hot: '设备温度过高，已暂停防休眠', active: '正在防止空闲休眠', unavailable: '系统暂时无法防止休眠',
}

type Status = {
  resident: boolean
  keep: boolean
  awake: boolean
  awakeStatus: AwakeState
  loginAvailable: boolean
  login: boolean
  approval: boolean
}

export function Resident() {
  const [status, setStatus] = useState<Status>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function update(action?: 'resident' | 'login' | 'awake' | 'keep' | 'restart', enabled?: boolean) {
    setBusy(true)
    setError('')
    try {
      if (action === 'restart') await window.relay.call('restart')
      else setStatus(await window.relay.call<Status>('resident', { action, enabled }))
    } catch (e) {
      setError(e instanceof Error ? e.message : ui('无法读取或保存运行设置。'))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => { void update() }, [])
  useEffect(() => {
    if (!status?.awake || busy) return
    let active = true
    const timer = setInterval(() => {
      void window.relay.call<Status>('resident').then(data => { if (active) setStatus(data) }).catch(() => {})
    }, 4000)
    return () => { active = false; clearInterval(timer) }
  }, [status?.awake, busy])

  return (
    <div className="setup">
      <h3>{ui('本地运行')}</h3>
      <label className="inline">
        <input type="checkbox" checked={!!status?.resident} disabled={busy || !status}
          onChange={e => void update('resident', e.target.checked)} />
        {ui('菜单栏常驻 · 按 ⌘ Q 后继续执行任务')}
      </label>
      <p>{status?.resident
        ? ui('按 ⌘ Q 隐藏应用。点菜单栏的 abf 可打开窗口，或选择「暂停任务并退出 abf」彻底退出。')
        : status?.keep ? ui('关闭窗口后继续运行。按 ⌘ Q 退出后，后台会保留执行中和等待授权的任务。')
          : ui('关闭窗口后任务继续执行。按 ⌘ Q 退出时暂停任务，重新打开后可在「待处理」中继续。')}</p>
      <label className="inline">
        <input type="checkbox" checked={!!status?.keep} disabled={busy || !status}
          onChange={e => void update('keep', e.target.checked)} />
        {ui('退出应用后继续执行已接收的 ACP 任务')}
      </label>
      <p>{ui('最长保留 24 小时，重新打开可接回同一轮和待授权请求。退出后不启动新日程，手机共享、开发服务器和预览授权会关闭。需要立即停止时，选「暂停任务并退出 abf」。')}</p>
      <button className="secondary" disabled={busy || !status} onClick={() => void update('restart')}>{ui('保留会话并重启 abf')}</button>
      <label className="inline">
        <input type="checkbox" checked={!!status?.login} disabled={busy || !status?.loginAvailable}
          onChange={e => void update('login', e.target.checked)} />
        {ui('登录 Mac 时自动启动')}{status?.resident && ui('到菜单栏')}
      </label>
      {status && !status.loginAvailable && <p>{ui('自动启动需要使用支持登录项的打包版 abf.app。')}</p>}
      {status?.approval && <p>{ui('请到「系统设置 → 通用 → 登录项与扩展」允许 abf 启动。')}</p>}
      <label className="inline">
        <input type="checkbox" checked={!!status?.awake} disabled={busy || !status}
          onChange={e => void update('awake', e.target.checked)} />
        {ui('接电运行任务时防止 Mac 自动休眠')}
      </label>
      <p>{status && uiLabel(awakeLabels[status.awakeStatus])}{ui('。屏幕仍可关闭，等待授权或全部任务停止时恢复系统设置。合盖或手动休眠仍会中断任务。')}</p>
      {error && <p role="alert" className="error">{error}</p>}
      <p>{ui('聊天、任务与 Git 工作区保存在本机。模型服务会收到任务内容及执行所需的上下文。')}</p>
    </div>
  )
}
