// Adapted from DeepSeek Harness (MIT). See public/deepseek-harness-LICENSE.txt.
export function encodeWave(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (at: number, value: string): void => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i) }
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE'); text(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (const [i, sample] of samples.entries()) {
    const value = Math.max(-1, Math.min(1, sample))
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
  }
  return bytes
}

/** Seconds between queuing a chunk and its earliest start, so the first samples are not cut. */
const LEAD_SECONDS = 0.03
/** Divisor that maps a signed 16-bit sample to the -1..1 range of Web Audio. */
const INT16_RANGE = 32_768

/**
 * Open one audio output. Chunks play back to back; after a gap in arrival the next chunk starts at once.
 * @param context - audio output; the default opens the device's default output.
 * @returns the player, which closes the context when closed.
 */
export function createPcmPlayer(context: AudioContext = new AudioContext()) {
  const playing = new Set<AudioBufferSourceNode>()
  let end = 0
  return {
    enqueue(pcm: Uint8Array, sampleRate: number) {
      const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
      const buffer = context.createBuffer(1, pcm.byteLength >> 1, sampleRate)
      const channel = buffer.getChannelData(0)
      for (let index = 0; index < channel.length; index++) channel[index] = view.getInt16(index * 2, true) / INT16_RANGE
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(context.destination)
      const start = Math.max(end, context.currentTime + LEAD_SECONDS)
      source.start(start)
      end = start + buffer.duration
      playing.add(source)
      source.addEventListener('ended', () => { playing.delete(source) }, { once: true })
    },
    bufferedSeconds: () => Math.max(0, end - context.currentTime),
    close() {
      for (const source of playing) source.stop()
      playing.clear()
      void context.close()
    },
  }
}

// A permission prompt can finish after the user switches conversations or cancels.
export async function startRecording(signal: AbortSignal, interrupted: () => void) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false })
  const tracks = stream.getTracks()
  const release = () => tracks.forEach(track => track.stop())
  try {
    signal.throwIfAborted()
    const recorder = new MediaRecorder(stream)
    const chunks: Blob[] = []
    recorder.ondataavailable = event => { if (!signal.aborted && event.data.size) chunks.push(event.data) }
    recorder.onerror = interrupted
    for (const track of tracks) track.addEventListener('ended', interrupted, { signal })
    signal.addEventListener('abort', () => {
      if (recorder.state === 'recording') recorder.stop()
      release()
    }, { once: true })
    recorder.start()
    return async (limit: number) => {
      await new Promise<void>((resolve, reject) => {
        recorder.onstop = () => resolve()
        recorder.onerror = () => reject(Error('录音失败，请重试。'))
        recorder.stop()
        release()
      })
      signal.throwIfAborted()
      const blob = new Blob(chunks, { type: recorder.mimeType })
      if (!blob.size) throw Error('没有录到声音，请重试。')
      // decodeAudioData resamples to the context rate. Render into one channel for stereo microphones.
      const decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await blob.arrayBuffer())
      signal.throwIfAborted()
      const offline = new OfflineAudioContext(1, Math.min(decoded.length, limit * 16000), 16000)
      const source = offline.createBufferSource()
      source.buffer = decoded
      source.connect(offline.destination)
      source.start()
      const mono = await offline.startRendering()
      signal.throwIfAborted()
      return encodeWave(mono.getChannelData(0))
    }
  } catch (e) {
    release()
    throw e
  }
}
