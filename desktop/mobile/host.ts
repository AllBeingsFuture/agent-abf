import WebSocket from 'ws'
import { channel, decode, exact, random, type Credential } from './protocol.js'

type Hooks = {
  ready(): void
  peer(online: boolean): void
  message(message: any): void
  closed(code: string): void
}
export class Host {
  private ws: WebSocket
  private timer?: NodeJS.Timeout
  private idle?: NodeJS.Timeout
  private h?: string
  private session?: ReturnType<typeof channel>
  private reason = 'offline'
  private stopped = false
  connected = false
  authenticated = false
  generation = 0

  constructor(url: string, token: string, private auth: Credential, private hooks: Hooks) {
    const ws = this.ws = new WebSocket(url, {
      headers: { Authorization: 'Bearer ' + token }, maxPayload: 262144, perMessageDeflate: false,
      followRedirects: false, handshakeTimeout: 8000
    })
    this.deadline()
    ws.on('open', () => {
      this.watch()
      this.frame({ type: 'host', room: auth.room })
    })
    ws.on('ping', () => this.watch())
    ws.on('unexpected-response', (_request, response) => {
      this.reason = response.statusCode === 401 ? 'unauthorized' : 'offline'
      response.destroy()
      ws.terminate()
    })
    ws.on('error', () => ws.terminate())
    ws.on('message', (data, binary) => {
      if (this.stopped || ws.readyState !== WebSocket.OPEN) return
      try {
        if (binary) throw Error()
        this.receive(JSON.parse(data.toString()))
      } catch { ws.terminate() }
    })
    ws.on('close', () => {
      this.reset()
      clearTimeout(this.idle)
      this.connected = false
      if (!this.stopped) hooks.closed(this.reason)
    })
  }
  private watch() {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.ws.terminate(), 75000)
  }
  private deadline() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.ws.terminate(), 10000)
  }
  private reset() {
    clearTimeout(this.timer)
    this.session?.destroy()
    this.h = this.session = undefined
    this.authenticated = false
    this.generation++
  }
  private frame(obj: object) {
    if (this.stopped || this.ws.readyState !== WebSocket.OPEN) return
    if (this.ws.bufferedAmount > 1024 * 1024) return this.ws.terminate()
    this.ws.send(JSON.stringify({ v: 1, ...obj }))
  }
  private receive(m: any) {
    if (m.v !== 1) throw Error()
    if (m.type === 'error') {
      this.reason = ['unauthorized', 'busy', 'rate_limited'].includes(m.code) ? m.code : 'offline'
      return this.ws.terminate()
    }
    if (!this.connected) {
      if (m.type !== 'ready' || !exact(m, ['v','type'])) throw Error()
      clearTimeout(this.timer)
      this.connected = true
      return this.hooks.ready()
    }
    if (m.type === 'peer' && exact(m, ['v','type','online']) && typeof m.online === 'boolean') {
      if (m.online) {
        if (this.h || this.session) throw Error()
        this.deadline()
        this.h = random(32)
        this.frame({ type: 'data', payload: this.h })
      } else {
        this.reset()
        this.hooks.peer(false)
      }
      return
    }
    if (m.type !== 'data' || !exact(m, ['v','type','payload'])) throw Error()
    if (this.h) {
      decode(m.payload, 32)
      this.session = channel(this.auth, this.h, m.payload)
      this.h = undefined
      return this.frame({ type: 'data', payload: this.session.seal({ type: 'confirm' }) })
    }
    if (!this.session) throw Error()
    const message = this.session.open(m.payload)
    if (!this.authenticated) {
      if (!exact(message, ['type']) || message.type !== 'confirm') throw Error()
      clearTimeout(this.timer)
      this.authenticated = true
      return this.hooks.peer(true)
    }
    this.hooks.message(message)
  }
  send(message: object) {
    if (!this.authenticated || !this.session) return
    try { this.frame({ type: 'data', payload: this.session.seal(message) }) }
    catch { this.ws.terminate() }
  }
  close() {
    this.stopped = true
    this.reset()
    clearTimeout(this.idle)
    this.ws.terminate()
  }
}
