import { ui } from './i18n'
import { screenshotPrompt } from './prompts'
import { DevServer } from './DevServer'
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import {
  ArrowLeft, ArrowRight, Bot, Braces, ChevronUp, CircleUserRound, Globe, LoaderCircle,
  Network, PanelTop, RefreshCw, Scan, SquareArrowOutUpRight, SquareTerminal, X,
} from 'lucide-react'
import type { PreviewState } from '../desktop/previewTypes'
import type { Task } from '../desktop/shared'
import './preview.css'

function request<T = PreviewState>(id: string, action: string, data?: object) {
  return window.relay.call<T>('preview', { id, action, ...data })
}
function message(e: unknown) {
  return e instanceof Error ? e.message.replace(/^.*?Error: /, '').replace(/^Error: /, '') : String(e)
}

function stageRect(element: HTMLElement) {
  const r = element.getBoundingClientRect()
  const x = Math.ceil(r.left), y = Math.ceil(r.top)
  return { x, y, width: Math.floor(r.right) - x, height: Math.floor(r.bottom) - y }
}

// A native child view sits above the entire renderer, including modal dialogs.
function useStage(id: string, marking: boolean, report: (error: string) => void) {
  const stage = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (marking) return
    const element = stage.current!
    let previous = ''
    function sync() {
      const bounds = stageRect(element)
      const hidden = document.hidden || document.querySelector('.veil, dialog[open], :popover-open, .toast')
      const rect = !hidden && bounds.width > 0 && bounds.height > 0 ? bounds : null
      const key = JSON.stringify(rect)
      if (previous === key) return
      previous = key
      void request(id, 'bounds', { rect }).catch(e => {
        if (element.isConnected && key === previous) {
          previous = ''
          report(message(e))
        }
      })
    }
    const resize = new ResizeObserver(sync)
    resize.observe(element)
    const observer = new MutationObserver(sync)
    observer.observe(document.body, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'class'],
    })
    document.addEventListener('toggle', sync, true)
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('resize', sync)
    sync()
    return () => {
      resize.disconnect()
      observer.disconnect()
      document.removeEventListener('toggle', sync, true)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('resize', sync)
      void request(id, 'bounds', { rect: null }).catch(() => {})
    }
  }, [id, marking, report])
  return stage
}

export type Shot = { image: ImageBitmap; page: string; width: number; height: number }
type Annotate = (text: string, file: File) => Promise<void> | void
type Point = { x: number; y: number }

