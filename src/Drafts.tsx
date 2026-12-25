import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import type { DraftImage, Message } from '../desktop/shared'
import { useImages } from './images'
import { drafts } from './prompts'
import { fileManager } from './platform'

type SideDraft = { quotes?: string[]; version: string; text: string }
export type LocalDraft = SideDraft & { images: DraftImage[]; side?: SideDraft }

export function DraftGate({ id, children }: { id: string; children: (value: LocalDraft) => ReactNode }) {
  const [draft, setDraft] = useState<LocalDraft>()
  const [error, setError] = useState(false)
  useEffect(() => {
    if (error) return
    let current = true
    void window.relay.call<LocalDraft>('draft', { action: 'load', id, includeSide: id !== 'new-chat' })
      .then(d => { if (current) setDraft(d) }, () => { if (current) setError(true) })
    return () => { current = false }
  }, [id, error])
  if (error) return <div className="empty">
    <p>无法读取本地草稿。</p>
    <button className="secondary" onClick={() => setError(false)}>重新读取</button>
  </div>
  return draft ? children(draft) : null
}

export function useSideDraft(id: string, initial: SideDraft | undefined, toast: (text: string) => void) {
  const [draft, set] = useState<SideDraft>(() => initial ?? { version: '', text: '' })
  useLayoutEffect(() => {
    if (!draft.version || draft === initial) return
    void window.relay.call('draft', { action: 'save', side: true, id, ...draft, quotes: draft.quotes ?? [] })
      .catch(() => toast('侧聊草稿未能保存，请先复制内容。'))
  }, [draft, id, initial, toast])
  return {
    ...draft,
    edit(change: Partial<Pick<SideDraft, 'text' | 'quotes'>>) {
      const version = crypto.randomUUID()
      set(prev => ({ ...prev, ...change, version }))
    },
    sent() {
      set(prev => prev.version === draft.version ? { version: '', text: '' } : prev)
    },
  }
}

export function useComposer(initial: Pick<LocalDraft, 'text' | 'images'>, toast: (text: string) => void) {
  const [text, set] = useState(initial.text)
  const input = useRef<HTMLTextAreaElement>(null)
  const attachments = useImages(toast, initial.images)
  function append(value: string) {
    set(draft => (draft ? draft + '\n' : '') + value + '\n')
    input.current?.focus()
  }
  const composerProps: HTMLAttributes<HTMLElement> = {
    onPaste(event) {
      const files = Array.from(event.clipboardData.files).filter(f => f.type.startsWith('image/'))
      if (files.length) {
        event.preventDefault()
        void attachments.add(files)
      }
    },
    onDragOver(event) {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault()
    },
    onDrop(event) {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      const paths: string[] = []
      const images: File[] = []
      for (const item of event.dataTransfer.items) {
        if (item.kind !== 'file') continue
        const file = item.getAsFile()
        // Finder folders can have image extensions and matching MIME types.
        if (file?.type.startsWith('image/') && !item.webkitGetAsEntry()?.isDirectory) {
          images.push(file)
          continue
        }
        const path = file && window.relay.getPathForFile(file)
        if (path) paths.push(path)
        else toast('无法获取本地路径，请从' + fileManager + '拖入文件或文件夹。')
      }
      if (paths.length) append(drafts.paths(paths))
      if (images.length) void attachments.add(images)
    },
  }
  return { text, set, input, append, attachments, composerProps }
}

export function useDraft(id: string, initial: LocalDraft, toast: (text: string) => void) {
  const composer = useComposer(initial, toast)
  const { text, attachments } = composer
  const [quotes, setQuotes] = useState(initial.quotes)
  const saved = useRef(initial)
  const confirmed = useRef<LocalDraft | undefined>(initial)
  const images = attachments.images
  function beginSend() {
    // The desktop can consume this version before we receive the acknowledgement.
    // Include attachments and quotes in the first edit made during that interval.
    confirmed.current = undefined
    return saved.current.version
  }
  // Enqueue the write before navigation or a send. Edits made while a send is
  // in flight get another version and cannot be erased by its acknowledgement.
  useLayoutEffect(() => {
    const prev = saved.current
    if (prev.text === text && prev.quotes === quotes && prev.images === images) return
    const next = { version: crypto.randomUUID(), text, images, quotes }
    saved.current = next
    const base = confirmed.current
    void window.relay.call('draft', {
      action: 'save', id, text, version: next.version,
      quotes: base && base.quotes === quotes && prev.quotes === quotes ? undefined : quotes ?? [],
      images: base?.images === images && prev.images === images ? undefined : images,
    }).then(() => {
      if (saved.current === next && confirmed.current === base) confirmed.current = next
    }, () => {
      if (saved.current === next) {
        confirmed.current = undefined
        toast('草稿未能保存，请先复制内容。')
      }
    })
  }, [text, images, quotes, id, toast])
  async function restore(message: Message) {
    const before = saved.current
    if (message.draftText === undefined) return
    if (before.text || before.quotes?.length || before.images.length || attachments.loading)
      return toast('请先处理当前草稿，再恢复这条消息。')
    try {
      const batch = await Promise.all((message.images ?? []).map(async ({ id: imageId, preview }) => {
        const data = await window.relay.call<string | null>('messageImage', { id, imageId })
        if (!data) throw Error('图片已不可用。')
        return { data, preview }
      }))
      if (saved.current !== before || !attachments.restore(batch)) return toast('草稿已更改，未覆盖当前内容。')
      composer.set(message.draftText)
      setQuotes(message.quotes)
      composer.input.current?.focus()
    } catch {
      toast('无法恢复完整图片，未更改当前草稿。')
    }
  }
  return { ...composer, saved, beginSend, quotes, setQuotes, restore }
}
