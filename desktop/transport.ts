import type { Readable, Writable } from 'node:stream'

// A single frame may contain a complete local state snapshot. Keep incomplete
// chunks as bytes so a split UTF-8 sequence is always decoded exactly once.
export function readFrames(input: Readable, maxBytes: () => number, onFrame: (value: any) => void, fail: () => void) {
  let parts: Buffer[] = [], bytes = 0, failed = false
  input.on('data', (chunk: Buffer) => {
    if (failed) return
    try {
      let start = 0
      while (start < chunk.length) {
        const end = chunk.indexOf(10, start)
        const part = chunk.subarray(start, end === -1 ? undefined : end)
        bytes += part.length
        if (bytes > maxBytes()) throw Error('超出传输限制。')
        parts.push(part)
        if (end === -1) return
        const value = JSON.parse(Buffer.concat(parts, bytes).toString('utf8'))
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('无效消息。')
        parts = []
        bytes = 0
        onFrame(value)
        start = end + 1
      }
    } catch {
      failed = true
      fail()
    }
  })
}

export function frame(output: Writable, data: unknown) {
  if (output.writable && !output.destroyed) output.write(JSON.stringify(data) + '\n')
}
