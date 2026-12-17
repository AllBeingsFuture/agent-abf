import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { phases, type Task } from './shared.js'
import { mobilePage, mobileScript } from './mobilePage.js'

type Host = {
  state: { tasks: Task[] }
  command(op: string, data: unknown): Promise<unknown>
}
type Share = {
  id: string
  reply: boolean
  approve: boolean
  expires: number
  key: string
  server: Server
  timer?: NodeJS.Timeout
}
let active: Share | undefined

export function closeMobile() {
  if (!active) return
  const share = active
  active = undefined
  clearTimeout(share.timer)
  share.server.close()
  share.server.closeAllConnections()
}

const find = (engine: Host, id: string) =>
  engine.state.tasks.find((task) => task.id === id && !task.archived && task.project !== 'sample')
const valid = (share: Share) => active === share && Date.now() < share.expires
const canReply = (task: Task) => ['review', 'paused', 'failed', 'done'].includes(task.phase)

async function handle(engine: Host, share: Share, req: IncomingMessage, res: ServerResponse) {
  const respond = (status: number, data = '', type = 'application/json') => {
    res.writeHead(status, {
      'Content-Type': type + '; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    })
    res.end(data)
  }
  if (req.method === 'GET' && req.url === '/') return respond(200, mobilePage, 'text/html')
  if (req.method === 'GET' && req.url === '/mobile.js')
    return respond(200, mobileScript, 'text/javascript')
  const received = Buffer.from(req.headers.authorization ?? '')
  const expected = Buffer.from('Bearer ' + share.key)
  if (!valid(share) || received.length !== expected.length || !timingSafeEqual(received, expected))
    return respond(401)
  const task = find(engine, share.id)
  if (!task) return respond(410)
  if (req.method === 'GET' && req.url === '/task') {
    return respond(200, JSON.stringify({
      title: task.title,
      phase: phases[task.phase],
      reply: share.reply && canReply(task),
      approvals: share.approve ? task.approvals : [],
      messages: task.messages.filter((m) => m.role === 'user' || m.role === 'agent')
        .slice(-12).map(({ role, text }) => ({ role, text: text.slice(-4000) })),
    }))
  }
  if (req.method !== 'POST' || req.url !== '/action') return respond(404)
  if (req.headers['content-type'] !== 'application/json') return respond(415)
  const size = Number(req.headers['content-length'])
  if (!Number.isInteger(size) || size < 1 || size > 16384) return respond(413)
  let payload = ''
  req.setEncoding('utf8')
  for await (const chunk of req) payload += chunk
  const data = JSON.parse(payload)
  if (!valid(share) || task !== find(engine, share.id)) return respond(410)
  if (data?.action === 'reply' && share.reply && canReply(task) &&
      typeof data.text === 'string' && data.text.trim() && data.text.length <= 4000) {
    await engine.command('send', { id: task.id, text: data.text })
  } else if (data?.action === 'approve' && share.approve && task.phase === 'waiting' &&
      task.approvals.some((q) => q.id === data.key && q.choices.some((c) => c.id === data.choice))) {
    await engine.command('permission', { id: task.id, key: data.key, choice: data.choice })
  } else return respond(403)
  respond(204)
}

export async function mobile(engine: Host, d: { action?: string; id?: string; reply?: boolean; approve?: boolean }) {
  if (active && (!valid(active) || !find(engine, active.id))) closeMobile()
  if (d.action === 'stop') closeMobile()
  if (d.action === 'start') {
    const id = d.id
    if (!id || !find(engine, id)) throw Error('请先选择可用的会话。')
    if (active) throw Error('请先关闭原有手机连接。')
    const server = createServer({ requestTimeout: 12000, headersTimeout: 8000 }, (req, res) => {
      void handle(engine, share, req, res).catch(() => {
        if (!res.headersSent) res.writeHead(400)
        res.end()
      })
    })
    server.maxConnections = 12
    const share: Share = {
      server, id, reply: d.reply === true, approve: d.approve === true,
      key: randomBytes(32).toString('base64url'), expires: Date.now() + 3600000,
    }
    active = share
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => resolve())
      })
      if (active !== share) {
        server.close()
        return { enabled: false }
      }
      share.timer = setTimeout(closeMobile, 3600000).unref()
    } catch (err) {
      if (active === share) closeMobile()
      throw err
    }
  }
  const address = active?.server.address()
  if (!active || !address || typeof address === 'string') return { enabled: false }
  const { id, reply, approve, expires, key } = active
  return { enabled: true, id, reply, approve, expires, url: 'http://127.0.0.1:' + address.port, key }
}
