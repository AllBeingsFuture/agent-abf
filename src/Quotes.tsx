import { useEffect, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { MessageSquareText, X } from 'lucide-react'
import './quotes.css'

export type QuoteAction = (text: string, side?: boolean) => void

export function SelectionMenu({ root, quote }: { root: RefObject<HTMLDivElement | null>; quote: QuoteAction }) {
  const [selection, show] = useState<{ text: string; x: number; y: number }>()
  useEffect(() => {
    function hide() { show(undefined) }
    function update() {
      const s = window.getSelection()
      if (!s?.rangeCount || s.isCollapsed) return hide()
      const range = s.getRangeAt(0)
      const node = range.commonAncestorContainer
      const article = (node instanceof Element ? node : node.parentElement)?.closest('.replyTurn article')
      if (!article || !root.current?.contains(article)) return hide()
      const text = s.toString().trim()
      const rect = range.getClientRects()[0]
      if (!text || !rect) return hide()
      const viewport = root.current.parentElement!.getBoundingClientRect()
      const top = Math.max(rect.top, viewport.top)
      show({ text, x: Math.max(8, Math.min(rect.left - 14, window.innerWidth - 242)), y: top - 40 })
    }
    function key(e: KeyboardEvent) { if (e.key === 'Escape') hide() }
    document.addEventListener('selectionchange', update)
    document.addEventListener('keydown', key)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      document.removeEventListener('selectionchange', update)
      document.removeEventListener('keydown', key)
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [root])
  if (!selection) return null
  function choose(side: boolean) {
    window.getSelection()?.removeAllRanges()
    quote(selection!.text, side)
    show(undefined)
  }
  return createPortal(<div className="quoteMenu" role="group" aria-label="引用选中文字"
    style={{ left: selection.x, top: selection.y }} onMouseDown={e => e.preventDefault()}>
    <button onClick={() => choose(false)}>添加到对话</button>
    <button onClick={() => choose(true)}>在侧边聊天中提问</button>
  </div>, document.body)
}

export function QuoteDraft({ quotes, change }: { quotes?: string[]; change: (quotes: string[]) => void }) {
  if (!quotes?.length) return null
  return <div className="quoteDraft">
    {quotes.map((text, i) => <div className="quoteChip" key={i}>
      <MessageSquareText size={14} />
      <span title={text}>{text}</span>
      <button title="移除注释" onClick={() => change(quotes.filter((_, n) => i !== n))}><X size={14} /></button>
    </div>)}
  </div>
}

export function SentQuotes({ quotes }: { quotes?: string[] }) {
  if (!quotes?.length) return null
  return <details className="sentQuotes">
    <summary><MessageSquareText size={14} />{quotes.length} 条注释</summary>
    {quotes.map((text, i) => <blockquote key={i}>{text}</blockquote>)}
  </details>
}
