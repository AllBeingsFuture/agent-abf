import { composing, isWindows, metaGap } from './platform'
import { drafts } from './prompts'
import { BrowserCompletions } from './TurnWork'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeftToLine, ArrowUp, MessagesSquare, RefreshCw, Square, Trash2 } from 'lucide-react'
import { taskChannelId, type Choice, type State, type Task } from '../desktop/shared'
import type { useSideDraft } from './Drafts'
import { QuoteDraft, SentQuotes } from './Quotes'
import './sidechat.css'

type SideState = {
  turns: { quotes?: string[]; agent: string; channel?: string; name: string; model: string; question: string; reply: string; completions?: string[]; error?: string }[]
  running: boolean
  models?: Choice[]
}
type Props = { sideDraft: ReturnType<typeof useSideDraft>; t: Task; state: State; onInsert: (suggestion: string) => void }

export function SideChat({ t, state, onInsert, sideDraft }: Props) {
  const [chat, setChat] = useState<SideState>()
  const [agent, setAgent] = useState(() => state.agents.find(a => a.id === t.agent)?.id ?? '')
  const [model, setModel] = useState('')
  const [catalog, setCatalog] = useState<Choice[]>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState('')
  const [confirm, setConfirm] = useState(false)
  const { text: draft, quotes } = sideDraft
  const channel = taskChannelId(t)
  const endpoint = state.codexChannels?.find(c => c.id === channel)?.baseUrl
  useEffect(() => { setModel(''); setCatalog(undefined) }, [channel, endpoint])
  const [context, setContext] = useState(true)
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (quotes?.length) input.current?.focus() }, [quotes])
  const models = catalog ?? (agent === t.agent ? t.models : undefined) ?? []
  const busy = !!pending || !!chat?.running
  const ready = !!agent && !!chat && !busy && !!draft.trim()
  const request = (action: string, data = {}) =>
    window.relay.call<SideState>('sidechat', { id: t.id, action, ...data })

  useEffect(() => {
    if (pending || (chat && !chat.running)) return
    let disposed = false
    let delay = 700
    let timer = window.setTimeout(poll, chat ? 350 : 0)
    async function poll() {
      try {
        const next = await request('state')
        if (disposed) return
        setError('')
        setChat(next)
        const last = next.turns.at(-1)
        if (!chat && last && state.agents.some(a => a.id === last.agent)) {
          setAgent(last.agent)
          setModel(last.channel === taskChannelId(t, last.agent) ? last.model : '')
        }
      } catch (e: any) {
        if (disposed) return
        setError(e.message)
        timer = window.setTimeout(poll, delay)
        delay = Math.min(delay * 2, 5000)
      }
    }
    return () => { disposed = true; clearTimeout(timer) }
  }, [t.id, chat, pending, channel])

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
        ? { agent, model, text: draft, quotes, context, draftVersion: sideDraft.version }
        : { agent })
      if (action === 'send') {
        follow.current = true
        sideDraft.sent()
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
    <section className="sideChat" aria-label="任务侧聊">
      <div className="row">
        <select value={agent} aria-label="侧聊 Agent" disabled={busy} onChange={e => {
          setAgent(e.target.value)
          setModel('')
          setCatalog(undefined)
        }}>
          {!agent && <option value="">请重新选择 Agent</option>}
          {state.agents.map(a => <option value={a.id} key={a.id}>{a.name}{taskChannelId(t, a.id) === 'magpie' && ' · Magpie'}</option>)}
        </select>
        <select value={model} aria-label="侧聊模型" disabled={busy} onChange={e => setModel(e.target.value)}>
          <option value="">{pending === 'models' ? '读取中…' : '默认模型'}</option>
          {model && !models.some(m => m.id === model) && <option value={model}>{model}</option>}
          {models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <button title="读取侧聊模型" disabled={busy || !agent} onClick={() => run('models')}><RefreshCw size={14} /></button>
      </div>
      <div className="sideHistory" ref={scroll} onScroll={e => {
        const el = e.currentTarget
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36
      }}>
        {chat && !chat.turns.length && (
          <div className="sideEmpty">
            {isWindows ? <strong>独立讨论</strong> : <>
              <MessagesSquare size={23} /><strong>独立讨论这个任务</strong>
              单独发起咨询，不打断当前任务。建议可加入主对话草稿，由你确认发送。
            </>}
          </div>
        )}
        {chat?.turns.map((turn, i) => {
          const live = i === chat.turns.length - 1 && chat.running
          return <div className="sideTurn" key={i}>
            <SentQuotes quotes={turn.quotes} />
            <div className="sideQuestion">{turn.question}</div>
            <strong>{turn.name}{turn.model && metaGap + turn.model}</strong>
            {turn.completions && <BrowserCompletions titles={turn.completions} />}
            {(turn.reply || live) && <div className="sideReply">{turn.reply}{live && '…'}</div>}
            {turn.error && <div role="alert">{turn.error}</div>}
            {turn.reply && !turn.error && !live &&
              <button onClick={() => onInsert(drafts.advice + turn.reply)}>
                <ArrowLeftToLine size={13} />加入主对话草稿
              </button>}
            {turn.error && !draft && !quotes?.length && !busy &&
              <button onClick={() => { sideDraft.edit({ text: turn.question, quotes: turn.quotes }); input.current?.focus() }}>重新编辑</button>}
          </div>
        })}
      </div>
      {error && <div role="alert">{error}</div>}
      {confirm ? <div className="row">
        <button onClick={() => run('clear')}>确认清空侧聊</button>
        <button onClick={() => setConfirm(false)}>取消</button>
      </div> : <div className="row">
        <label><input type="checkbox" checked={context} onChange={e => setContext(e.target.checked)} />任务上下文</label>
        <span className="spacer" />
        <button disabled={busy || !chat?.turns.length} title="清空侧聊" onClick={() => setConfirm(true)}>
          <Trash2 size={14} />
        </button>
      </div>}
      <div className="sideInput">
        <QuoteDraft quotes={quotes} change={quotes => sideDraft.edit({ quotes })} />
        <textarea ref={input} value={draft} maxLength={12000} disabled={pending === 'send'}
          onChange={e => sideDraft.edit({ text: e.target.value })} aria-label="侧聊问题" placeholder={isWindows ? '提问' : '向侧聊 Agent 提问…'}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !composing(e.nativeEvent)) {
              e.preventDefault()
              void run('send')
            }
          }} />
        <div className="row">
          {isWindows ? <span title="将注释、已选资料和最近 4 轮侧聊发送给所选助手">含注释、所选资料和近 4 轮侧聊</span>
            : <span>注释、勾选的资料与最近 4 轮侧聊会发给所选 Agent。</span>}
          {chat?.running
            ? <button className="secondary" title="停止侧聊" onClick={() => run('stop')}><Square size={14} /></button>
            : <button className="primary" title="发送侧聊" disabled={!ready} onClick={() => run('send')}>
                <ArrowUp size={16} />
              </button>}
        </div>
      </div>
    </section>
  )
}
