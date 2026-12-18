import { ui } from './i18n'
import { drafts } from './prompts'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeftToLine, ArrowUp, MessagesSquare, RefreshCw, Square, Trash2 } from 'lucide-react'
import type { Choice, State, Task } from '../desktop/shared'
import './sidechat.css'

type SideState = {
  turns: { agent: string; name: string; model: string; question: string; reply: string; error?: string }[]
  running: boolean
  models?: Choice[]
}
type Props = { t: Task; state: State; onInsert: (suggestion: string) => void }

export function SideChat({ t, state, onInsert }: Props) {
  const [chat, setChat] = useState<SideState>()
  const [agent, setAgent] = useState(t.agent)
  const [model, setModel] = useState('')
  const [catalog, setCatalog] = useState<Choice[]>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [draft, setDraft] = useState('')
  const [context, setContext] = useState(true)
  const [patch, setPatch] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const input = useRef<HTMLTextAreaElement>(null)
  const models = catalog ?? (agent === t.agent ? t.models : undefined) ?? []
  const busy = !!pending || !!chat?.running
  const canSharePatch = !!(t.branch && t.cwd)
  const ready = !!chat && !busy && !!draft.trim()
  const request = (action: string, data = {}) =>
    window.relay.call<SideState>('sidechat', { id: t.id, action, ...data })

  useEffect(() => {
    if (pending || (chat && !chat.running)) return
    let disposed = false
    const timer = window.setTimeout(async () => {
      try {
        const next = await request('state')
        if (disposed) return
        setChat(next)
        const last = next.turns.at(-1)
        if (!chat && last && state.agents.some(a => a.id === last.agent)) {
          setAgent(last.agent)
          setModel(last.model)
        }
      } catch (e: any) {
        if (!disposed) setError(e.message)
      }
    }, chat ? 350 : 0)
    return () => { disposed = true; clearTimeout(timer) }
  }, [t.id, chat, pending])

  useEffect(() => {
    const pane = scroll.current
    if (pane && follow.current) pane.scrollTop = pane.scrollHeight
  }, [chat])

  async function run(action: string) {
    if (pending || (action === 'send' && !ready)) return
    setPending(action)
    setError('')
    setConfirm(false)
    try {
      const next = await request(action, action === 'send'
        ? { agent, model, text: draft, context, patch: patch && canSharePatch }
        : { agent })
      if (action === 'send') {
        follow.current = true
        setDraft('')
      }
      if (action === 'models') {
        setCatalog(next.models ?? [])
        if (!next.models?.some(m => m.id === model)) setModel('')
      }
      setChat(next)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setPending('')
    }
  }

  return (
    <section className="sideChat" aria-label={ui('任务侧聊')}>
      <div className="row">
        <select value={agent} aria-label={ui('侧聊 Agent')} disabled={busy} onChange={e => {
          setAgent(e.target.value)
          setModel('')
          setCatalog(undefined)
        }}>
          {state.agents.map(a => <option value={a.id} key={a.id}>{a.name}</option>)}
        </select>
        <select value={model} aria-label={ui('侧聊模型')} disabled={busy} onChange={e => setModel(e.target.value)}>
          <option value="">{pending === 'models' ? ui('读取中…') : ui('默认模型')}</option>
          {model && !models.some(m => m.id === model) && <option value={model}>{model}</option>}
          {models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <button title={ui('读取侧聊模型')} disabled={busy} onClick={() => run('models')}><RefreshCw size={14} /></button>
      </div>
      <div className="sideHistory" ref={scroll} onScroll={e => {
        const el = e.currentTarget
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36
      }}>
        {chat && !chat.turns.length && (
          <div className="sideEmpty">
            <MessagesSquare size={23} />
            <strong>{ui('独立讨论这个任务')}</strong>
            {ui('单独发起咨询，不打断当前任务。建议可加入主对话草稿，由你确认发送。')}
          </div>
        )}
        {chat?.turns.map((turn, i) => {
          const live = i === chat.turns.length - 1 && chat.running
          return <div className="sideTurn" key={i}>
            <div className="sideQuestion">{turn.question}</div>
            <strong>{turn.name}{turn.model && ' · ' + turn.model}</strong>
            <div className="sideReply">{turn.reply}{live && '…'}</div>
            {turn.error && <div role="alert">{turn.error}</div>}
            {turn.reply && !turn.error && !live &&
              <button onClick={() => onInsert(drafts.advice + turn.reply)}>
                <ArrowLeftToLine size={13} />{ui('加入主对话草稿')}
              </button>}
            {turn.error && !draft && !busy &&
              <button onClick={() => { setDraft(turn.question); input.current?.focus() }}>{ui('重新编辑')}</button>}
          </div>
        })}
      </div>
      {error && <div role="alert">{error}</div>}
      {confirm ? <div className="row">
        <button onClick={() => run('clear')}>{ui('确认清空侧聊')}</button>
        <button onClick={() => setConfirm(false)}>{ui('取消')}</button>
      </div> : <div className="row">
        <label><input type="checkbox" checked={context} onChange={e => setContext(e.target.checked)} />{ui('任务上下文')}</label>
        {canSharePatch && <label><input type="checkbox" checked={patch} onChange={e => setPatch(e.target.checked)} />{ui('代码差异')}</label>}
        <span className="spacer" />
        <button disabled={busy || !chat?.turns.length} title={ui('清空侧聊')} onClick={() => setConfirm(true)}>
          <Trash2 size={14} />
        </button>
      </div>}
      <div className="sideInput">
        <textarea ref={input} value={draft} maxLength={12000} disabled={pending === 'send'}
          onChange={e => setDraft(e.target.value)} aria-label={ui('侧聊问题')} placeholder={ui('向侧聊 Agent 提问…')}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void run('send')
            }
          }} />
        <div className="row">
          <span>{ui('勾选的资料与最近 4 轮侧聊会发给所选 Agent。')}</span>
          {chat?.running
            ? <button className="secondary" title={ui('停止侧聊')} onClick={() => run('stop')}><Square size={14} /></button>
            : <button className="primary" title={ui('发送侧聊')} disabled={!ready} onClick={() => run('send')}>
                <ArrowUp size={16} />
              </button>}
        </div>
      </div>
    </section>
  )
}
