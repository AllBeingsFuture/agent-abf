import { ui } from './i18n'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Download, Eraser, Maximize2, MessageSquarePlus, MoveUpRight, Pencil, Redo2, Undo2, Wand2, X } from 'lucide-react'
import type { DraftImage } from '../desktop/shared'

const tools = [
  ['标注', Pencil], ['箭头', MoveUpRight], ['添加评论', MessageSquarePlus],
  ['移除背景', Wand2], ['擦除', Eraser], ['调整大小', Maximize2],
] as const
type Tool = typeof tools[number][0]
type Point = { x: number; y: number }

// Mark pixels on enqueue so each pixel enters the queue at most once.
function removeRegion(ctx: CanvasRenderingContext2D, point: Point, tolerance: number) {
  const { width, height } = ctx.canvas
  const frame = ctx.getImageData(0, 0, width, height)
  const pixels = frame.data
  const seed = Math.floor(point.y) * width + Math.floor(point.x)
  const [r, g, b] = pixels.subarray(seed * 4, seed * 4 + 3)
  const queue = new Uint32Array(width * height)
  let count = 0
  function visit(i: number) {
    const k = i * 4
    if (!pixels[k + 3] || Math.max(Math.abs(pixels[k] - r), Math.abs(pixels[k + 1] - g),
      Math.abs(pixels[k + 2] - b)) > tolerance) return
    pixels[k + 3] = 0
    queue[count++] = i
  }
  visit(seed)
  for (let j = 0; j < count; j++) {
    const i = queue[j]
    if (i % width) visit(i - 1)
    if (i % width !== width - 1) visit(i + 1)
    if (i >= width) visit(i - width)
    if (i < width * (height - 1)) visit(i + width)
  }
  ctx.putImageData(frame, 0, 0)
}

