import { ui } from './i18n'
import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Play, Server, Square } from 'lucide-react'
import type { Task, DevServerState } from '../desktop/shared'
import './devserver.css'

export function DevServer({ t, url, onOpen, onClose }: {
  t: Task; url: string; onOpen: (url: string) => void; onClose?: () => void
}) {
  const [state, setState] = useState<DevServerState>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const waiting = useRef(false)

  useEffect(() => {
    if (busy) return
    let cancelled = false
    let timer: number
    async function poll() {
      try {
        const next = await window.relay.call<DevServerState>('devserver', { id: t.id, action: 'state' })
        if (cancelled) return
        setState(next)
        timer = window.setTimeout(poll, next.starting ? 350 : 3000)
      } catch {
        // Archived tasks and lost worker connections cannot host a server.
        if (!cancelled) setState({})
      }
    }
    void poll()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [t.id, busy])

  useEffect(() => {
    if (!waiting.current || state.starting) return
    waiting.current = false
    if (state.url && !url) onOpen(state.url)
  }, [state, url, onOpen])

  async function run(action: 'start' | 'stop') {
    setBusy(true)
    setError('')
    try {
      const next = await window.relay.call<DevServerState | false>('devserver', {
        id: t.id, action, ...state.script,
      })
      if (next) {
        waiting.current = action === 'start'
        setState(next)
        if (action === 'stop' && state.url && url && new URL(url).origin === state.url) onClose?.()
      }
    } catch (e) {
      setError(e instanceof Error ? e.message.replace(/^.*Error: /, '') : String(e))
    } finally {
      setBusy(false)
    }
  }

  const active = state.starting || state.url
  const failure = error || state.error
  if (!active && !failure && (url || (!state.script && !state.suggestion))) return null
  return (
    <div className="row devServer">
      {state.starting ? <LoaderCircle className="spin" /> : <Server />}
      {active ? <>
        {state.url ? <button title={ui('打开本任务的开发服务器')} onClick={() => onOpen(state.url!)}>
          {new URL(state.url).host}
        </button> : <span>{ui('正在启动')} {state.script?.command}…</span>}
        <div className="spacer" />
        <button disabled={busy} onClick={() => run('stop')}><Square />{ui('停止服务')}</button>
      </> : <>
        {state.script && <button disabled={busy} title={ui('自动分配本地端口并打开预览')}
          onClick={() => run('start')}><Play />{ui('启动')} {state.script.command}</button>}
        {state.suggestion && <button title={ui('打开本任务终端显示的本地地址')}
          onClick={() => onOpen(state.suggestion!)}>{ui('终端 ·')} {new URL(state.suggestion).host}</button>}
        {failure && <>
          <span className="serverError" title={failure}>{failure}</span>
          <button onClick={() => run('stop')}>{ui('清除')}</button>
        </>}
      </>}
    </div>
  )
}
