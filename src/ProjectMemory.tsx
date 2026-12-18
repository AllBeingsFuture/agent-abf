import { ui } from './i18n'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, Trash2, X } from 'lucide-react'
import type { Project, Task } from '../desktop/shared'
import './ProjectMemory.css'

type Note = { text: string; enabled: boolean; version: string; name: string; limit: number }

export function ProjectMemory({ t, project }: { t?: Task; project?: Project }) {
  const id = t?.project ?? project?.id
  if (!id || id === 'chat') return null
  return <MemoryButton key={id} id={id} t={t} />
}

function MemoryButton({ id, t }: { id: string; t?: Task }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="secondary memoryButton" onClick={() => setOpen(true)}>
      <BookOpen />{ui('项目记忆')}
    </button>
    {open && createPortal(<MemoryEditor id={id} t={t} close={() => setOpen(false)} />, document.body)}
  </>
}

function MemoryEditor({ id, t, close }: { id: string; t?: Task; close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const [note, setNote] = useState<Note>()
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  const fail = (e: Error) => setError(e.message.split('Error: ').at(-1) || ui('未能更新项目记忆。'))

  useEffect(() => {
    const el = modal.current!
    el.showModal()
    void window.relay.call<Note>('projectMemory', { project: id, action: 'read' }).then(setNote, fail)
    return () => el.close()
  }, [id])

  async function apply(action: 'save' | 'delete') {
    if (busy || !note) return
    setBusy(true)
    try {
      await window.relay.call('projectMemory', {
        action, project: id, version: note.version,
        ...action === 'save' && { text: note.text, enabled: note.enabled },
      })
      close()
    } catch (e) {
      fail(e as Error)
      setBusy(false)
    }
  }

  function append(message: string) {
    if (!note || !t) return
    const prefix = (note.text.trimEnd() + '\n\nAG-' + t.seq + ' · ').trimStart()
    const room = note.limit - prefix.length
    if (room < 1) return setError(ui('请先精简笔记，留出空间。'))
    const excerpt = message.slice(0, room).replace(/[\uD800-\uDBFF]$/, '')
    setError(excerpt.length < message.length ? ui('空间不足，仅摘录了开头部分，请核对。') : '')
    const text = prefix + excerpt
    setNote({ ...note, text })
    input.current?.focus()
    requestAnimationFrame(() => input.current?.setSelectionRange(prefix.length, text.length))
  }

  return <dialog className="projectMemory" ref={modal} aria-label={ui('项目记忆')}
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <div className="row">
      <BookOpen size={17} />
      <h3>{ui('项目记忆')}</h3>
      <span className="memoryProject">{note?.name}</span>
      <span className="spacer" />
      <button aria-label={ui('关闭项目记忆')} onClick={close} disabled={busy}><X size={17} /></button>
    </div>
    {note && <>
      <div className="row">
        {t && (['user', 'agent'] as const).map(role => {
          const message = t.messages.findLast(m => m.role === role && m.text.trim())?.text.trim()
          return message && <button key={role} className="secondary" disabled={busy || deleting}
            onClick={() => append(message)}>
            {role === 'user' ? ui('摘录最近需求') : ui('摘录最近回复')}
          </button>
        })}
        <span className="spacer" />
        <small>{note.text.length} / {note.limit}</small>
      </div>
      <textarea ref={input} aria-label={ui('项目笔记')} spellCheck={false} disabled={busy || deleting}
        placeholder={ui('记录项目架构、技术选型、团队约定和常用测试命令。\n\n只保存你确认过的内容，请勿写入密钥。')}
        value={note.text} maxLength={note.limit} onChange={e => {
          setError('')
          setNote({ ...note, text: e.target.value })
        }} />
      <label className="row">
        <input type="checkbox" checked={note.enabled} disabled={busy || deleting}
          onChange={e => setNote({ ...note, enabled: e.target.checked })} />
        {ui('随本项目后续请求发送给 Agent')}
      </label>
      <small>{ui('笔记保存在本机。勾选后，本项目的规划、执行、审查及交接也会携带笔记。停用或删除无法撤回已发送的内容。')}</small>
    </>}
    {error && <div role="alert">{error}</div>}
    {note && <div className="row">
      {deleting ? <>
        <strong>{ui('删除这个项目的全部笔记？')}</strong>
        <span className="spacer" />
        <button className="secondary" disabled={busy} onClick={() => setDeleting(false)}>{ui('取消')}</button>
        <button className="secondary memoryDelete" disabled={busy} onClick={() => apply('delete')}>{ui('确认删除')}</button>
      </> : <>
        {note.version && <button className="memoryDelete" disabled={busy} onClick={() => setDeleting(true)}>
          <Trash2 size={15} />{ui('删除笔记')}
        </button>}
        <span className="spacer" />
        <button className="secondary" disabled={busy} onClick={close}>{ui('取消')}</button>
        <button className="primary" disabled={busy || !note.text.trim()} onClick={() => apply('save')}>
          {note.enabled ? ui('保存并启用') : ui('仅保存到本机')}
        </button>
      </>}
    </div>}
  </dialog>
}
