import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { phases, type Task } from './shared.js'
import { validateAnswer } from './questions.js'
import { mobilePage, mobileScript } from './mobilePage.js'
import type { Engine } from './engine.js'

type Host = Pick<Engine, 'state' | 'command' | 'create' | 'save' | 'quitting'>
type Share = {
  id: string
  reply: boolean
  approve: boolean
  answer: boolean
  diff: boolean
  reviews: boolean
  requests?: Map<string, number>
  reading?: boolean
  pairing?: { code: string; origin: string; expires: number }
  pairedKey?: string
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
  engine.state.tasks.find((task) => task.id === id && !task.archived && !task.folded && !task.mobilePending && task.project !== 'sample')
const canRequest = (engine: Host, task: Task) =>
  !engine.quitting && task.project !== 'chat' && engine.state.projects.some(p => p.id === task.project && !p.removed)
const maxRequests = 5

function reviewSummary(engine: Host, task: Task) {
  const pr = task.pr
  const reviews = engine.state.tasks.filter(r => r.role === 'reviewer' && r.origin === task.id &&
    r.project === task.project && !r.archived && !r.folded && r.phase === 'done')
    .sort((a, b) => b.updated - a.updated).slice(0, 3).map(r => {
      const result = r.reviewResult
      const text = result ? result.issues.join('\n') || '未发现问题' :
        r.messages.findLast(m => m.role === 'agent')?.text || '未收到审查意见'
      return { at: r.updated, auto: !!r.autoReviewRun, text: text.slice(0, 2000), truncated: text.length > 2000 }
    })
  return {
    pull: pr && { number: pr.number, state: pr.state, ci: pr.ci, review: pr.review, at: pr.checkedAt },
    reviews,
  }
}

// A phone may only propose work in the project selected on this Mac. Creating
// a paused task synchronously prevents any scheduler or worker from starting it.
function submitRequest(engine: Host, task: Task, requests: Map<string, number>, text: string) {
  const prior = requests.get(text)
  if (prior != null) return prior
  if (requests.size >= maxRequests) return
  const title = '手机 · ' + text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 60)
  const draft = engine.create(task.project, 'codex', title, text, 'worker', { codexMode: 'read-only' })
  draft.phase = 'paused'
  draft.mobilePending = true
  draft.messages.push({ role: 'system', text: '来自手机的任务，尚未启动。请核对内容后在 Mac 上确认。默认使用只读 Codex，不运行初始化和测试命令。' })
  requests.set(text, draft.seq)
  engine.save()
  return draft.seq
}
const valid = (share: Share) => active === share && Date.now() < share.expires
const canReply = (task: Task) => ['review', 'paused', 'failed', 'done'].includes(task.phase)
const question = (task: Task) => task.phase === 'waiting' ? task.approvals.find(q => q.fields) : undefined
const secret = () => randomBytes(32).toString('base64url')

