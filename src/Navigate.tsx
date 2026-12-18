import { ui, uiLabel } from './i18n'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp, CornerDownLeft, Folder, MessageSquare, Search, X, type LucideIcon } from 'lucide-react'
import type { Project, Task } from '../desktop/shared'
import { taskStatus } from '../desktop/taskStatus'
import { recentFirst } from './Sessions'
import './navigate.css'

type Action = { name: string; icon: LucideIcon; detail: string; run: () => void; keywords?: string }

export function Palette({ tasks, projects, actions, open, choose, close }: {
  tasks: Task[]
  projects: Project[]
  actions: Action[]
  open: (t: Task) => void
  choose: (id: string) => void
  close: () => void
}) {
  const [query, edit] = useState('')
  const [index, select] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const names = new Map(projects.map(p => [p.id, p.name]))
  const words = query.trim().toLowerCase().split(/\s+/)
  const entries: Action[] = [
    ...actions,
    ...projects.map(p => ({ name: p.name, icon: Folder, detail: ui('项目'), keywords: p.path, run: () => choose(p.id) })),
    ...[...tasks].sort(recentFirst).map(t => ({
      name: t.title, icon: MessageSquare, run: () => open(t),
      detail: (names.get(t.project) ?? ui('独立聊天')) + ' · AG-' + t.seq + ' · ' + uiLabel(taskStatus(t).label),
      keywords: ['AG-' + String(t.seq).padStart(3, '0'), t.branch, t.pr && '#' + t.pr.number].join(' '),
    })),
  ]
  const results = entries.filter(item => {
    const text = [item.name, item.detail, item.keywords].join(' ').toLowerCase()
    return words.every(w => text.includes(w))
  }).slice(0, 60)
  const current = Math.min(index, results.length - 1)
  const run = (item: Action) => { close(); item.run() }
  useEffect(() => { dialog.current?.showModal() }, [])
  useLayoutEffect(() => {
    dialog.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [current, query])
  return <dialog className="navPalette" ref={dialog} aria-label={ui('命令面板')} onClose={close}
    onMouseDown={e => { if (e.target === dialog.current) close() }}>
    <div className="row">
      <Search size={17} />
      <input autoFocus value={query} placeholder={ui('搜索操作、项目、分支或会话…')} aria-label={ui('搜索命令')}
        role="combobox" aria-controls="commandResults" aria-expanded="true" autoComplete="off"
        aria-activedescendant={current >= 0 ? 'nav-' + current : undefined}
        onChange={e => { edit(e.target.value); select(0) }} onKeyDown={e => {
          if (e.nativeEvent.isComposing || current < 0) return
          if (e.key === 'Enter') { e.preventDefault(); run(results[current]) }
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            select((current + results.length + (e.key === 'ArrowUp' ? -1 : 1)) % results.length)
          }
        }} />
      <button onClick={close}><kbd>Esc</kbd></button>
    </div>
    <div id="commandResults" role="listbox">
      {results.map((item, i) => <button key={i} role="option" id={'nav-' + i}
        aria-selected={i === current} onClick={() => run(item)}>
        <item.icon size={16} /><span>{item.name}</span><small>{item.detail}</small>
        {i === current && <CornerDownLeft size={13} />}
      </button>)}
      {!results.length && <div className="blank">{ui('没有匹配的操作或会话')}</div>}
    </div>
  </dialog>
}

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
          if (node.parentElement?.closest('button, .agent, summary .toolTitle')) continue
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
    const observer = new MutationObserver(() => {
      if (!term || timer) return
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
    <input ref={input} type="text" autoFocus value={query} aria-label={ui('查找对话内容')}
      onChange={e => { edit(e.target.value); select(0) }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1) }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() }
      }} />
    <span>{current + 1} / {matches.length}{matches.length === 2000 ? '+' : ''}</span>
    <button title={ui('上一个结果')} onClick={() => step(-1)} disabled={!matches.length}><ChevronUp size={15} /></button>
    <button title={ui('下一个结果')} onClick={() => step(1)} disabled={!matches.length}><ChevronDown size={15} /></button>
    <button title={ui('关闭查找')} onClick={close}><X size={15} /></button>
  </div>
}
