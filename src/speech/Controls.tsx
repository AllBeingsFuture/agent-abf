import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { Check, LoaderCircle, Mic, Square, Volume2, X } from 'lucide-react'
import { magpieUnavailable, playbackRate, recordingLimit, type SpeechStatus } from '../../desktop/speechTypes'
import { createPcmPlayer, startRecording } from './audio'
import { segmentSpeech } from './segments'

type Toast = (message: string) => void
let active: AbortController | undefined

export function stopSpeech() { active?.abort() }

// Only one microphone or speaker owns the device. Late callbacks belong to the old operation.
function useSpeech(toast: Toast) {
  const current = useRef<AbortController | undefined>(undefined)
  const stop = useCallback(() => current.current?.abort(), [])
  useEffect(() => stop, [stop])
  function begin(reset: () => void) {
    stopSpeech()
    const controller = new AbortController()
    current.current = active = controller
    const { signal } = controller
    const id = crypto.randomUUID()
    signal.addEventListener('abort', () => {
      current.current = active = undefined
      void window.relay.call('speech', { action: 'cancel', id }).catch(() => {})
      reset()
    }, { once: true })
    window.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      controller.abort()
    }, { capture: true, signal })
    document.addEventListener('visibilitychange', () => { if (document.hidden) controller.abort() }, { signal })
    function fail(e: any) {
      if (signal.aborted) return
      controller.abort()
      if (e.name === 'NotAllowedError') toast('请在系统隐私设置中允许应用使用麦克风。')
      else if (e.name === 'NotFoundError') toast('没有找到麦克风。')
      else toast(e.message?.replace(/^.*Error: /, '') || '语音服务不可用。')
    }
    return { id, signal, fail, end: () => controller.abort() }
  }
  return { begin, stop }
}

export function useDictation(input: RefObject<HTMLTextAreaElement | null>, set: (value: string) => void,
  toast: Toast, disabled = false) {
  const { begin, stop } = useSpeech(toast)
  const [phase, setPhase] = useState<'idle' | 'opening' | 'recording' | 'transcribing' | 'pending'>('idle')
  const [seconds, setSeconds] = useState(0)
  const confirm = useRef<() => void>(undefined)
  useEffect(() => { if (disabled) stop() }, [disabled, stop])

  async function start() {
    const field = input.current
    if (!field) return
    const { value, selectionStart, selectionEnd } = field
    const { id, signal, fail, end } = begin(() => {
      confirm.current = undefined
      setPhase('idle')
    })
    setPhase('opening')
    try {
      const status = await window.relay.call<SpeechStatus>('speech', { action: 'status', checkInput: true })
      if (signal.aborted) return
      if (!status.configured[status.input]) throw Error(status.input === 'magpie' ? magpieUnavailable
        : '请先在「设置 → 通用 → 语音」中填写语音转文字的 API Key。')
      const finish = await startRecording(signal, () => fail(Error('麦克风已断开或录音被中断。')))
      if (signal.aborted) return
      setPhase('recording')
      setSeconds(0)
      const started = performance.now()
      const clock = window.setInterval(() => setSeconds(Math.floor((performance.now() - started) / 1000)), 1000)
      const timeout = window.setTimeout(() => confirm.current?.(), recordingLimit * 1000)
      function clear() {
        clearInterval(clock)
        clearTimeout(timeout)
        window.removeEventListener('blur', end)
      }
      window.addEventListener('blur', end, { signal })
      signal.addEventListener('abort', clear, { once: true })
      confirm.current = async () => {
        clear()
        confirm.current = undefined
        setPhase('transcribing')
        try {
          const audio = await finish(recordingLimit)
          if (signal.aborted) return
          const text = await window.relay.call<string>('speech', { action: 'transcribe', audio, id })
          if (signal.aborted || input.current !== field) return end()
          const insert = () => {
            field.focus()
            // Use Chromium's native edit to retain undo and notify the normal React draft handler.
            if (document.activeElement !== field || !document.execCommand('insertText', false, text)) {
              field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end')
              set(field.value)
            }
            end()
          }
          if (field.value === value && field.selectionStart === selectionStart && field.selectionEnd === selectionEnd) insert()
          else {
            confirm.current = insert
            setPhase('pending')
            toast('草稿或光标已变化，请选择插入位置，再点击「插入听写」。')
          }
        } catch (e) { fail(e) }
      }
    } catch (e) { fail(e) }
  }
  const active = phase !== 'idle'
  const button = !active ? <button type="button" className="voiceButton" title="语音输入" aria-label="语音输入"
    disabled={disabled} onClick={start}><Mic size={17} /></button> : <div className="row voiceCapture">
    <button type="button" className="voiceButton" title="取消听写" aria-label="取消听写" onClick={stop}><X size={16} /></button>
    {phase === 'recording' ? <>
      <span role="timer">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
      <button type="button" className="voiceButton" title="结束录音并转写" aria-label="结束录音并转写"
        onClick={() => confirm.current?.()}><Check size={17} /></button>
    </> : phase === 'pending' ? <button onClick={() => confirm.current?.()}>插入听写</button> :
      <span role="status"><LoaderCircle className="spin" size={14} />{phase === 'opening' ? '准备录音' : '转写中'}</span>}
  </div>
  return { active, button }
}

export function ReadAloud({ text, toast }: { text: string; toast: Toast }) {
  const [playing, setPlaying] = useState(false)
  const { begin, stop } = useSpeech(toast)
  async function play() {
    const { signal, id, end, fail } = begin(() => setPlaying(false))
    setPlaying(true)
    try {
      const { speechText } = await import('./speech-text')
      if (signal.aborted) return
      const plain = speechText(text)
      const segments = segmentSpeech(plain, { maxCharacters: 4096, targetMs: 30000 })
      if (!segments.length) throw Error('这条回复没有可朗读的正文。')
      const player = createPcmPlayer()
      const off = window.relay.onSpeech((request, pcm) => {
        if (request !== id || signal.aborted) return
        try { player.enqueue(pcm, playbackRate) } catch (e) { fail(e) }
      })
      signal.addEventListener('abort', () => { off(); player.close() }, { once: true })
      // Pace paid requests by playback, so stopping early keeps later paragraphs local.
      async function drain(seconds: number) {
        while (!signal.aborted && player.bufferedSeconds() > seconds)
          await new Promise(resolve => setTimeout(resolve, 100))
      }
      for (const range of segments) {
        await drain(5)
        if (signal.aborted) return
        await window.relay.call('speech', { action: 'speak', id, text: plain.slice(range.start, range.end) })
      }
      await drain(0)
      end()
    } catch (e) { fail(e) }
  }
  const label = playing ? '停止朗读' : '朗读回复'
  return <button title={label} aria-label={label} aria-pressed={playing} onClick={playing ? stop : play}>
    {playing ? <Square size={13} fill="currentColor" /> : <Volume2 size={15} />}
  </button>
}
