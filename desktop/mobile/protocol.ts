import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

export type Credential = { room: string; secret: string }
export const maxPlain = 180 * 1024
export const random = (size: number) => randomBytes(size).toString('base64url')
export const credential = (): Credential => ({ room: random(16), secret: random(32) })
export function decode(text: unknown, size?: number) {
  if (typeof text !== 'string' || text.length > 262144 || !/^[\w-]+$/.test(text)) throw Error('Invalid encoding')
  const bytes = Buffer.from(text, 'base64url')
  if ((size !== undefined && bytes.length !== size) || bytes.toString('base64url') !== text)
    throw Error('Invalid length')
  return bytes
}

export function relayURL(value: string, dev: boolean) {
  const url = new URL(value)
  if (!/^wss?:\/\/[^/?#@\\\s]+\/v1\/relay$/.test(value) || url.username || url.password ||
      url.pathname !== '/v1/relay' || url.hostname === 'relay.example.com' ||
      (url.protocol !== 'wss:' && !(dev && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))))
    throw Error('请输入有效的安全中转地址。')
  return url.href
}

export function exact(value: any, required: string[], optional: string[] = []) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key))
}

const seqBytes = (n: bigint) => {
  const seq = Buffer.alloc(8)
  seq.writeBigUInt64BE(n)
  return seq
}
export function channel(auth: Credential, h: string, p: string, side: 'mac' | 'ios' = 'mac') {
  const room = decode(auth.room, 16)
  const salt = Buffer.concat([decode(h, 32), decode(p, 32)])
  const key = (name: string) => Buffer.from(hkdfSync('sha256', decode(auth.secret, 32), salt, 'abf/mobile/v1/' + name, 32))
  const mac = key('mac-to-ios'), ios = key('ios-to-mac')
  let sent = 0n, received = 0n, destroyed = false
  return {
    destroy() { mac.fill(0); ios.fill(0); destroyed = true },
    seal(message: unknown) {
      const plain = Buffer.from(JSON.stringify(message))
      if (destroyed || plain.length > maxPlain) throw Error('Invalid message')
      const seq = seqBytes(++sent)
      const cipher = createCipheriv('aes-256-gcm', side === 'mac' ? mac : ios, Buffer.concat([Buffer.alloc(4), seq]))
      cipher.setAAD(Buffer.concat([room, seq]))
      return Buffer.concat([seq, cipher.update(plain), cipher.final(), cipher.getAuthTag()]).toString('base64url')
    },
    open(payload: unknown) {
      const frame = decode(payload)
      if (destroyed || frame.length <= 24 || frame.length > maxPlain + 24 || frame.readBigUInt64BE() !== received + 1n)
        throw Error('Invalid frame')
      const seq = frame.subarray(0, 8)
      const cipher = createDecipheriv('aes-256-gcm', side === 'mac' ? ios : mac, Buffer.concat([Buffer.alloc(4), seq]))
      cipher.setAuthTag(frame.subarray(-16))
      cipher.setAAD(Buffer.concat([room, seq]))
      const plain = Buffer.concat([cipher.update(frame.subarray(8, -16)), cipher.final()])
      const message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain))
      received++
      return message
    }
  }
}
