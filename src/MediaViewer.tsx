import { useLayoutEffect, useRef, useState } from 'react'
import { ExternalLink, Eye, File, FileVideo, FolderOpen, Image as ImageIcon, Maximize, MessageSquare, Minimize, Pause, Play,
  Volume2, VolumeX, X, ZoomIn, ZoomOut } from 'lucide-react'
import type { ReplyFile, ReplyMedia } from '../desktop/replyLinks'
import { fileManager, isMac } from './platform'
import './media-viewer.css'

function clock(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0')
}

function VideoPlayer({ src, name, measure, fail }: {
  src: string; name: string; measure: (width: number, height: number) => void; fail: () => void
}) {
  const player = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [volume, setVolume] = useState(1)
  const [muted, setMuted] = useState(false)
  const [full, setFull] = useState(false)
  const [fullscreenError, setFullscreenError] = useState(false)
  useLayoutEffect(() => {
    const el = video.current!
    player.current!.focus({ preventScroll: true })
    const sync = () => setFull(document.fullscreenElement === player.current)
    document.addEventListener('fullscreenchange', sync)
    return () => {
      document.removeEventListener('fullscreenchange', sync)
      el.pause()
    }
  }, [])
  function toggle() {
    const el = video.current!
    if (el.paused) void el.play().catch(() => { if (el.error) fail() })
    else el.pause()
  }
  async function toggleFull() {
    setFullscreenError(false)
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await player.current!.requestFullscreen()
    } catch {
      setFullscreenError(true)
    }
  }
  const silent = muted || !volume
  return <div className="mediaPlayer" ref={player} tabIndex={-1} onKeyDown={e => {
    if (e.target instanceof HTMLInputElement) return
    if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault()
      toggle()
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      video.current!.currentTime = Math.max(0, Math.min(duration, time + (e.key === 'ArrowRight' ? 5 : -5)))
    }
  }}>
    <div className="mediaStage">
      <video ref={video} src={src} aria-label={name} autoPlay playsInline onClick={toggle}
        onLoadedMetadata={({ currentTarget: el }) => measure(el.videoWidth, el.videoHeight)}
        onDurationChange={({ currentTarget: el }) => setDuration(Number.isFinite(el.duration) ? el.duration : 0)}
        onVolumeChange={({ currentTarget: el }) => { setMuted(el.muted); setVolume(el.volume) }}
        onTimeUpdate={({ currentTarget: el }) => setTime(el.currentTime)}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onError={fail} />
    </div>
    <div className="mediaControls">
      <button title={playing ? '暂停' : '播放'} onClick={toggle}>
        {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
      </button>
      <input className="mediaSeek" type="range" aria-label="播放进度" aria-valuetext={clock(time)}
        min={0} max={duration} step="any" value={time} disabled={!duration}
        style={{ backgroundSize: (duration ? time / duration * 100 : 0) + '% 3px' }}
        onChange={e => { video.current!.currentTime = e.target.valueAsNumber; setTime(e.target.valueAsNumber) }} />
      <span>{clock(time)} / {clock(duration)}</span>
      <button title={silent ? '取消静音' : '静音'} onClick={() => {
        if (!volume) video.current!.volume = 1
        video.current!.muted = !silent
      }}>{silent ? <VolumeX /> : <Volume2 />}</button>
      <input type="range" aria-label="音量" min={0} max={1} step={0.01} value={muted ? 0 : volume}
        style={{ backgroundSize: (muted ? 0 : volume * 100) + '% 3px' }}
        onChange={e => {
          video.current!.volume = e.target.valueAsNumber
          video.current!.muted = false
        }} />
      {fullscreenError && <span role="status">无法切换全屏</span>}
      <button title={full ? '退出全屏' : '全屏'} onClick={toggleFull}>
        {full ? <Minimize /> : <Maximize />}
      </button>
    </div>
  </div>
}

type ViewerActions = { openDefault: () => void; reveal: () => void; quickLook: () => void; close: () => void }

export function ReplyViewer({ preview, ...actions }: { preview: ReplyFile | ReplyMedia } & ViewerActions) {
  return preview.kind === 'file'
    ? <FileDialog file={preview} {...actions} />
    : <MediaViewer media={preview} {...actions} />
}

function fileSize(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let unit = 0
  while (bytes >= 1000 && unit < units.length - 1) {
    bytes /= 1000
    unit++
  }
  return bytes.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + ' ' + units[unit]
}

function FileDialog({ file, openDefault, reveal, quickLook, close }: { file: ReplyFile } & ViewerActions) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => { dialog.current?.showModal() }, [])
  const name = file.path.split(/[\\/]/).at(-1)!
  return <dialog ref={dialog} className="replyFile" aria-label="文件详情" closedby="any" onClose={close}>
    <form method="dialog">
      <div className="row">
        <File size={32} strokeWidth={1.5} />
        <div>
          <strong dir="auto">{name}</strong>
          <div className="hint">{fileSize(file.size)} · 修改于 {new Date(file.mtimeMs).toLocaleString('zh-CN')}</div>
        </div>
        <button title="关闭" aria-label="关闭"><X size={16} /></button>
      </div>
      <footer>
        {file.canQuickLook && <button className="secondary" onClick={quickLook}><Eye />快速查看</button>}
        <button className="secondary" onClick={openDefault}><ExternalLink />用默认应用打开</button>
        <button className="primary" onClick={reveal}><FolderOpen />{file.canQuickLook ? '在访达中显示' : '打开所在文件夹'}</button>
      </footer>
    </form>
  </dialog>
}

function MediaViewer({ media, openDefault, reveal, quickLook, close }: { media: ReplyMedia } & ViewerActions) {
  const [dimensions, setDimensions] = useState('')
  const [zoom, setZoom] = useState(false)
  const [failed, setFailed] = useState(false)
  const video = media.kind === 'video'
  const name = media.path.split(/[\\/]/).at(-1)!
  const Icon = video ? FileVideo : ImageIcon
  function measure(width: number, height: number) {
    setDimensions(width + ' × ' + height)
  }
  return <section className="mediaViewer" aria-label={video ? '播放视频' : '查看图片'}>
    <div className="mediaToolbar drag">
      <button onClick={close} title="返回对话"><MessageSquare />对话</button>
      <div className="mediaTab">
        <Icon /><strong title={name}>{name}</strong>
        <button title="关闭预览" onClick={close}><X /></button>
      </div>
      <span className="spacer" />
      {!failed && <span className="mediaSize">{dimensions}</span>}
      {!video && dimensions && !failed && <button title={zoom ? '适应窗口' : '查看原始大小'} onClick={() => setZoom(!zoom)}>
        {zoom ? <ZoomOut /> : <ZoomIn />}
      </button>}
      {(!failed || isMac) && <button title="用默认应用打开" aria-label="用默认应用打开" onClick={openDefault}>
        <ExternalLink />
      </button>}
      <button className="mediaReveal" onClick={reveal}><FolderOpen />在{fileManager}中显示</button>
    </div>
    {failed ? <div className="mediaFallback">
      <span>无法在应用内预览此文件</span>
      <button className="secondary" onClick={quickLook}>{isMac ? '用系统快速查看打开' : '用默认应用打开'}</button>
    </div> : video ? <VideoPlayer src={media.src} name={name} measure={measure} fail={() => setFailed(true)} />
      : <div className={'mediaStage' + (zoom ? ' actual' : '')}>
        <img src={media.src} alt={name} onClick={() => setZoom(!zoom)}
          onLoad={({ currentTarget: img }) => measure(img.naturalWidth, img.naturalHeight)}
          onError={() => setFailed(true)} />
      </div>}
  </section>
}