export function Markup({ shot, cancel, onAnnotate }: {
  shot: Shot; cancel: () => void; onAnnotate: Annotate
}) {
  const { image, page, width, height } = shot
  const canvas = useRef<HTMLCanvasElement>(null)
  const start = useRef<Point | null>(null)
  const [box, setBox] = useState<DOMRect>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => image.close(), [image])
  useLayoutEffect(() => {
    const ctx = canvas.current!.getContext('2d')!
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.drawImage(image, 0, 0)
    if (box) {
      ctx.scale(image.width / width, image.height / height)
      ctx.strokeStyle = '#ff3737'
      ctx.lineWidth = 3
      ctx.strokeRect(box.x, box.y, box.width, box.height)
    }
  }, [image, box, width, height])

  function point(e: PointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect()
    return {
      x: Math.round(width * Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))),
      y: Math.round(height * Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))),
    }
  }
  function drag(e: PointerEvent<HTMLCanvasElement>) {
    const a = start.current
    if (!a || !e.isPrimary) return
    const b = point(e)
    setBox(new DOMRect(Math.min(a.x, b.x), Math.min(a.y, b.y),
      Math.abs(b.x - a.x), Math.abs(b.y - a.y)))
  }
  async function attach() {
    if (!box) return
    setBusy(true)
    try {
      const blob = await new Promise<Blob | null>(resolve => canvas.current!.toBlob(resolve))
      if (!canvas.current) return
      if (!blob) throw Error(ui('无法生成截图，请重试。'))
      await onAnnotate(
        screenshotPrompt(page, width, height, box),
        new File([blob], 'preview.png', { type: 'image/png' }),
      )
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return <>
    <div className="row previewBar">
      <span className="spacer">{ui('拖动框选，可重新绘制')}</span>
      <button className="secondary" disabled={busy} onClick={cancel}>{ui('取消')}</button>
      <button className="primary" onClick={attach}
        disabled={busy || !box || box.width < 6 || box.height < 6}>{ui('添加到对话')}</button>
    </div>
    {error && <div role="alert">{error}</div>}
    <div className="previewStage previewMarkup">
      <canvas ref={canvas} width={image.width} height={image.height} aria-label={ui('拖动框选截图')}
        onPointerDown={e => {
          if (busy || !e.isPrimary || e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          start.current = point(e)
          setBox(undefined)
        }}
        onPointerMove={drag}
        onPointerCancel={() => { start.current = null }}
        onPointerUp={e => { drag(e); start.current = null }} />
    </div>
  </>
}

type Panel = 'profile' | 'console' | 'network'
export function Preview({ t, onAnnotate }: { t: Task; onAnnotate: Annotate }) {
  const [state, setState] = useState<PreviewState>()
  const [draft, setDraft] = useState<string>()
  const [profileName, setProfileName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [shot, setShot] = useState<Shot>()
  const [panel, setPanel] = useState<Panel>()
  const stage = useStage(t.id, !!shot, setError)

  useEffect(() => {
    if (!shot && !panel) return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing ||
          document.querySelector('.veil, dialog[open], :popover-open')) return
      event.stopPropagation()
      if (shot) setShot(undefined)
      else setPanel(undefined)
    }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [shot, panel])

  useEffect(() => {
    if (shot || busy) return
    let cancelled = false
    let timer: number
    async function poll() {
      try {
        const next = await request(t.id, 'state')
        if (!cancelled) setState(next)
      } catch (e) {
        if (!cancelled) setError(message(e))
      }
      if (!cancelled) timer = window.setTimeout(poll, 650)
    }
    void poll()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [t.id, busy, shot])

  const url = state?.url || ''
  const address = draft ?? (url || 'http://localhost:5173')
  const reload = !!url && address === url
  const ready = !!url && !state?.loading && !state?.error
  const seconds = Math.max(0, Math.ceil(((state?.networkUntil || 0) - Date.now()) / 1000))
  const logs = panel === 'network' ? state?.network : state?.console

  async function run(action: string, data?: object) {
    setError('')
    setBusy(true)
    try {
      const next = await request(t.id, action, data)
      if (!next) return
      setState(next)
      if (['open', 'close', 'back', 'forward', 'reload'].includes(action)) setDraft(undefined)
      if (action === 'profile') {
        if (url && draft === undefined) setDraft(url)
        setProfileName('')
        setPanel(undefined)
      }
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  function open() {
    if (reload) return run('reload')
    const input = address.trim()
    return run('open', { url: /^https?:\/\//i.test(input) ? input : 'http://' + input })
  }
  async function capture() {
    const view = stage.current!
    const { width, height } = stageRect(view)
    setError('')
    setBusy(true)
    try {
      const { bytes, page } = await request<{ bytes: Uint8Array; page: string }>(t.id, 'capture')
      const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }))
      if (view.isConnected) setShot({ image, page, width, height })
      else image.close()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  function toggle(next: Panel) {
    setPanel(panel === next ? undefined : next)
  }

  return (
    <section className="localPreview" aria-label={ui('本地网页预览')}>
      {shot ? <Markup shot={shot} cancel={() => setShot(undefined)} onAnnotate={onAnnotate} /> : <>
        <div className="row previewBar">
          <button title={ui('后退')} disabled={busy || !state?.canGoBack} onClick={() => run('back')}>
            <ArrowLeft />
          </button>
          <button title={ui('前进')} disabled={busy || !state?.canGoForward} onClick={() => run('forward')}>
            <ArrowRight />
          </button>
          <div className="row previewAddress">
            {state?.loading ? <LoaderCircle className="spin" /> : <Globe />}
            <input aria-label={ui('本地地址')} title={state?.title || address} value={address}
              spellCheck={false} onChange={e => setDraft(e.target.value)}
              onFocus={e => e.currentTarget.select()}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setDraft(undefined)
                  setError('')
                  e.currentTarget.blur()
                }
                if (e.key === 'Enter' && !busy) void open()
              }} />
            <button title={reload ? ui('刷新') : ui('打开')} disabled={busy || !address.trim()} onClick={open}>
              {reload ? <RefreshCw /> : <ArrowRight />}
            </button>
          </div>
          <button title={state?.popped ? ui('嵌回后可框选') : ui('框选截图')} onClick={capture}
            disabled={busy || !ready || state?.popped}><Scan />{ui('框选')}</button>
          <button title={state?.popped ? ui('嵌回') : ui('独立窗口')} disabled={busy || !url}
            onClick={() => run('popout')}>{state?.popped ? <PanelTop /> : <SquareArrowOutUpRight />}</button>
          {url && !!state?.peers.length && <select title={ui('并排预览')} aria-label={ui('并排预览')} value=""
            disabled={busy} onChange={e => run('compare', { other: e.target.value })}>
            <option disabled value="">{ui('并排')}</option>
            {state.peers.map(p => <option key={p.id} value={p.id}>AG-{p.seq} · {p.title}</option>)}
          </select>}
          <button title={ui('开发者工具')} disabled={busy || !url} onClick={() => run('devtools')}><Braces /></button>
          <button title={ui('关闭预览')} disabled={busy || !url} onClick={() => run('close')}><X /></button>
        </div>
        {(error || state?.error) && <div role="alert">{error || state?.error}</div>}
        <DevServer t={t} url={url} onOpen={url => run('open', { url })} onClose={() => run('state')} />
        <div className="previewStage" ref={stage}>
          {state?.popped ? <div className="previewEmpty">
            <SquareArrowOutUpRight size={25} />
            <strong>{ui('预览已在独立窗口打开')}</strong>
            <button className="secondary" disabled={busy} onClick={() => run('popout')}>{ui('嵌回预览')}</button>
          </div> : !url && <div className="previewEmpty">
            <Globe size={30} />
            <strong>{ui('预览本地网页')}</strong>
            <span>{ui('启动开发服务器后，输入 localhost 或 127.0.0.1 地址并按回车。')}</span>
            <span>{ui('框选页面中的问题，即可把标注截图添加到对话。')}</span>
          </div>}
        </div>
        {panel === 'profile' && <div className="previewProfiles">
          <span>{ui('临时档案仅本任务可用。命名档案可跨任务共享登录状态。切换档案会关闭页面并撤销 AI 授权。')}</span>
          <div className="row">
            <select aria-label={ui('浏览器档案')} value={state?.profile || ''} disabled={busy}
              onChange={e => run('profile', { name: e.target.value })}>
              <option value="">{ui('临时档案')}</option>
              {state?.profiles.map(name => <option key={name}>{name}</option>)}
            </select>
            <button className="secondary" disabled={busy || !state?.profile}
              onClick={() => run('deleteProfile', { name: state?.profile })}>{ui('删除档案')}</button>
          </div>
          <form className="row" onSubmit={e => {
            e.preventDefault()
            const name = profileName.trim()
            if (state?.profiles.includes(name)) setError(ui('该档案已存在，请从列表中选择。'))
            else if (!busy && name) void run('profile', { name })
          }}>
            <input value={profileName} onChange={e => setProfileName(e.target.value)} maxLength={32}
              aria-label={ui('新档案名称')} placeholder={ui('新档案名称')} />
            <button className="primary" disabled={busy || !profileName.trim()}>{ui('创建并使用')}</button>
          </form>
        </div>}
        {(panel === 'console' || panel === 'network') && <div className="previewLogs">
          <div className="row">
            {panel === 'network' ? <>
              <button disabled={busy || !url} aria-pressed={!!seconds}
                onClick={() => run('network', { enabled: !seconds })}>
                {seconds ? ui('停止记录 · ') + seconds + ui(' 秒') : ui('开始记录 60 秒')}
              </button>
              <span>{ui('仅记录请求元数据')}</span>
            </> : <span>{ui('页面控制台')}</span>}
            <span className="spacer" />
            <button disabled={busy || (!state?.console.length && !state?.network.length)}
              onClick={() => run('clear')}>{ui('清空两项记录')}</button>
          </div>
          <div className="scroll" key={panel}>
            {logs?.length ? logs.map((line, i) => <div key={i}>{line}</div>) :
              panel === 'network' ? ui('暂无请求记录') : ui('暂无控制台消息')}
          </div>
        </div>}
        <div className="row previewTools">
          <button title={ui('浏览器档案')} aria-expanded={panel === 'profile'}
            onClick={() => toggle('profile')}><CircleUserRound />
            <span>{state?.profile || ui('临时')}</span><ChevronUp /></button>
          {t.role === 'worker' && t.phase !== 'done' && <button aria-pressed={!!state?.allowed}
            title={state?.allowed ? ui('停止 AI 访问当前预览') : ui('允许 AI 从下一条指令起读取页面、截图和操作网页')}
            disabled={busy || (!state?.allowed && !ready)}
            onClick={() => run('allow', { enabled: !state?.allowed })}>
            <Bot />{state?.allowed ? ui('AI 已开启') : ui('允许 AI')}
          </button>}
          <div className="spacer" />
          <button aria-expanded={panel === 'console'} onClick={() => toggle('console')}>
            <SquareTerminal />{ui('控制台')}{state?.console.length ? ' ' + state.console.length : ''}
          </button>
          <button aria-expanded={panel === 'network'} onClick={() => toggle('network')}>
            <Network />{ui('网络')}{seconds ? ' · ' + seconds + 's' : ''}
          </button>
        </div>
      </>}
    </section>
  )
}
