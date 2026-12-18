import { ui, locale } from './i18n'
import { useEffect, useState } from 'react'
import { QrCode, Smartphone } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import type { State } from '../desktop/shared'
import './mobile.css'

type Share = {
  enabled: true
  id: string
  reply: boolean
  approve: boolean
  answer: boolean
  diff: boolean
  reviews: boolean
  requests: boolean
  expires: number
  key: string
  url: string
  paired: boolean
  pairExpires?: number
  pairUrl?: string
} | { enabled: false }

export function Mobile({ state, call }: { state: State; call: (op: string, data?: any) => Promise<any> }) {
  const tasks = state.tasks.filter(task => !task.archived && !task.folded && !task.mobilePending && task.project !== 'sample')
  const [info, setInfo] = useState<Share | null>(null)
  const [id, select] = useState('')
  const [reply, setReply] = useState(false)
  const [approve, setApprove] = useState(false)
  const [answer, setAnswer] = useState(false)
  const [diff, setDiff] = useState(false)
  const [reviews, setReviews] = useState(false)
  const [requests, setRequests] = useState(false)
  const [busy, setBusy] = useState(false)
  const [tunnel, setTunnel] = useState('')
  const task = tasks.find(t => t.id === id)
  const canDiff = !!task?.branch && !!task.cwd
  const canRequest = !!task && task.project !== 'chat' && state.projects.some(p => p.id === task.project && !p.removed)
  const canReview = task?.role === 'worker' && task.project !== 'chat'
  useEffect(() => {
    if (busy || info?.enabled === false) return
    let alive = true
    const refresh = async () => {
      const status: Share = await call('mobile', { action: 'status' })
      if (!alive || !status) return
      if (info?.enabled && status.enabled && status.pairExpires && info.pairExpires === status.pairExpires)
        status.pairUrl = info.pairUrl
      setInfo(status)
    }
    const timer = setTimeout(refresh, !info ? 0 : info.pairExpires ? 2000 : 5000)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [call, info, busy])
  async function update(action: 'start' | 'stop' | 'pair' | 'cancelPair') {
    setBusy(true)
    try {
      const next: Share = await call('mobile', {
        action, id: info?.enabled ? info.id : id, reply, approve, answer, diff: canDiff && diff, tunnel: tunnel.trim(),
        requests: canRequest && requests, reviews: canReview && reviews,
      })
      if (next) {
        setInfo(next)
        setReply(false)
        setApprove(false)
        setAnswer(false)
        setDiff(false)
        setReviews(false)
        setRequests(false)
        if (!next.enabled) setTunnel('')
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="setup stack mobileShare">
      <h3 className="row"><Smartphone size={17} />{ui('手机访问')}</h3>
      {info?.enabled ? (
        <>
          <div>
            <strong>{tasks.find(task => task.id === info.id)?.title || ui('会话已不可用')}</strong>
            <div className="hint">{info.reply || info.approve || info.answer || info.requests ? ui('可查看') : ui('只读')}
              {info.reply && ui(' · 可回复')}{info.approve && ui(' · 可审批')}{info.answer && ui(' · 可回答问题')}{info.diff && ui(' · 可查看差异')}
              {info.reviews && ui(' · 可查看审查摘要')}{info.requests && ui(' · 可提交待确认任务')} · {new Date(info.expires).toLocaleTimeString(locale())} {ui('到期')}</div>
          </div>
          <div className="mobilePair">
            <span>{ui('请将可信的 HTTPS 隧道指向')} <code>{info.url}</code></span>
            <div className="hint">{ui('只使用自己管理的隧道。隧道运营方可能看到任务内容和访问凭据。')}</div>
            {info.paired && <strong className="inline">{ui('已配对一台手机 · 新手机配对成功后，旧配对失效')}</strong>}
            {info.pairUrl && info.pairExpires ? (
              <div className="row wrap">
                <QRCodeSVG value={info.pairUrl} size={184} marginSize={4} level="M" title={ui('一次性手机配对码')} />
                <div>
                  <strong>{ui('用手机相机扫码')}</strong>
                  <div className="hint">{new Date(info.pairExpires).toLocaleTimeString(locale())} {ui('前有效，仅限一次。')}</div>
                  <button className="secondary" disabled={busy} onClick={() => update('cancelPair')}>{ui('撤销配对码')}</button>
                </div>
              </div>
            ) : (
              <form className="row wrap" onSubmit={event => { event.preventDefault(); void update('pair') }}>
                <input type="url" autoComplete="off" spellCheck={false} aria-label={ui('可信 HTTPS 隧道地址')}
                  placeholder="https://…" maxLength={320} required value={tunnel} onChange={e => setTunnel(e.target.value)} />
                <button className="secondary" disabled={busy || !tunnel.trim()}><QrCode />{ui('生成配对码')}</button>
                {info.pairExpires && <button type="button" className="secondary" disabled={busy} onClick={() => update('cancelPair')}>{ui('撤销配对码')}</button>}
              </form>
            )}
          </div>
          <details>
            <summary>{ui('手动连接 · 显示临时密钥')}</summary>
            <code className="mono">{info.key}</code>
          </details>
          <button className="secondary" disabled={busy} onClick={() => update('stop')}>{ui('停止共享')}</button>
        </>
      ) : (
        <>
          <div className="hint">{ui('共享一个会话的状态和最近 12 条对话。扫码连接需自备可信 HTTPS 隧道，服务仅监听本机。')}</div>
          <select value={id} aria-label={ui('共享会话')} onChange={event => {
            select(event.target.value)
            setDiff(false)
            setReviews(false)
            setRequests(false)
            setReply(false)
            setApprove(false)
            setAnswer(false)
          }}>
            <option value="">{ui('选择一个会话')}</option>
            {tasks.map(task => <option key={task.id} value={task.id}>AG-{task.seq} · {task.title}</option>)}
          </select>
          <div className="row wrap">
            <label className="inline"><input type="checkbox" checked={reply} onChange={event => setReply(event.target.checked)} />{ui('允许发送指令')}</label>
            <label className="inline"><input type="checkbox" checked={approve} onChange={event => setApprove(event.target.checked)} />{ui('允许处理授权请求')}</label>
            <label className="inline"><input type="checkbox" checked={answer} onChange={event => setAnswer(event.target.checked)} />{ui('允许回答 Agent 提问')}</label>
            {canDiff && <label className="inline"><input type="checkbox" checked={diff} onChange={event => setDiff(event.target.checked)} />{ui('允许查看代码差异')}</label>}
            {canReview && <label className="inline"><input type="checkbox" checked={reviews} onChange={event => setReviews(event.target.checked)} />{ui('允许查看审查摘要')}</label>}
            {canRequest && <label className="inline"><input type="checkbox" checked={requests} onChange={event => setRequests(event.target.checked)} />{ui('允许提交待确认任务')}</label>}
          </div>
          {(reply || approve || answer) && <div className="hint">{ui('持有密钥或配对码的人可以触发 Agent 操作本机文件或执行命令。请仅在自己的设备上使用。')}</div>}
          {answer && <div className="hint">{ui('问题和选项会共享到手机，回答会交给 Agent 或提问的工具。此权限不包含工具审批。')}</div>}
          {canDiff && diff && <div className="hint">{ui('差异包括未跟踪文件，可能含有敏感信息。请先在 Mac 上检查。')}</div>}
          {canReview && reviews && <div className="hint">{ui('共享 PR 状态和最近 3 次已完成的审查意见，内容可能包含代码。')}</div>}
          {canRequest && requests && <div className="hint">{ui('仅限当前项目，每次共享最多 5 个任务。须在 Mac 上确认后才会启动。')}</div>}
          <button className="secondary" disabled={busy || !info || !task} onClick={() => update('start')}>{ui('共享 1 小时')}</button>
        </>
      )}
    </div>
  )
}
