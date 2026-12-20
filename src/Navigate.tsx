import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import './navigate.css'

export function FindInChat({ content, pause, close }: {
  content: RefObject<HTMLDivElement | null>
  pause: () => void
  close: () => void
}) {
  const [query, edit] = useState('')
  const [index, select] = useState(0)
  const [matches, setMatches] = useState<Range[]>([])
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const root = content.current!
    const term = query.toLowerCase()
    function find() {
      const hits: Range[] = []
      if (term) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        let node
        while ((node = walker.nextNode()) && hits.length < 2000) {
          if (node.parentElement?.closest('button, .agent, summary .toolTitle, .turnTime, .replyActions')) continue
          const value = node.nodeValue!.toLowerCase()
          for (let i = value.indexOf(term); i >= 0 && hits.length < 2000; i = value.indexOf(term, i + term.length)) {
            if (i + term.length > node.nodeValue!.length) break
            const range = document.createRange()
            range.setStart(node, i)
            range.setEnd(node, i + term.length)
            hits.push(range)
          }
        }
      }
      setMatches(hits)
      CSS.highlights.set('abf-hits', new Highlight(...hits))
    }
    find()
    let timer = 0
    const observer = new MutationObserver(changes => {
      if (!term || timer || changes.every(change => change.target.parentElement?.closest('.turnTime'))) return
      timer = window.setTimeout(() => { timer = 0; find() }, 200)
    })
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      clearTimeout(timer)
      CSS.highlights.delete('abf-hits')
    }
  }, [query, content])
  const current = matches.length ? index % matches.length : -1
  const hit = matches[current]
  const last = useRef<{ node: Node; start: number } | undefined>(undefined)
  useLayoutEffect(() => {
    if (!hit) { last.current = undefined; return }
    const node = hit.startContainer
    CSS.highlights.set('abf-current', new Highlight(hit))
    if (last.current?.node !== node || last.current.start !== hit.startOffset) {
      last.current = { node, start: hit.startOffset }
      pause()
      let el = node.parentElement
      while (el && el !== content.current) {
        if (el instanceof HTMLDetailsElement) el.open = true
        el = el.parentElement
      }
      const viewport = content.current!.parentElement!
      node.parentElement?.scrollIntoView({ block: 'center' })
      const offset = hit.getBoundingClientRect().top - viewport.getBoundingClientRect().top
      viewport.scrollTop += offset - viewport.clientHeight * 0.45
    }
    return () => { CSS.highlights.delete('abf-current') }
  }, [hit])
  const step = (n: number) => matches.length && select((current + n + matches.length) % matches.length)
  return <div className="row chatFind">
    <Search size={14} />
    <input ref={input} type="text" autoFocus value={query} aria-label="查找对话内容"
      onChange={e => { edit(e.target.value); select(0) }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1) }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() }
      }} />
    <span>{current + 1} / {matches.length}{matches.length === 2000 ? '+' : ''}</span>
    <button title="上一个结果" onClick={() => step(-1)} disabled={!matches.length}><ChevronUp size={15} /></button>
    <button title="下一个结果" onClick={() => step(1)} disabled={!matches.length}><ChevronDown size={15} /></button>
    <button title="关闭查找" onClick={close}><X size={15} /></button>
  </div>
}
