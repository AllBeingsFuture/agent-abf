import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { get } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Installation } from './installation.js'

// Direct loopback requests only. No ambient proxies, redirects or cookies.
async function json(url: string, key?: string) {
  const signal = AbortSignal.timeout(2000)
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    get(url, { signal, agent: false, headers: key ? { Authorization: 'Bearer ' + key } : undefined }, resolve)
      .on('error', reject)
  })
  let body = ''
  for await (const chunk of response.setEncoding('utf8')) {
    body += chunk
    if (body.length > 1_048_576) throw Error()
  }
  if (response.statusCode !== 200) throw Error()
  return JSON.parse(body)
}

// Magpie's selfproof.go challenge distinguishes the user's local gateway
// from an unrelated process or a different user's Magpie on the same port.
// The server creates self-secret lazily on the very first challenge.
export async function identify(app: Installation, origin: string, starting?: AbortSignal) {
  const nonce = randomBytes(24).toString('hex')
  let info: { name: string; version: string; self: string; pid?: number; serves?: string }
  const until = Date.now() + 5000
  while (true) {
    starting?.throwIfAborted()
    try {
      info = await json(origin + '/?self=' + nonce)
      if (info?.name !== 'magpie' || typeof info.version !== 'string' || !/^[\w.+-]{1,80}$/.test(info.version)) throw Error()
      break
    } catch (e) {
      if (!starting || Date.now() >= until || (e as NodeJS.ErrnoException).code !== 'ECONNREFUSED')
        throw Error('未连接到本机 Magpie 网关，请检查网关状态和端口。')
      await delay(100, undefined, { signal: starting })
    }
  }
  try {
    const secret = (await readFile(join(app.config, 'self-secret'), 'utf8')).trim()
    if (!/^[a-f0-9]{64}$/i.test(secret) || typeof info.self !== 'string' || !/^[a-f0-9]{64}$/i.test(info.self)) throw Error()
    const expected = createHmac('sha256', Buffer.from(secret, 'hex')).update(nonce).digest()
    if (!timingSafeEqual(expected, Buffer.from(info.self, 'hex'))) throw Error()
  } catch { throw Error('无法验证本机 Magpie 网关身份，请检查是否使用了同一配置或更新 Magpie。') }
  return { version: info.version, pid: info.pid, serves: info.serves }
}

// The official gateway counts agent requests, queued work and parked tool
// calls separately. An unavailable counter is not a safe restart point.
export async function gatewayIdle(baseUrl: string, apiKey: string) {
  try {
    const data = await json(baseUrl + '/magpie/concurrency', apiKey)
    return data.object === 'concurrency' && data.requests === 0 && data.tools === 0 && (data.waiting ?? 0) === 0
  } catch { return false }
}
