import { useRef, useState, type PointerEvent } from 'react'
import { ArrowRight, Globe, Scan, RefreshCw } from 'lucide-react'
import './preview.css'

function localUrl(address: string) {
  try {
    const raw = address.trim()
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : 'http://' + raw)
    if (!url.username && !url.password && ['localhost', '127.0.0.1'].includes(url.hostname))
      return url.href
  } catch {
    // Show the same inline guidance for malformed and unsupported addresses.
  }
}

type Point = { x: number; y: number }
function point(e: PointerEvent<HTMLDivElement>) {
  const r = e.currentTarget.getBoundingClientRect()
  return {
    x: Math.round(Math.max(0, Math.min(r.width, e.clientX - r.left))),
    y: Math.round(Math.max(0, Math.min(r.height, e.clientY - r.top))),
  }
}

export function Preview({ onAnnotate }: {
  onAnnotate: (text: string, file: File) => Promise<void> | void
}) {
  const [address, setAddress] = useState('http://localhost:5173')
  const [url, setUrl] = useState('')
  const [version, reload] = useState(0)
  const [error, setError] = useState('')
  const [marking, mark] = useState(false)
  const [busy, setBusy] = useState(false)
  const [box, setBox] = useState<DOMRect>()
  const start = useRef<Point | null>(null)
  const frame = useRef<HTMLIFrameElement>(null)

  function toggle(enabled: boolean) {
    mark(enabled)
    start.current = null
    setBox(undefined)
    setError('')
  }

  function open() {
    const parsed = localUrl(address)
    if (!parsed) {
      setError('仅支持本机地址，例如 http://localhost:5173')
      return
    }
    toggle(false)
    setUrl(parsed)
    reload((n) => n + 1)
  }

  function drag(e: PointerEvent<HTMLDivElement>) {
    const a = start.current
    if (!a) return
    const b = point(e)
    setBox(new DOMRect(Math.min(a.x, b.x), Math.min(a.y, b.y),
      Math.abs(b.x - a.x), Math.abs(b.y - a.y)))
  }

  async function attach() {
    const iframe = frame.current
    if (!iframe || !box) return
    setBusy(true)
    try {
      const bounds = iframe.getBoundingClientRect()
      const rect = { x: Math.round(bounds.left), y: Math.round(bounds.top),
        width: iframe.clientWidth, height: iframe.clientHeight }
      const { bytes, page } = await window.relay.call('capturePreview', { rect })
      if (!iframe.isConnected) return
      const file = new File([bytes], 'preview.png', { type: 'image/png' })
      await onAnnotate(
        '请查看 ' + page + ' 截图中的红框区域（视口 ' + rect.width + ' × ' + rect.height +
        '，左上角 ' + box.x + ', ' + box.y + '，大小 ' + box.width + ' × ' + box.height + '）。',
        file,
      )
    } catch {
      setError('截图失败，请检查本地页面是否加载成功。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="localPreview" aria-label="本地网页预览">
      <div className="row previewBar">
        {marking ? (
          <>
            <span className="spacer">拖动框选，可重新绘制</span>
            <button className="secondary" disabled={busy} onClick={() => toggle(false)}>取消</button>
            <button className="primary" onClick={attach}
              disabled={busy || !box || box.width < 6 || box.height < 6}>添加到对话</button>
          </>
        ) : (
          <>
            <input value={address} aria-label="本地地址" spellCheck={false}
              onChange={(e) => setAddress(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) open() }} />
            <button className="secondary" title={url && url === localUrl(address) ? '刷新' : '打开'} onClick={open}>
              {url && url === localUrl(address) ? <RefreshCw /> : <ArrowRight />}
            </button>
            <button className="secondary" disabled={!url} onClick={() => toggle(true)}>
              <Scan />框选
            </button>
          </>
        )}
      </div>
      {error && <div role="alert">{error}</div>}
      <div className="previewStage">
        {!url ? (
          <div className="previewEmpty">
            <Globe size={30} />
            <strong>预览本地网页</strong>
            <span>启动开发服务器后，输入 localhost 或 127.0.0.1 地址并按回车。</span>
            <span>支持框选截图，添加到对话草稿。</span>
          </div>
        ) : (
          <iframe key={version} ref={frame} title="预览页面" src={url} name="abf-preview"
            sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" />
        )}
        {marking && (
          <div className="previewMarkup"
            onPointerDown={(e) => {
              if (busy || !e.isPrimary || e.button !== 0) return
              e.currentTarget.setPointerCapture(e.pointerId)
              start.current = point(e)
              setBox(undefined)
            }}
            onPointerMove={drag}
            onPointerCancel={() => { start.current = null }}
            onPointerUp={(e) => { drag(e); start.current = null }}>
            {box && <div style={{ left: box.x, top: box.y, width: box.width, height: box.height }} />}
          </div>
        )}
      </div>
    </section>
  )
}
