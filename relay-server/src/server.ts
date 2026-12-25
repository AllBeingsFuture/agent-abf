import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'

export function config(env = process.env) {
  function integer(key: string, fallback: number, min: number, max: number) {
    const n = Number(env[key] ?? fallback)
    if (!Number.isSafeInteger(n) || n < min || n > max) throw Error('Invalid ' + key)
    return n
  }
  const token = env.HOST_TOKEN ?? ''
  if (!/^[A-Za-z0-9_-]{43,256}$/.test(token) || Buffer.from(token, 'base64url').length < 32 ||
      new Set(token).size < 12 || /example|replace|change.?me/i.test(token))
    throw Error('Set HOST_TOKEN to at least 32 random bytes encoded as base64url')
  const ping = integer('PING_SECONDS', 20, 1, 300)
  return {
    token, host: env.HOST || '127.0.0.1', port: integer('PORT', 8787, 1, 65535),
    maxRooms: integer('MAX_ROOMS', 100, 1, 10000),
    maxFrame: integer('MAX_FRAME_BYTES', 262144, 256, 262144),
    ping, idle: integer('IDLE_SECONDS', 60, ping + 1, 3600),
  }
}

class Budget {
  private start = 0
  private used = 0
  take(limit: number) {
    const now = Date.now()
    if (now - this.start >= 1000) { this.used = 0; this.start = now }
    return ++this.used <= limit
  }
}
type Room = { host: WebSocket; phone?: WebSocket; budget: Budget }
type Client = { id?: string; last: number; timeout?: NodeJS.Timeout; closed?: boolean }

const encoded = (s: unknown): s is string => typeof s === 'string' && /^[\w-]+$/.test(s) &&
  Buffer.from(s, 'base64url').toString('base64url') === s

export function relay(c: ReturnType<typeof config>) {
  const rooms = new Map<string, Room>()
  const clients = new Map<WebSocket, Client>()
  const ips = new Map<string, { open: Budget; frames: Budget; seen: number }>()
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/healthz') return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
  })
  server.maxConnections = c.maxRooms * 3 + 32
  server.headersTimeout = 10000
  const wss = new WebSocketServer({ noServer: true, maxPayload: c.maxFrame, perMessageDeflate: false })
  function send(ws: WebSocket, data: object) {
    if (ws.readyState !== WebSocket.OPEN || clients.get(ws)?.closed) return
    const text = JSON.stringify({ v: 1, ...data })
    if (ws.bufferedAmount + Buffer.byteLength(text) > c.maxFrame * 4) return ws.terminate()
    ws.send(text)
  }
  function reject(ws: WebSocket, code: string) {
    send(ws, { type: 'error', code })
    const info = clients.get(ws)
    if (info) info.closed = true
    ws.close(1008, code)
    setTimeout(() => ws.terminate(), 1000).unref()
  }
  server.on('upgrade', (req, socket, head) => {
    const deny = (status: string) => socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\n\r\n')
    if (req.url !== '/v1/relay' || req.method !== 'GET' || req.headers.origin) return deny('403 Forbidden')
    const ip = req.socket.remoteAddress || ''
    let bucket = ips.get(ip)
    if (!bucket) {
      if (ips.size >= 10000) return deny('429 Too Many Requests')
      ips.set(ip, bucket = { open: new Budget(), frames: new Budget(), seen: 0 })
    }
    bucket.seen = Date.now()
    if (!bucket.open.take(40) || clients.size >= c.maxRooms * 2 + 16) return deny('429 Too Many Requests')
    const header = req.headers.authorization
    const expected = Buffer.from('Bearer ' + c.token)
    const host = header !== undefined
    if (host && (Buffer.byteLength(header) !== expected.length || !timingSafeEqual(Buffer.from(header), expected)))
      return deny('401 Unauthorized')
    wss.handleUpgrade(req, socket, head, ws => {
      const info: Client = { last: Date.now(), timeout: setTimeout(() => reject(ws, 'bad_frame'), 5000) }
      clients.set(ws, info)
      ws.on('pong', () => { info.last = Date.now() })
      ws.on('error', () => ws.terminate())
      ws.on('close', () => {
        clearTimeout(info.timeout)
        clients.delete(ws)
        if (!info.id) return
        const room = rooms.get(info.id)
        if (room?.host === ws) {
          rooms.delete(info.id)
          if (room.phone) reject(room.phone, 'offline')
        } else if (room?.phone === ws) {
          delete room.phone
          send(room.host, { type: 'peer', online: false })
        }
      })
      ws.on('message', (raw, binary) => {
        if (info.closed || ws.readyState !== WebSocket.OPEN) return
        bucket.seen = Date.now()
        if (!bucket.frames.take(500)) return reject(ws, 'rate_limited')
        if (binary) return reject(ws, 'bad_frame')
        let m
        try { m = JSON.parse(raw.toString()) } catch { return reject(ws, 'bad_frame') }
        if (!m || typeof m !== 'object' || Array.isArray(m)) return reject(ws, 'bad_frame')
        if (m.v !== 1) return reject(ws, 'unsupported_version')
        if (Object.keys(m).length !== 3) return reject(ws, 'bad_frame')
        if (!info.id) {
          if (!['host', 'join'].includes(m.type) || !encoded(m.room) || m.room.length !== 22)
            return reject(ws, 'bad_frame')
          if ((m.type === 'host') !== host) return reject(ws, 'unauthorized')
          const room = rooms.get(m.room)
          if (host) {
            if (room || rooms.size >= c.maxRooms) return reject(ws, 'busy')
            rooms.set(m.room, { host: ws, budget: new Budget() })
          } else {
            if (!room || room.host.readyState !== WebSocket.OPEN) return reject(ws, 'offline')
            if (room.phone) return reject(ws, 'busy')
            room.phone = ws
          }
          clearTimeout(info.timeout)
          info.id = m.room
          send(ws, { type: 'ready' })
          if (room) {
            send(room.host, { type: 'peer', online: true })
            send(ws, { type: 'peer', online: true })
          }
          return
        }
        const room = rooms.get(info.id)
        if (!room || (host ? room.host : room.phone) !== ws) return reject(ws, 'offline')
        if (!room.budget.take(100)) return reject(ws, 'rate_limited')
        if (m.type !== 'data' || !encoded(m.payload)) return reject(ws, 'bad_frame')
        const peer = host ? room.phone : room.host
        if (!peer || peer.readyState !== WebSocket.OPEN) return reject(ws, 'offline')
        send(peer, { type: 'data', payload: m.payload })
      })
    })
  })
  const heartbeat = setInterval(() => {
    const now = Date.now()
    for (const [ip, b] of ips) if (now - b.seen > 60000) ips.delete(ip)
    for (const [ws, info] of clients) {
      if (now - info.last >= c.idle * 1000) ws.terminate()
      else if (ws.readyState === WebSocket.OPEN) ws.ping()
    }
  }, c.ping * 1000)
  return { server, close() {
    clearInterval(heartbeat)
    for (const ws of clients.keys()) ws.terminate()
    wss.close()
    server.close()
  } }
}
