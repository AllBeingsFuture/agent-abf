import { useEffect, useState } from 'react'
import { Smartphone } from 'lucide-react'
import type { State } from '../desktop/shared'

type Share = {
  enabled: true
  id: string
  reply: boolean
  approve: boolean
  expires: number
  key: string
  url: string
} | { enabled: false }

export function Mobile({ state, call }: { state: State; call: (op: string, data?: any) => Promise<any> }) {
  const tasks = state.tasks.filter((task) => !task.archived && task.project !== 'sample')
  const [info, setInfo] = useState<Share | null>(null)
  const [id, select] = useState('')
  const [reply, setReply] = useState(false)
  const [approve, setApprove] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let alive = true
    const refresh = () => call('mobile', { action: 'status' }).then((status) => {
      if (alive && status) setInfo(status)
    })
    if (!info) void refresh()
    const timeout = info?.enabled ? setTimeout(refresh, Math.max(100, info.expires - Date.now() + 100)) : undefined
    return () => {
      alive = false
      clearTimeout(timeout)
    }
  }, [call, info])
  async function toggle(action: 'start' | 'stop') {
    setBusy(true)
    try {
      const next = await call('mobile', { action, id, reply, approve })
      if (next) {
        setInfo(next)
        setReply(false)
        setApprove(false)
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="setup stack">
      <h3 className="row"><Smartphone size={17} />手机访问</h3>
      <div className="hint">仅共享所选会话的状态和最近 12 条对话。服务只监听本机，手机访问需自行建立可信的加密隧道。请勿直接开放公网端口。</div>
      {info?.enabled ? (
        <>
          <strong>{tasks.find((task) => task.id === info.id)?.title || '会话已不可用'}</strong>
          <div>{info.reply || info.approve ? '可查看' : '只读'}{info.reply && ' · 可回复'}{info.approve && ' · 可审批'} · {new Date(info.expires).toLocaleTimeString()} 到期</div>
          <code style={{ userSelect: 'text' }}>{info.url}</code>
          <details>
            <summary>显示临时密钥</summary>
            <code className="mono" style={{ userSelect: 'text' }}>{info.key}</code>
          </details>
          <button className="secondary" disabled={busy} onClick={() => toggle('stop')}>停止共享</button>
        </>
      ) : (
        <>
          <select value={id} aria-label="共享会话" onChange={(event) => select(event.target.value)} style={{maxWidth:'100%'}}>
            <option value="">选择一个会话</option>
            {tasks.map((task) => <option key={task.id} value={task.id}>AG-{task.seq} · {task.title}</option>)}
          </select>
          <div className="row wrap">
            <label className="inline"><input type="checkbox" checked={reply} onChange={(event) => setReply(event.target.checked)} />允许发送指令</label>
            <label className="inline"><input type="checkbox" checked={approve} onChange={(event) => setApprove(event.target.checked)} />允许处理授权请求</label>
          </div>
          {(reply || approve) && <div className="hint">持有密钥的人可以触发 Agent 操作本机文件或执行命令。请仅在自己的设备上使用。</div>}
          <button className="secondary" disabled={busy || !info || !tasks.some((task) => task.id === id)} onClick={() => toggle('start')}>共享 1 小时</button>
        </>
      )}
    </div>
  )
}
