import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { DraftImage } from '../desktop/shared'
import { useImages } from './images'

export type LocalDraft = { quotes?: string[]; version: string; text: string; images: DraftImage[] }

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
    <p>无法读取本地草稿。</p>
    <button className="secondary" onClick={() => setError(false)}>重新读取</button>
  </div>
  return draft ? children(draft) : null
}

export function useDraft(id: string, initial: LocalDraft, toast: (text: string) => void) {
  const [text, set] = useState(initial.text)
  const [quotes, setQuotes] = useState(initial.quotes)
  const attachments = useImages(toast, initial.images)
  const saved = useRef(initial)
  const images = attachments.images
  // Enqueue the write before navigation or a send. Edits made while a send is
  // in flight get another version and cannot be erased by its acknowledgement.
  useLayoutEffect(() => {
    const prev = saved.current
    if (prev.text === text && prev.quotes === quotes && prev.images === images) return
    const version = crypto.randomUUID()
    saved.current = { version, text, images, quotes }
    void window.relay.call('draft', {
      action: 'save', id, text, version,
      quotes: prev.quotes === quotes ? undefined : quotes,
      images: prev.images === images ? undefined : images,
    }).catch(() => {
      if (saved.current.version === version) {
        saved.current = initial
        toast('草稿未能保存，请先复制内容。')
      }
    })
  }, [text, images, quotes, id, initial, toast])
  return { text, set, attachments, saved, quotes, setQuotes }
}
