import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import type { DraftImage, StoredImage } from '../desktop/shared'
import { ImageEditor, imageSource } from './ImageEditor'
import './images.css'

export function SentImages({ id, images }: { id: string; images: StoredImage[] }) {
  const [index, select] = useState<number>()
  return <div className="sentImages">
    {images.map((image, i) => (
      <button key={image.id} type="button" title="查看图片" aria-label={'查看图片 ' + (i + 1)}
        onClick={() => select(i)}><img src={image.preview} alt="附图" /></button>
    ))}
    {index !== undefined && images[index] && <ImageViewer id={id} images={images} index={index} select={select} />}
  </div>
}

function ImageViewer({ id, images, index, select }: {
  id: string; images: StoredImage[]; index: number; select: (index?: number) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const image = images[index]
  const [full, setFull] = useState<string | null>()
  const [actual, setActual] = useState(false)
  useEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    return () => modal.close()
  }, [])
  useLayoutEffect(() => {
    let current = true
    setActual(false)
    setFull(undefined)
    void window.relay.call<string | null>('messageImage', { id, imageId: image.id }).then(
      data => { if (current) setFull(data ? imageSource(data) : null) },
      () => { if (current) setFull(null) },
    )
    return () => { current = false }
  }, [id, image.id])
  return createPortal(
    <dialog ref={dialog} className="imageEditor imageViewer" aria-label="查看图片" onClose={() => select()}
      onKeyDown={e => {
        if (e.key === 'ArrowLeft' && index > 0) select(index - 1)
        if (e.key === 'ArrowRight' && index + 1 < images.length) select(index + 1)
      }}>
      <div className="imageBar">
        <button title="关闭" onClick={() => dialog.current?.close()}><X /></button>
        {images.length > 1 && <>
          <button title="上一张" disabled={!index} onClick={() => select(index - 1)}><ChevronLeft /></button>
          <span>{index + 1} / {images.length}</span>
          <button title="下一张" disabled={index + 1 === images.length} onClick={() => select(index + 1)}><ChevronRight /></button>
        </>}
        <span role="status">{full === undefined ? '正在加载…' : full === null ? '仅有缩略图' : ''}</span>
        <button style={{ marginLeft: 'auto' }} onClick={() => setActual(!actual)}>{actual ? '适应窗口' : '100%'}</button>
      </div>
      <div className="imageStage" onClick={e => {
        if (e.target === e.currentTarget) dialog.current?.close()
        else setActual(!actual)
      }}>
        <img key={image.id} src={full || image.preview} alt={'附图 ' + (index + 1)} className={actual ? 'actualSize' : ''}
          onError={() => { if (full) setFull(null) }} />
      </div>
    </dialog>, document.body,
  )
}

function encode(canvas: HTMLCanvasElement): DraftImage {
  const thumb = document.createElement('canvas')
  const scale = Math.min(1, 160 / Math.max(canvas.width, canvas.height))
  thumb.width = Math.max(1, Math.round(canvas.width * scale))
  thumb.height = Math.max(1, Math.round(canvas.height * scale))
  const ctx = thumb.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, thumb.width, thumb.height)
  ctx.drawImage(canvas, 0, 0, thumb.width, thumb.height)
  const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
  let transparent = false
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] !== 255) { transparent = true; break }
  }
  const data = canvas.toDataURL(transparent ? 'image/png' : 'image/jpeg', 0.93).split(',')[1]
  if (data.length > 12000000) throw Error('图片过大，请缩小尺寸后重试。')
  return { preview: thumb.toDataURL('image/jpeg', 0.75), data }
}

async function prepare(file: File): Promise<DraftImage> {
  if (!/^image\/(png|jpeg|webp|gif)$/i.test(file.type) || file.size > 20 * 1024 * 1024)
    throw Error('请选择不超过 20 MB 的 PNG、JPEG、WebP 或 GIF 图片。')
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return encode(canvas)
  } finally {
    bitmap.close()
  }
}

export function useImages(toast: (s: string) => void, initial: DraftImage[] = []) {
  const [images, update] = useState<DraftImage[]>(initial)
  const [editing, edit] = useState<DraftImage>()
  const [loading, setLoading] = useState(false)
  const pending = useRef(false)
  const picker = useRef<HTMLInputElement>(null)
  async function add(files: File[]) {
    if (!files.length) return false
    if (pending.current || images.length + files.length > 4) {
      toast(pending.current ? '请等待图片处理完成。' : '每条消息最多添加 4 张图片。')
      return false
    }
    pending.current = true
    setLoading(true)
    try {
      const batch: DraftImage[] = []
      for (const file of files) batch.push(await prepare(file))
      update((current) => [...current, ...batch])
      return true
    } catch (err) {
      toast(err instanceof DOMException ? '无法读取图片。' : (err as Error).message)
      return false
    } finally {
      pending.current = false
      setLoading(false)
    }
  }
  const props: HTMLAttributes<HTMLElement> = {
    onPaste(event) {
      const files = Array.from(event.clipboardData.files).filter((f) => f.type.startsWith('image/'))
      if (files.length) {
        event.preventDefault()
        void add(files)
      }
    },
    onDragOver(event) {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault()
    },
    onDrop(event) {
      if (!event.dataTransfer.files.length) return
      event.preventDefault()
      void add(Array.from(event.dataTransfer.files))
    },
  }
  const thumbnails = (
    <>
      {editing && images.includes(editing) && <ImageEditor image={editing} close={() => edit(undefined)}
        save={(canvas) => {
          const next = encode(canvas)
          update(all => all.map(item => item === editing ? next : item))
          edit(undefined)
        }} />}
      <input hidden style={{display:'none'}} type="file" ref={picker} multiple
        accept="image/png,image/jpeg,image/webp,image/gif"
        onChange={(event) => {
          void add(Array.from(event.target.files ?? []))
          event.target.value = ''
        }} />
      {(images.length > 0 || loading) && (
        <div className="draftImages">
          {images.map((image, index) => (
            <div className="draftThumb" key={index}>
              <button type="button" title="编辑图片" aria-label={'编辑图片 ' + (index + 1)}
                onClick={() => edit(image)}><img src={image.preview} alt="" /></button>
              <button type="button" className="removeImage" aria-label={'移除图片 ' + (index + 1)}
              onClick={() => update((all) => all.filter((i) => i !== image))}>
                <X size={15} />
              </button>
            </div>
          ))}
          {loading && <span>正在处理图片…</span>}
        </div>
      )}
    </>
  )
  return { images, loading, props, thumbnails, add, pick: () => picker.current?.click(),
    clear: () => update((all) => all.filter((i) => !images.includes(i))) }
}
