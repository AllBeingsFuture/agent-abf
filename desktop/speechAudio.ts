// Adapted from DeepSeek Harness (MIT). See public/deepseek-harness-LICENSE.txt.
import { randomUUID } from 'node:crypto'

export function validateWave(audio: Uint8Array, maxDurationSeconds: number) {
  const data = Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength)
  if (data.length < 46 || data.toString('latin1', 0, 4) !== 'RIFF'
    || data.toString('latin1', 8, 12) !== 'WAVE' || data.toString('latin1', 12, 16) !== 'fmt '
    || data.readUInt32LE(16) !== 16 || data.readUInt16LE(20) !== 1 || data.readUInt16LE(22) !== 1
    || data.readUInt32LE(24) !== 16000 || data.readUInt32LE(28) !== 32000
    || data.readUInt16LE(32) !== 2 || data.readUInt16LE(34) !== 16
    || data.toString('latin1', 36, 40) !== 'data' || data.readUInt32LE(4) !== data.length - 8
    || data.readUInt32LE(40) !== data.length - 44 || (data.length - 44) % 2 !== 0) {
    throw new Error('录音格式无效，请重新录制。')
  }
  const seconds = (data.length - 44) / 32000
  if (seconds > maxDurationSeconds) throw new Error('录音超过时长限制。')
}

// Encode bytes directly. Undici's FormData pump can reject after a cancelled upload.
export function multipartBody(recording: Uint8Array, model?: string) {
  const boundary = `abf-speech-${randomUUID()}`
  const body = Buffer.concat([
    ...(model ? [Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${model}\r\n`)] : []),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="recording.wav"\r\nContent-Type: audio/wav\r\n\r\n`),
    recording, Buffer.from(`\r\n--${boundary}--\r\n`),
  ])
  return { body, contentType: `multipart/form-data; boundary=${boundary}` }
}

/**
 * Re-cut a PCM byte stream whose chunks split anywhere into frames that each decode on their own.
 * @param audio - 16-bit PCM bytes in playback order.
 * @param frameBytes - even, positive size of every frame but the last.
 * @returns frames of `frameBytes` bytes, then one shorter frame of whole samples; a final odd byte is dropped.
 */
export async function* pcmFrames(audio: AsyncIterable<Uint8Array>, frameBytes: number): AsyncGenerator<Uint8Array> {
  let pending: Uint8Array = new Uint8Array(0)
  for await (const chunk of audio) {
    pending = pending.byteLength === 0 ? chunk : Buffer.concat([pending, chunk])
    let offset = 0
    for (; pending.byteLength - offset >= frameBytes; offset += frameBytes) yield pending.subarray(offset, offset + frameBytes)
    pending = pending.subarray(offset)
  }
  const whole = pending.byteLength - pending.byteLength % 2
  if (whole > 0) yield pending.subarray(0, whole)
}
