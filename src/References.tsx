import { ui } from './i18n'
import { fileQuote } from './prompts'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { FileText, BookOpen } from 'lucide-react'
import type { ReferenceList, Task } from '../desktop/shared'
import './references.css'

export const pathMention = (path: string) => '@' + (/^[\p{L}\p{N}._/-]+$/u.test(path) ? path : JSON.stringify(path))

export type TextSelection = { start: number; end: number }

export function quotedText(file: string, visible: string, selection?: TextSelection, dirty = false) {
  const excerpt = selection ? visible.slice(selection.start, selection.end) : visible
  if (!excerpt || excerpt.length > 16000) return
  const start = selection ? visible.slice(0, selection.start).split('\n').length : 1
  const end = start + excerpt.replace(/\n$/, '').split('\n').length - 1
  return fileQuote(file, excerpt, dirty, selection ? start : undefined, end)
}

export function useReferenceMenu(task: Pick<Task, 'id' | 'cwd' | 'archived'>, text: string, insert: (value: string) => void,
  input: RefObject<HTMLTextAreaElement | null>, load?: () => Promise<ReferenceList>) {
  const [selection, select] = useState<{ text: string; cursor: number }>()
  const [selected, choose] = useState(0)
  const [dismissed, dismiss] = useState(false)
  const [result, set] = useState<ReferenceList>()
  const [error, fail] = useState(false)
  const popup = useRef<HTMLDivElement>(null)
  const cursor = selection?.text === text ? selection.cursor : -1
  const match = cursor < 0 || !task.cwd || task.archived || (cursor < text.length && !/\s/.test(text[cursor])) ? null :
    /(?:^|[\s（(，。；：、]|[\p{Script=Han}])@([^\s@"<>]{0,128})$/u.exec(text.slice(0, cursor))
  const query = match?.[1].toLowerCase()
  const active = query !== undefined && !dismissed
  function track(el: HTMLTextAreaElement) {
    select(el.selectionStart === el.selectionEnd ? { text: el.value, cursor: el.selectionStart } : undefined)
  }
  useEffect(() => { choose(0); dismiss(false) }, [text, cursor])
  useEffect(() => {
    if (!active) { set(undefined); fail(false); return }
    let current = true
    const timer = setTimeout(() => {
      const result = load ? load() : window.relay.call<ReferenceList>('fileReferences', { id: task.id })
      void result
        .then(data => { if (current) set(data) }, () => { if (current) fail(true) })
    }, 80)
    return () => { current = false; clearTimeout(timer) }
  }, [active, task.id, task.cwd])
  const paths = useMemo(() => {
    if (!result || query === undefined) return []
    const matches = result.paths.filter(path => path.toLowerCase().includes(query))
    const rank = (path: string) => {
      const name = path.split('/').at(-1)!.toLowerCase()
      return name === query ? 0 : name.startsWith(query) ? 1 : 2
    }
    if (query) matches.sort((a, b) => rank(a) - rank(b))
    return matches.slice(0, 20)
  }, [result, query])
  const index = active ? Math.min(selected, paths.length - 1) : -1
  useEffect(() => {
    popup.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [index, paths])
  function accept(path: string) {
    const el = input.current
    if (!el || !match || !active || el.value !== text || el.selectionStart !== cursor || el.selectionEnd !== cursor) return
    const head = text.slice(0, cursor - match[1].length - 1) + pathMention(path)
    const suffix = text.slice(cursor)
    const value = head + (suffix || ' ')
    insert(value)
    select(undefined)
    requestAnimationFrame(() => {
      if (el.isConnected && el.value === value) el.setSelectionRange(head.length + 1, head.length + 1)
    })
  }
  function key(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!active || event.nativeEvent.isComposing || event.shiftKey ||
        !['ArrowUp', 'ArrowDown', 'Escape', 'Tab', 'Enter'].includes(event.key)) return false
    const loading = !result && !error
    if (index < 0 && event.key !== 'Escape' && !(event.key === 'Enter' && loading)) return false
    event.preventDefault(); event.stopPropagation()
    if (event.key === 'Escape') dismiss(true)
    else if (index >= 0 && (event.key === 'Enter' || event.key === 'Tab')) accept(paths[index])
    else if (index >= 0) choose((index + paths.length + (event.key === 'ArrowDown' ? 1 : -1)) % paths.length)
    return true
  }
  const menu = active && <div className="agentCommands referenceMenu" ref={popup} role="listbox" aria-label={ui('工作区引用')}>
    <div className="referenceLabel">{ui('工作区文件与技能 · 仅插入路径')}{result?.truncated && ui(' · 已限制列表范围')}</div>
    {paths.map((path, i) => {
      const skill = path.startsWith('.') && path.endsWith('/SKILL.md')
      const Icon = skill ? BookOpen : FileText
      return <button key={path} title={path} role="option" tabIndex={-1} aria-selected={index === i}
        id={'reference-' + i} onMouseDown={e => e.preventDefault()} onClick={() => accept(path)}>
        <Icon size={14}/><b>{skill ? ui('技能 · ') + path.split('/')[2] : path.split('/').at(-1)}</b>
        {path.includes('/') && <span>{path}</span>}
      </button>
    })}
    {!paths.length && <div className="referenceLabel">{error ? ui('无法列出工作区文件') : !result ? ui('正在查找…') : ui('没有匹配项')}</div>}
  </div>
  return { key, track, blur: () => select(undefined), menu, index }
}
