import { ui } from './i18n'
import { useEffect, useRef, useState } from 'react'
import { Play, Square, SquareTerminal } from 'lucide-react'
import type { Task } from '../desktop/shared'
import '@xterm/xterm/css/xterm.css'
import './terminal.css'

export function Terminal({ t, action }: {
  t: Task
  action: (op: string, d: any) => Promise<any>
}) {
  const host = useRef<HTMLDivElement>(null)
  const toggle = useRef<() => void>(() => {})
  const [running, setRunning] = useState(false)
  const [busy, setBusy] = useState(true)

  useEffect(() => {
    const element = host.current!
    let disposed = false
    let dispose = () => {}
    setBusy(true)
    setRunning(false)
    async function mount() {
      const [{ Terminal: Console }, { FitAddon }] = await Promise.all([
        import('@xterm/xterm'), import('@xterm/addon-fit'),
      ])
      if (disposed) return
      const term = new Console({
        fontFamily: 'Menlo, monospace',
        fontSize: 13,
        lineHeight: 1.22,
        cursorBlink: true,
        disableStdin: true,
        theme: { background: '#171a21', foreground: '#e5e9f1', cursor: '#c6ccff' },
      })
      const fit = new FitAddon()
      term.loadAddon(fit)
      term.open(element)
      fit.fit()
      let key = ''
      let offset = 0
      let live = false
      let timer = 0
      let generation = 0
      const call = (cmd: string, extra = {}) =>
        action('terminal', { key, cmd, offset, rows: term.rows, cols: term.cols, ...extra })
      const resize = () => void call('resize')
      const observer = new ResizeObserver(() => fit.fit())
      observer.observe(element)
      term.onResize(() => { if (live) resize() })
      let replaying = false
      term.onData((input) => {
        if (!live || replaying) return
        void call('input', { input })
        if (timer) {
          clearTimeout(timer)
          timer = window.setTimeout(() => void update('read'), 15)
        }
      })
      async function update(cmd: 'start' | 'read' | 'stop') {
        const round = ++generation
        clearTimeout(timer)
        timer = 0
        if (cmd !== 'read') setBusy(true)
        const result = await call(cmd)
        if (disposed || round !== generation) return
        if (cmd === 'stop' && result) {
          term.reset()
          term.writeln(ui('终端已关闭。'))
        }
        const nextKey = result?.key || ''
        const fresh = key !== nextKey && !!nextKey
        if (fresh) term.reset()
        key = nextKey
        offset = result?.offset || 0
        live = !!result?.running
        setRunning(live)
        setBusy(false)
        term.options.disableStdin = !live
        if (result?.text) {
          // Do not send responses to old terminal queries when restoring a tab.
          if (fresh && cmd === 'read') replaying = true
          term.write(result.text, () => { replaying = false })
        }
        if (!live) {
          if (cmd === 'read' && !key)
            term.writeln(ui('按「启动」在当前任务目录打开本地 zsh。'))
          return
        }
        if (fresh) {
          resize()
          term.focus()
        }
        timer = window.setTimeout(() => void update('read'), result.text ? 45 : 160)
      }
      toggle.current = () => void update(live ? 'stop' : 'start')
      dispose = () => {
        clearTimeout(timer)
        observer.disconnect()
        term.dispose()
      }
      await update('read')
    }
    void mount()
    return () => {
      disposed = true
      dispose()
    }
  }, [t.id])

  return (
    <section className="taskTerminal" onKeyDown={(e) => e.stopPropagation()}>
      <div className="row">
        <SquareTerminal size={16} />
        <span title={t.cwd}>{t.cwd}</span>
        <button className="secondary" disabled={busy} onClick={() => toggle.current()}>
          {running ? <><Square size={14} />{ui('关闭终端')}</> : <><Play size={14} />{ui('启动')}</>}
        </button>
      </div>
      <div className="terminalSurface" ref={host} />
    </section>
  )
}