function tunnelOrigin(value?: string) {
  if (typeof value === 'string' && value.length <= 320 && /^https:\/\/[^\s/?#@\\]+\/?$/i.test(value)) {
    const url = URL.parse(value)
    if (url && !/^(?:localhost\.?|127\..*|\[::1\]|0\.0\.0\.0)$/.test(url.hostname))
      return url.origin
  }
  throw Error('请填写手机可访问的可信 HTTPS 隧道根地址，不含路径、参数或账号。')
}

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
  // Mobile browsers can require a service worker for showNotification. Its narrow
  // scope never handles the task page or API, and it has no push subscription.
  if (req.method === 'GET' && req.url === '/abf-status/worker.js')
    return respond(200, 'self.onactivate = () => {}', 'text/javascript')
  const received = Buffer.from(req.headers.authorization ?? '')
  function matches(key?: string) {
    if (!key) return false
    const expected = Buffer.from('Bearer ' + key)
    return received.length === expected.length && timingSafeEqual(received, expected)
  }
  if (!valid(share)) return respond(401)
  if (req.method === 'POST' && req.url === '/pair') {
    const ticket = share.pairing
    if (!ticket || Date.now() >= ticket.expires || req.headers.origin !== ticket.origin ||
        !matches(ticket.code) || !find(engine, share.id)) return respond(401)
    // Consume before yielding. A new scan replaces only the previously paired phone.
    share.pairing = undefined
    share.pairedKey = secret()
    return respond(200, JSON.stringify({ key: share.pairedKey }))
  }
  const authorized = () => valid(share) && (matches(share.key) || matches(share.pairedKey))
  if (!authorized()) return respond(401)
  const task = find(engine, share.id)
  if (!task) return respond(410)
  if (req.method === 'POST' && req.url === '/disconnect') {
    if (matches(share.pairedKey)) share.pairedKey = undefined
    return respond(204)
  }
  if (req.method === 'GET' && req.url === '/diff') {
    if (!share.diff || !task.branch || !task.cwd) return respond(403)
    if (share.reading) return respond(429)
    share.reading = true
    try {
      const patch = await engine.command('diff', { id: task.id })
      if (!authorized() || task !== find(engine, share.id)) return respond(410)
      if (typeof patch !== 'string') return respond(503)
      return respond(200, JSON.stringify({ patch: patch.slice(0, 40000), truncated: patch.length > 40000 }))
    } finally {
      share.reading = false
    }
  }
  if (req.method === 'GET' && req.url === '/task') {
    const q = question(task)
    return respond(200, JSON.stringify({
      title: task.title,
      phase: q ? share.answer ? '待回答' : '请在 Mac 回答问题' : phases[task.phase],
      question: q && share.answer ? { id: q.id, title: q.title, detail: q.detail, fields: q.fields } : undefined,
      summary: share.reviews ? reviewSummary(engine, task) : undefined,
      remaining: share.requests && canRequest(engine, task) ? maxRequests - share.requests.size : undefined,
      diff: share.diff && !!task.branch && !!task.cwd,
      expires: share.expires,
      reply: share.reply && canReply(task),
      approvals: share.approve ? task.approvals.filter(q => !q.fields) : [],
      messages: task.messages.filter((m) => m.role === 'user' || m.role === 'agent')
        .slice(-12).map(({ role, text }) => ({ role, text: text.slice(-4000) })),
    }))
  }
  if (req.method !== 'POST' || req.url !== '/action') return respond(404)
  if (req.headers['content-type'] !== 'application/json') return respond(415)
  const size = Number(req.headers['content-length'])
  // An ACP answer allows up to 24,000 UTF-16 units, including non-ASCII text.
  if (!Number.isInteger(size) || size < 1 || size > (share.answer ? 98304 : 16384)) return respond(413)
  let payload = ''
  req.setEncoding('utf8')
  for await (const chunk of req) payload += chunk
  const data = JSON.parse(payload)
  if (!authorized() || task !== find(engine, share.id)) return respond(410)
  if (data?.action === 'answer' && share.answer) {
    const q = question(task)
    if (!q?.fields || q.id !== data.key) return respond(403)
    let answer
    try { answer = validateAnswer(q.fields, data.answer?.action, data.answer?.content) }
    catch (error) {
      return respond(422, JSON.stringify({ error: error instanceof Error ? error.message : '请检查回答内容。' }))
    }
    await engine.command('answer', { id: task.id, key: q.id, ...answer })
    return respond(204)
  }
  if (size > 16384) return respond(413)
  if (data?.action === 'request' && share.requests && canRequest(engine, task) &&
      typeof data.text === 'string' && data.text.trim() && data.text.length <= 4000) {
    const seq = submitRequest(engine, task, share.requests, data.text.trim())
    return seq == null ? respond(429) : respond(200, JSON.stringify({ seq }))
  }
  if (data?.action === 'reply' && share.reply && canReply(task) &&
      typeof data.text === 'string' && data.text.trim() && data.text.length <= 4000) {
    await engine.command('send', { id: task.id, text: data.text })
  } else if (data?.action === 'approve' && share.approve && task.phase === 'waiting' &&
      task.approvals.some((q) => !q.fields && q.id === data.key && q.choices.some((c) => c.id === data.choice))) {
    await engine.command('permission', { id: task.id, key: data.key, choice: data.choice })
  } else return respond(403)
  respond(204)
}

export async function mobile(engine: Host, d: {
  action?: string; id?: string; reply?: boolean; approve?: boolean; diff?: boolean; tunnel?: string
  reviews?: boolean; requests?: boolean; answer?: boolean
}) {
  if (active && (!valid(active) || !find(engine, active.id))) closeMobile()
  if (d.action === 'stop') closeMobile()
  if (d.action === 'start') {
    const id = d.id
    const task = id && find(engine, id)
    if (!id || !task) throw Error('请先选择可用的会话。')
    if (active) throw Error('请先关闭原有手机连接。')
    const server = createServer({ requestTimeout: 12000, headersTimeout: 8000 }, (req, res) => {
      void handle(engine, share, req, res).catch(() => {
        if (!res.headersSent) res.writeHead(400)
        res.end()
      })
    })
    server.maxConnections = 12
    const share: Share = {
      server, id, reply: d.reply === true, approve: d.approve === true, answer: d.answer === true,
      diff: d.diff === true && !!task.branch && !!task.cwd,
      reviews: d.reviews === true && task.role === 'worker' && task.project !== 'chat',
      requests: d.requests === true && canRequest(engine, task) ? new Map() : undefined,
      key: secret(), expires: Date.now() + 3600000,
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
  const { id, reply, approve, diff, expires, key } = active
  if (d.action === 'pair' || d.action === 'cancelPair') {
    if (d.id !== id) throw Error('共享会话已变更，请刷新。')
    active.pairing = d.action === 'pair'
      ? { origin: tunnelOrigin(d.tunnel), code: secret(), expires: Math.min(expires, Date.now() + 120000) }
      : undefined
  }
  if (active.pairing && Date.now() >= active.pairing.expires) active.pairing = undefined
  const ticket = active.pairing
  return {
    enabled: true, id, reply, approve, answer: active.answer, diff, reviews: active.reviews, requests: !!active.requests,
    expires, url: 'http://127.0.0.1:' + address.port, key,
    paired: !!active.pairedKey, pairExpires: ticket?.expires,
    pairUrl: d.action === 'pair' && ticket ? ticket.origin + '/#pair=' + ticket.code : undefined,
  }
}
