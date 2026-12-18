import { ui, locale } from './i18n'
import { devicePrompt } from './prompts'
import { useEffect, useRef, useState } from 'react'
import { Camera, Pause, Play, RefreshCw, Scan, Smartphone } from 'lucide-react'
import type { DeviceList } from '../desktop/shared'
import { Markup, type Shot } from './Preview'

const describe = (e: any) => String(e?.message || e).replace(/^.*Error: /, '')
export function DevicePreview({ id, onAttach }: {
  id: string; onAttach: (text: string, file: File) => Promise<void>
}) {
  const [list, setList] = useState<DeviceList>()
  const [index, choose] = useState(0)
  const [busy, setBusy] = useState(false)
  const [live, setLive] = useState(false)
  const [error, fail] = useState('')
  const [shot, mark] = useState<Shot>()
  const [still, setStill] = useState<{ file: File; src: string }>()
  const alive = useRef(true)
  const device = list?.devices[index]
  const name = device?.name || ui('模拟器')
  useEffect(() => {
    alive.current = true
    const stop = () => { if (document.hidden) setLive(false) }
    document.addEventListener('visibilitychange', stop)
    return () => { alive.current = false; document.removeEventListener('visibilitychange', stop) }
  }, [])
  useEffect(() => () => { if (still) URL.revokeObjectURL(still.src) }, [still])
  async function scan(platform?: 'ios' | 'android') {
    setLive(false); setBusy(true); fail(''); setStill(undefined); choose(0)
    try { setList(await window.relay.call('device', { id, action: 'list', platform })) }
    catch (e) { fail(describe(e)) }
    finally { setBusy(false) }
  }
  async function capture() {
    if (busy || !device || document.hidden) return
    setBusy(true); fail('')
    try {
      const bytes = await window.relay.call<Uint8Array>('device', { id, action: 'capture',
        platform: device.platform, serial: device.serial })
      const file = new File([new Uint8Array(bytes)], 'device.png', { type: 'image/png' })
      if (alive.current) setStill({ file, src: URL.createObjectURL(file) })
    } catch (e) {
      setLive(false); fail(describe(e))
    } finally { setBusy(false) }
  }
  useEffect(() => {
    if (!live || busy || shot || !device) return
    const timer = setTimeout(() => void capture(), 2000)
    return () => clearTimeout(timer)
  }, [live, busy, shot, device])
  async function annotate() {
    if (!still) return
    setLive(false); setBusy(true)
    try {
      const image = await createImageBitmap(still.file)
      if (!alive.current) return image.close()
      mark({ image, width: image.width, height: image.height, page: name })
    } catch { fail(ui('截图解码失败，请重新截图。')) }
    finally { setBusy(false) }
  }
  return <section className="localPreview devicePreview" aria-label={ui('设备预览')}>
    {shot ? <Markup shot={shot} cancel={() => mark(undefined)} onAnnotate={onAttach} /> : <>
      {!!list?.devices.length && <div className="row previewBar">
        <select aria-label={ui('本机模拟器')} value={index} disabled={busy} onChange={e => {
          choose(Number(e.target.value)); setStill(undefined); fail(''); setLive(false)
        }}>{list.devices.map((x, i) => <option key={x.serial} value={i}>{x.name}</option>)}</select>
        <button title={ui('重新选择平台')} disabled={busy} onClick={() => {
          setList(undefined); setStill(undefined); setLive(false); fail('')
        }}><RefreshCw /></button>
        <button disabled={busy} onClick={capture}><Camera/>{ui('截图')}</button>
        <button disabled={!live && busy} aria-pressed={live} onClick={() => {
          if (!live) void capture()
          setLive(!live)
        }}>{live ? <><Pause/>{ui('暂停')}</> : <><Play/>{ui('连续预览')}</>}</button>
      </div>}
      {error && <div role="alert">{error}</div>}
      <div className="previewStage deviceStage">
        {still ? <img src={still.src} alt={name + ui(' 截图')} /> : <div className="previewEmpty">
          <Smartphone size={34}/>
          <strong>{busy ? ui('正在读取模拟器…') : device ? ui('已选择 ') + name : list ? ui('未检测到运行中的模拟器') : ui('预览移动应用')}</strong>
          {device ? <span>{ui('点击截图或连续预览，手动添加到对话草稿。')}</span> : <>
            <span>{ui('请先在 Mac 上启动 iOS Simulator 或 Android Emulator。')}</span>
            {list?.notes.map(note => <span key={note}>{note}</span>)}
            <div className="row">
              <button className="secondary" onClick={() => scan('ios')} disabled={busy}>{ui('查找 iOS')}</button>
              <button className="secondary" onClick={() => scan('android')} disabled={busy}>{ui('查找 Android')}</button>
            </div>
          </>}
        </div>}
      </div>
      <div className="row previewTools">
        <span className="spacer">{live ? ui('每 2 秒更新，切换标签后停止') : still ? ui('截图于 ') + new Date(still.file.lastModified).toLocaleTimeString(locale()) : ui('只读取模拟器画面，不连接真机')}</span>
        {still && !live && <>
          <button disabled={busy} onClick={annotate}><Scan />{ui('框选')}</button>
          <button className="secondary" disabled={busy} onClick={() => onAttach(devicePrompt(name), still.file)}>{ui('加入草稿')}</button>
        </>}
      </div>
    </>}
  </section>
}
