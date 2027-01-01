import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, PanelLeftClose, PanelLeftOpen, RefreshCw, Settings2 } from 'lucide-react'

// The native page sits above the renderer, even above its dialogs and toasts.
function useManagementView(generation: number) {
  const stage = useRef<HTMLDivElement>(null)
  const refresh = useRef(() => {})
  const [failure, fail] = useState('')
  useLayoutEffect(() => {
    const element = stage.current!
    let active = true, reload = false, previous = ''
    fail('')
    function sync() {
      const hidden = document.hidden || document.querySelector('.veil, dialog[open], :popover-open, .toast')
      const r = element.getBoundingClientRect()
      const x = Math.max(0, Math.ceil(r.left)), y = Math.max(0, Math.ceil(r.top))
      const width = Math.min(window.innerWidth, Math.floor(r.right)) - x
      const height = Math.min(window.innerHeight, Math.floor(r.bottom)) - y
      const rect = !hidden && width > 0 && height > 0 ? { x, y, width, height } : null
      const key = JSON.stringify(rect)
      if (key === previous && !(rect && reload)) return
      previous = key
      void window.relay.call('magpie', { action: 'bounds', rect, editing: true, reload: !!rect && reload }).catch(e => {
        if (active && key === previous) {
          previous = ''
          fail(String(e).split('Error: ').pop() || '无法显示 Magpie 管理页。')
        }
      })
      if (rect) reload = false
    }
    refresh.current = () => { fail(''); reload = true; sync() }
    const resize = new ResizeObserver(sync)
    resize.observe(element)
    const observer = new MutationObserver(sync)
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'class'] })
    document.addEventListener('toggle', sync, true)
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('resize', sync)
    sync()
    return () => {
      active = false
      resize.disconnect()
      observer.disconnect()
      document.removeEventListener('toggle', sync, true)
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('resize', sync)
      void window.relay.call('magpie', { action: 'bounds', rect: null }).catch(() => {})
    }
  }, [generation])
  return { stage, failure, refresh: () => refresh.current() }
}

export function Management({ generation, viewError, settings, close, nativeButton, children }: {
  generation: number
  viewError?: string
  settings: () => void
  close: () => void
  nativeButton: ReactNode
  children: ReactNode
}) {
  const { stage, failure, refresh } = useManagementView(generation)
  const [expanded, expand] = useState(false)
  const toggle = expanded ? '显示设置侧栏' : '隐藏设置侧栏'
  const error = failure || viewError
  return <div className={expanded ? 'magpieConsole expanded' : 'magpieConsole'}>
    <div className="magpieTools drag">
      {expanded && <button title="返回应用" aria-label="返回应用" onClick={close}><ArrowLeft size={17}/></button>}
      <button title={toggle} aria-label={toggle} aria-expanded={!expanded} onClick={() => expand(!expanded)}>
        {expanded ? <PanelLeftOpen size={17}/> : <PanelLeftClose size={17}/>}
      </button>
      <h1>Magpie</h1>
      {nativeButton}
      <button onClick={settings}><Settings2 size={16}/>连接与更新</button>
      <button title="刷新管理页" aria-label="刷新管理页" onClick={refresh}><RefreshCw size={16}/></button>
    </div>
    {children}
    <div className="magpieStage" ref={stage}>
      {error && <div role="alert">
        {error}
        <button className="secondary" onClick={refresh}><RefreshCw size={15}/>重试</button>
      </div>}
    </div>
  </div>
}
