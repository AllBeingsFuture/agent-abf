import { ui } from './i18n'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronUp, ChevronDown, Pencil, X } from 'lucide-react'
import type { DraftImage, Followup } from '../desktop/shared'
import { useImages } from './images'

export type LocalDraft = { version: string; text: string; images: DraftImage[] }

export function DraftGate({ id, children }: { id: string; children: (value: LocalDraft) => ReactNode }) {
  const [draft, setDraft] = useState<LocalDraft>()
  const [error, setError] = useState(false)
  useEffect(() => {
    if (error) return
    let current = true
    void window.relay.call<LocalDraft>('draft', { action: 'load', id })
      .then(d => { if (current) setDraft(d) }, () => { if (current) setError(true) })
    return () => { current = false }
  }, [id, error])
  if (error) return <div className="empty">
    <p>{ui('无法读取本地草稿。')}</p>
    <button className="secondary" onClick={() => setError(false)}>{ui('重新读取')}</button>
  </div>
  return draft ? children(draft) : null
}

export function useDraft(id: string, initial: LocalDraft, toast: (text: string) => void) {
  const [text, set] = useState(initial.text)
  const attachments = useImages(toast, initial.images)
  const saved = useRef(initial)
  const images = attachments.images
  // Enqueue the write before navigation or a send. Edits made while a send is
  // in flight get another version and cannot be erased by its acknowledgement.
  useLayoutEffect(() => {
    const prev = saved.current
    if (prev.text === text && prev.images === images) return
    const version = crypto.randomUUID()
    saved.current = { version, text, images }
    void window.relay.call('draft', {
      action: 'save', id, text, version, images: prev.images === images ? undefined : images,
    }).catch(() => {
      if (saved.current.version === version) {
        saved.current = initial
        toast(ui('草稿未能保存，请先复制内容。'))
      }
    })
  }, [text, images, id, initial, toast])
  return { text, set, attachments, saved }
}

export function Queue({ items, action }: {
  items: Followup[]
  action: (op: string, data: object) => Promise<unknown>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [editing, choose] = useState('')
  const [text, set] = useState('')
  const [pending, setPending] = useState(false)
  const active = items.find(item => item.id === editing)
  async function edit() {
    if (!active || !text.trim() || pending) return
    setPending(true)
    if (await action('editQueue', { key: active.id, action: 'edit', text })) dialog.current?.close()
    setPending(false)
  }
  return <>
    {!!items.length && <div className="followups">
      {items.map((item, index) => <div key={item.id} className="row">
        <span>{item.sender ? ui('来自 AG-') + item.sender : ui('待发送 ') + (index + 1)}</span>
        <div title={item.text}>{item.images?.length ? ui('[图片] ') : ''}{item.text}</div>
        {!item.sender && <>
          {items.length > 1 && <>
            <button title={ui('上移')} disabled={!index || !!items[index - 1].sender}
              onClick={() => action('editQueue', { key: item.id, action: 'up', neighbor: items[index - 1].id })}>
              <ChevronUp size={15} />
            </button>
            <button title={ui('下移')} disabled={index === items.length - 1 || !!items[index + 1].sender}
              onClick={() => action('editQueue', { key: item.id, action: 'down', neighbor: items[index + 1].id })}>
              <ChevronDown size={15} />
            </button>
          </>}
          <button title={ui('编辑排队消息')} onClick={() => { choose(item.id); set(item.text); dialog.current?.showModal() }}>
            <Pencil size={14} />
          </button>
        </>}
        <button title={ui('取消排队')} onClick={() => action('unqueue', { key: item.id })}><X size={15} /></button>
      </div>)}
    </div>}
    <dialog className="changeComment" ref={dialog} onClose={() => choose('')} aria-label={ui('编辑排队消息')}>
      {editing && <form className="form" onSubmit={e => { e.preventDefault(); void edit() }}>
        <h3>{ui('编辑排队消息')}</h3>
        <p className="hint">{active ? ui('保留原有图片，编辑期间队列继续执行。') : ui('这条消息已出队，可复制上一次编辑的文字。')}</p>
        <textarea aria-label={ui('消息内容')} value={text} onChange={e => set(e.target.value)} autoFocus />
        <div className="row">
          <button type="button" className="secondary" onClick={() => dialog.current?.close()}>{ui('取消')}</button>
          <span className="spacer" />
          <button className="primary" disabled={pending || !active || !text.trim()}>{ui('保存修改')}</button>
        </div>
      </form>}
    </dialog>
  </>
}