export function ImageEditor({ image, close, save }: {
  image: DraftImage
  close: () => void
  save: (canvas: HTMLCanvasElement) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const original = useRef<ImageData | null>(null)
  const history = useRef<ImageData[]>([])
  const drag = useRef<{ id: number; point: Point } | null>(null)
  const [index, setIndex] = useState(-1)
  const [tool, select] = useState<Tool>('标注')
  const [color, setColor] = useState('#ff3838')
  const [size, setSize] = useState(5)
  const [radius, setRadius] = useState(32)
  const [tolerance, setTolerance] = useState(35)
  const [comment, setComment] = useState('')
  const [dimensions, setDimensions] = useState([0, 0])
  const [zoom, setZoom] = useState(false)
  const [error, setError] = useState('')
  const frame = history.current[index]
  const context = () => canvas.current!.getContext('2d', { willReadFrequently: true })!

  function record() {
    const { width, height } = canvas.current!
    const list = history.current.slice(0, index + 1)
    list.push(context().getImageData(0, 0, width, height))
    // Bound decoded undo storage, including when resizing large photos.
    let bytes = list.reduce((sum, item) => sum + item.data.byteLength, 0)
    while (bytes > 96 * 1024 * 1024 || list.length > 40) bytes -= list.shift()!.data.byteLength
    history.current = list
    setIndex(list.length - 1)
    setDimensions([width, height])
    setError('')
  }

  useEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    const source = new Image()
    source.onload = () => {
      const c = canvas.current!
      c.width = source.naturalWidth
      c.height = source.naturalHeight
      context().drawImage(source, 0, 0)
      record()
      original.current = history.current[0]
    }
    source.onerror = () => setError(ui('无法读取图片。'))
    source.src = 'data:image/' + (image.data.startsWith('iVBOR') ? 'png' : 'jpeg') + ';base64,' + image.data
    return () => {
      source.onload = source.onerror = null
      modal.close()
    }
  }, [image])

  function restore(next: number) {
    const item = history.current[next]
    if (!item || drag.current) return
    const c = canvas.current!
    c.width = item.width
    c.height = item.height
    context().putImageData(item, 0, 0)
    setIndex(next)
    setDimensions([item.width, item.height])
    setError('')
  }

  function resize() {
    const c = canvas.current!
    const copy = document.createElement('canvas')
    copy.width = c.width
    copy.height = c.height
    copy.getContext('2d')!.drawImage(c, 0, 0)
    c.width = dimensions[0]
    c.height = dimensions[1]
    context().imageSmoothingQuality = 'high'
    context().drawImage(copy, 0, 0, c.width, c.height)
    record()
  }

  function position(e: PointerEvent<HTMLCanvasElement>) {
    const c = e.currentTarget
    const box = c.getBoundingClientRect()
    return { x: (e.clientX - box.left) * c.width / box.width, y: (e.clientY - box.top) * c.height / box.height }
  }

  function draw(e: PointerEvent<HTMLCanvasElement>) {
    const stroke = drag.current
    if (!stroke || stroke.id !== e.pointerId) return
    const from = stroke.point
    const to = position(e)
    const ctx = context()
    ctx.save()
    ctx.strokeStyle = color
    ctx.lineWidth = tool === '擦除' ? radius : size
    ctx.lineCap = 'round'
    if (tool === '擦除') ctx.globalCompositeOperation = 'destination-out'
    ctx.beginPath()
    if (from.x === to.x && from.y === to.y && tool !== '箭头') {
      ctx.fillStyle = color
      ctx.arc(to.x, to.y, ctx.lineWidth / 2, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
      return
    }
    ctx.moveTo(from.x, from.y)
    ctx.lineTo(to.x, to.y)
    if (tool === '箭头') {
      ctx.putImageData(frame, 0, 0)
      const angle = Math.atan2(to.y - from.y, to.x - from.x)
      const length = Math.min(size * 5, Math.hypot(to.y - from.y, to.x - from.x) / 2)
      for (const a of [angle - 0.48, angle + 0.48]) {
        ctx.moveTo(to.x, to.y)
        ctx.lineTo(to.x - length * Math.cos(a), to.y - length * Math.sin(a))
      }
    } else stroke.point = to
    ctx.stroke()
    ctx.restore()
  }

  function start(e: PointerEvent<HTMLCanvasElement>) {
    if (!frame || drag.current || e.button !== 0 || tool === '调整大小') return
    const point = position(e)
    const ctx = context()
    if (tool === '移除背景') {
      removeRegion(ctx, point, tolerance)
      record()
    } else if (tool === '添加评论') {
      if (!comment.trim()) return setError(ui('请先输入评论，再点击图片放置。'))
      const font = Math.min(frame.height * 0.8, 14 + size * 3)
      ctx.font = '600 ' + font + 'px sans-serif'
      ctx.textBaseline = 'middle'
      const width = Math.min(frame.width, ctx.measureText(comment).width + font * 0.6)
      const x = Math.min(point.x, frame.width - width)
      const y = Math.min(frame.height - font * 0.62, Math.max(font * 0.62, point.y))
      ctx.fillStyle = '#161616eb'
      ctx.fillRect(x, y - font * 0.62, width, font * 1.24)
      ctx.fillStyle = color
      ctx.fillText(comment, x + font * 0.3, y, Math.max(1, width - font * 0.6))
      record()
      setComment('')
    } else {
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current = { id: e.pointerId, point }
      draw(e)
    }
  }

  return createPortal(
    <dialog ref={dialog} className="imageEditor" aria-label={ui('编辑图片')} onCancel={close}
      onPaste={e => e.stopPropagation()} onDrop={e => e.stopPropagation()}
      onKeyDown={e => {
        e.stopPropagation()
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !(e.target instanceof HTMLInputElement)) {
          e.preventDefault()
          restore(index + (e.shiftKey ? 1 : -1))
        }
      }}>
      <div className="imageBar">
        <button title={ui('关闭')} onClick={close}><X /></button>
        <strong>{ui('编辑图片')}</strong>
        {frame && <span>{frame.width} × {frame.height}</span>}
        <button style={{marginLeft:'auto'}} onClick={() => setZoom(!zoom)}>{zoom ? ui('适应窗口') : '100%'}</button>
        <button title={ui('撤销')} disabled={index <= 0} onClick={() => restore(index - 1)}><Undo2 /></button>
        <button title={ui('重做')} disabled={!history.current[index + 1]} onClick={() => restore(index + 1)}><Redo2 /></button>
        <button title={ui('下载 PNG')} disabled={!frame} onClick={() => {
          const link = document.createElement('a')
          link.download = 'edited.png'
          link.href = canvas.current!.toDataURL()
          link.click()
        }}><Download /></button>
        <button className="imageDone" disabled={!frame} onClick={() => {
          try { if (frame === original.current) close()
            else save(canvas.current!)
          } catch (err) { setError((err as Error).message) }
        }}>{ui('完成')}</button>
      </div>
      <div className="imageStage">
        <canvas ref={canvas} className={zoom ? 'actualSize' : ''} hidden={!frame}
          onPointerDown={start} onPointerMove={draw} onLostPointerCapture={e => {
            if (drag.current?.id === e.pointerId) {
              drag.current = null
              record()
            }
          }} />
      </div>
      {error && <div role="alert">{error}</div>}
      <div className="imageOptions">
        {tool === '调整大小' && frame ? <>
          {dimensions.map((value, i) => <label key={i}>{i ? ui('高') : ui('宽')}
            <input type="number" min="1" max="2048" value={value || ''} onChange={e => {
              const n = Math.round(Number(e.target.value))
              const ratio = frame.width / frame.height
              setDimensions(i ? [Math.max(1, Math.round(n * ratio)), n] : [n, Math.max(1, Math.round(n / ratio))])
            }} /></label>)}
          <button disabled={dimensions.some(n => n < 1 || n > 2048)} onClick={resize}>{ui('应用尺寸')}</button>
          {ui('保持比例 · 最长边 2048 px')}
        </> : tool === '移除背景' ? <>
          {ui('点击背景移除相连的相似颜色 · 容差')}
          <input type="range" aria-label={ui('容差')} min="0" max="150" value={tolerance} onChange={e => setTolerance(+e.target.value)} />
          {tolerance}
        </> : tool === '擦除' ? <>
          {ui('擦除宽度')}<input type="range" aria-label={ui('擦除宽度')} min="1" max="180" value={radius} onChange={e => setRadius(+e.target.value)} />{radius} px
        </> : <>
          {tool === '添加评论' && <input type="text" placeholder={ui('输入评论后点击图片放置')} maxLength={100}
            value={comment} onChange={e => setComment(e.target.value)} />}
          <input type="color" aria-label={ui('颜色')} value={color} onChange={e => setColor(e.target.value)} />
          <input type="range" aria-label={ui('大小')} min="1" max="24" value={size} onChange={e => setSize(+e.target.value)} />
          {(tool === '添加评论' ? 14 + size * 3 : size)} px
        </>}
      </div>
      <div className="imageTools">
        {tools.map(([name, Icon]) => <button key={name} aria-pressed={name === tool}
          onClick={() => { select(name); setError('') }}><Icon />{ui(name)}</button>)}
      </div>
    </dialog>, document.body)
}
