import { randomBytes, randomUUID, timingSafeEqual, X509Certificate } from 'node:crypto'
import { createServer, request, type Server, type RequestOptions } from 'node:https'
import type { IncomingMessage } from 'node:http'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import type { DatabaseSync } from 'node:sqlite'
import type { MemoryEntry } from './shared.js'
import type { TeamEvent, TeamState } from './memoryTypes.js'
import { atomic, clean } from './memoryCommon.js'
import type { MemoryVectors } from './memoryVectors.js'

type EventDraft = Partial<TeamEvent> & Pick<TeamEvent, 'author' | 'kind'>
type Vector = Record<string, number>
type Packet = { room: string; origin: string; vector: Vector; events: TeamEvent[] }
type Invite = { host: string; port: number; cert: string; token: string; room: string }
type Session = {
  id: string
  wing: string
  mode: TeamState['mode']
  last: number
  error: string
  invites: string[]
  peers: Map<string, number>
  server?: Server
  timer?: NodeJS.Timeout
  peer?: Invite
  remote: Vector
  busy?: boolean
  abort: AbortController
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const kinds = ['message', 'task', 'ack', 'patch', 'artifact', 'memory']
const maxBytes = 2400000
const optional = (s: string | undefined, size = 120) => (s ? clean(s, size) : '')
function exact(s: string | undefined, size: number) {
  if (!s) return ''
  clean(s, size)
  return s
}
function validate(d: EventDraft) {
  if (!kinds.includes(d.kind)) throw Error('协作事件类型无效。')
  const e = {
    author: clean(d.author, 80),
    recipient: optional(d.recipient, 80),
    kind: d.kind,
    topic: optional(d.topic),
    thread: optional(d.thread),
    status: optional(d.status, 60),
    branch: optional(d.branch, 256),
    base: optional(d.base, 128),
    done: optional(d.done, 2000),
    name: optional(d.name, 256),
    memory: optional(d.memory),
    body: exact(d.body, 32000),
    artifact: exact(d.artifact, 250000),
  }
  if (e.kind === 'task' && (!e.recipient || !e.done)) throw Error('请填写任务接收人和验收条件。')
  if (e.kind === 'ack' && (!e.thread || !e.status)) throw Error('请选择要确认的事件和状态。')
  if (e.kind === 'memory' && (!uuid.test(e.memory) || !e.name)) throw Error('记忆快照无效。')
  if (['patch', 'artifact'].includes(e.kind) ? !e.artifact : !e.body && e.kind !== 'ack') throw Error('请填写内容。')
  return e
}
async function body(input: IncomingMessage) {
  const data: Buffer[] = []
  let size = 0
  for await (const chunk of input) {
    size += chunk.length
    if (size > maxBytes) throw Error('协作数据包过大。')
    data.push(chunk)
  }
  return JSON.parse(Buffer.concat(data).toString('utf8')) as Packet
}
function exchange(peer: Invite, packet: Packet, signal: AbortSignal) {
  // Trust only the temporary host certificate contained in the invitation.
  const options: RequestOptions = {
    host: peer.host,
    port: peer.port,
    path: '/abf/memory/1',
    method: 'POST',
    ca: peer.cert,
    servername: 'abf.local',
    rejectUnauthorized: true,
    minVersion: 'TLSv1.3',
    agent: false,
    signal,
    headers: { authorization: 'Bearer ' + peer.token, 'content-type': 'application/json' },
  }
  return new Promise<Packet>((resolve, reject) => {
    const req = request(options, res => {
      if (res.statusCode !== 200) {
        res.resume()
        reject(Error('协作连接被拒绝。'))
        return
      }
      body(res).then(resolve, reject)
    })
    req.setTimeout(8000, () => req.destroy(Error('协作连接超时。')))
    req.once('error', reject)
    req.end(JSON.stringify(packet))
  })
}

export class MemoryTeam {
  private session?: Session
  private origin: string
  private indexing = false
  private closed = false
  constructor(
    private db: DatabaseSync,
    private vectors: MemoryVectors,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_device(id INTEGER PRIMARY KEY, origin TEXT);
      CREATE TABLE IF NOT EXISTS memory_teams(id TEXT PRIMARY KEY, wing TEXT, label TEXT, recall INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS memory_events(room TEXT, origin TEXT, seq INTEGER, time INTEGER, data TEXT,
        PRIMARY KEY(room,origin,seq));
      CREATE INDEX IF NOT EXISTS memory_events_time ON memory_events(room,time);
      CREATE TABLE IF NOT EXISTS memory_replicas(room TEXT, origin TEXT, id TEXT, seq INTEGER, content TEXT, vector BLOB,
        PRIMARY KEY(room,origin,id));`)
    db.prepare('INSERT OR IGNORE INTO memory_device VALUES(1,?)').run(randomUUID())
    this.origin = String(db.prepare('SELECT origin FROM memory_device WHERE id=1').get()!.origin)
  }

  private create(wing: string, id: string, label: string, mode: Session['mode']) {
    if (this.session?.mode === 'host' || this.session?.mode === 'guest') throw Error('请先断开当前协作。')
    if (!uuid.test(id) || this.closed) throw Error('协作空间无效。')
    this.db.prepare('INSERT OR IGNORE INTO memory_teams(id,wing,label) VALUES(?,?,?)').run(id, wing, clean(label, 80))
    if (!this.db.prepare('SELECT 1 FROM memory_teams WHERE id=? AND wing=?').get(id, wing))
      throw Error('此空间已绑定其他项目。')
    this.stop()
    return (this.session = {
      id,
      wing,
      mode,
      last: 0,
      error: '',
      invites: [],
      peers: new Map(),
      remote: {},
      abort: new AbortController(),
    } as Session)
  }

  select(wing: string, id: string, label: string) {
    this.create(wing, id || randomUUID(), label, 'offline')
    return true
  }

  private require(wing: string, id: string) {
    const s = this.session
    if (!s || s.id !== id || s.wing !== wing) throw Error('请先选择协作空间。')
    return s
  }
  private vector(room: string): Vector {
    const rows = this.db.prepare('SELECT origin,MAX(seq) seq FROM memory_events WHERE room=? GROUP BY origin').all(room)
    return Object.fromEntries(rows.map(r => [r.origin, Number(r.seq)]))
  }

  // Every author owns a contiguous per-room log. Exchange only missing
  // prefixes, including operations learned from peers that are now offline.
  private packet(room: string, remote: Vector): Packet {
    const events: TeamEvent[] = []
    const vector = this.vector(room)
    let bytes = 0
    for (const [origin, seq] of Object.entries(vector)) {
      const from = remote[origin] ?? 0
      if (from >= seq) continue
      for (const row of this.db
        .prepare('SELECT data FROM memory_events WHERE room=? AND origin=? AND seq>? ORDER BY seq LIMIT 100')
        .iterate(room, origin, from)) {
        const item = String(row.data)
        const size = Buffer.byteLength(item)
        if (events.length >= 100 || bytes + size > 2100000) return { room, origin: this.origin, events, vector }
        bytes += size
        events.push(JSON.parse(item))
      }
    }
    return { room, origin: this.origin, events, vector }
  }

  private insert(room: string, e: TeamEvent) {
    this.db.prepare('INSERT INTO memory_events VALUES(?,?,?,?,?)').run(room, e.origin, e.seq, e.time, JSON.stringify(e))
    if (e.kind === 'memory') {
      this.db
        .prepare(`INSERT OR REPLACE INTO memory_replicas(room,origin,id,seq,content) VALUES (?,?,?,?,?)`)
        .run(room, e.origin, e.memory, e.seq, e.body)
    }
  }

  private receive(s: Session, p: Packet) {
    if (
      this.session !== s ||
      p.room !== s.id ||
      !uuid.test(p.origin) ||
      p.origin === this.origin ||
      !Array.isArray(p.events) ||
      p.events.length > 100 ||
      !p.vector ||
      Object.keys(p.vector).length > 512 ||
      Object.entries(p.vector).some(([id, n]) => !uuid.test(id) || !Number.isSafeInteger(n) || n < 0)
    )
      throw Error('协作数据无效。')
    const vector = this.vector(s.id)
    atomic(this.db, () => {
      for (const e of p.events) {
        if (
          !uuid.test(e.origin) ||
          !Number.isSafeInteger(e.seq) ||
          e.seq < 1 ||
          !Number.isSafeInteger(e.time) ||
          e.time < 1 ||
          e.time > 8640000000000000 ||
          (p.vector[e.origin] ?? 0) < e.seq
        )
          throw Error('事件格式无效。')
        const seen = vector[e.origin] ?? 0
        if (e.seq <= seen) continue
        if (e.origin === this.origin || e.seq !== seen + 1) throw Error('协作日志不连续。')
        this.insert(s.id, { ...validate(e), origin: e.origin, seq: e.seq, time: e.time })
        vector[e.origin] = e.seq
      }
    })
    s.last = Date.now()
    s.error = ''
    s.peers.set(p.origin, s.last)
    if (p.events.some(e => e.kind === 'memory')) void this.index()
  }

  async host(wing: string, id: string, label: string, bind = '0.0.0.0') {
    const s = this.create(wing, id || randomUUID(), label, 'host')
    return this.listen(s, bind)
  }

  async relay(wing: string, id: string, bind = '0.0.0.0') {
    const s = this.require(wing, id)
    if (s.mode !== 'guest' || s.server) throw Error('请先加入协作空间。')
    return this.listen(s, bind)
  }

  private async listen(s: Session, bind: string) {
    try {
      const token = randomBytes(32).toString('base64url')
      const { generate } = await import('selfsigned')
      const pem = await generate([{ name: 'commonName', value: 'abf.local' }], {
        keyType: 'ec',
        algorithm: 'sha256',
        extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: 'abf.local' }] }],
      })
      if (this.session !== s || s.server) return false
      const server = (s.server = createServer(
        {
          key: pem.private,
          cert: pem.cert,
          minVersion: 'TLSv1.3',
          requestTimeout: 10000,
          headersTimeout: 8000,
          handshakeTimeout: 8000,
        },
        async (req, res) => {
          const actual = Buffer.from(req.headers.authorization || '')
          const expected = Buffer.from('Bearer ' + token)
          if (
            req.method !== 'POST' ||
            req.url !== '/abf/memory/1' ||
            actual.length !== expected.length ||
            !timingSafeEqual(actual, expected)
          ) {
            res.writeHead(403, { Connection: 'close' }).end()
            return
          }
          try {
            const packet = await body(req)
            this.receive(s, packet)
            res
              .writeHead(200, { 'content-type': 'application/json' })
              .end(JSON.stringify(this.packet(s.id, packet.vector)))
          } catch {
            res.writeHead(400).end()
          }
        },
      ))
      server.maxConnections = 32
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, bind, () => resolve())
      })
      if (this.session !== s) {
        server.close()
        return false
      }
      const address = server.address()
      if (!address || typeof address === 'string') throw Error('未能启动协作。')
      const hosts =
        bind === '0.0.0.0'
          ? Object.values(networkInterfaces())
              .flat()
              .filter(a => a && !a.internal && a.family === 'IPv4')
              .map(a => a!.address)
          : [bind]
      const cert = new X509Certificate(pem.cert).raw.toString('base64')
      s.invites = (hosts.length ? hosts : ['127.0.0.1']).map(
        host =>
          'abf1.' +
          host +
          '.' +
          Buffer.from(
            JSON.stringify({
              host,
              port: address.port,
              room: s.id,
              token,
              cert,
            }),
          ).toString('base64url'),
      )
      return true
    } catch (e) {
      if (this.session === s) this.stop()
      throw e
    }
  }

  async join(wing: string, invitation: string, label: string) {
    let peer: Invite
    try {
      const code = clean(invitation, 8000)
      peer = JSON.parse(Buffer.from(code.split('.').at(-1)!, 'base64url').toString())
      if (
        !isIPv4(peer.host) ||
        !code.startsWith('abf1.' + peer.host + '.') ||
        !uuid.test(peer.room) ||
        !Number.isInteger(peer.port) ||
        peer.port < 1 ||
        peer.port > 65535 ||
        !/^[\w-]{43}$/.test(peer.token)
      )
        throw Error()
      peer.cert = new X509Certificate(Buffer.from(peer.cert, 'base64')).toString()
    } catch {
      throw Error('协作邀请码无效。')
    }
    const known = this.db.prepare('SELECT 1 FROM memory_teams WHERE id=?').get(peer.room)
    const s = this.create(wing, peer.room, label, 'guest')
    s.peer = peer
    try {
      await this.sync(s, true)
      if (s === this.session) s.timer = setInterval(() => void this.sync(s), 3500).unref()
      return true
    } catch {
      if (s === this.session) this.stop()
      throw Error('连接失败，请检查网络与邀请码。')
    }
  }

  private async sync(s: Session, first = false) {
    if (s.busy || s !== this.session || !s.peer) return
    s.busy = true
    try {
      for (let i = 0; i < 10 && this.session === s; i++) {
        const p = this.packet(s.id, s.remote)
        // Authenticate and receive the remote vector before sending history.
        if (first && !i) p.events = []
        const reply = await exchange(s.peer, p, s.abort.signal)
        if (s !== this.session) return
        this.receive(s, reply)
        s.remote = reply.vector
        const local = this.vector(s.id)
        if (Object.keys({ ...local, ...s.remote }).every(k => local[k] === s.remote[k])) break
      }
    } catch (e) {
      s.error = '连接中断，正在重试。可继续离线记录。'
      if (first) throw e
    } finally {
      s.busy = false
    }
  }

  async refresh(wing: string, id: string) {
    await this.sync(this.require(wing, id))
    return true
  }

  append(wing: string, id: string, draft: EventDraft, snapshot?: MemoryEntry) {
    const s = this.require(wing, id)
    if (draft.kind === 'memory') {
      if (!snapshot || snapshot.wing !== wing || snapshot.ended) throw Error('只能分享本范围内的有效记忆。')
      draft = { kind: 'memory', author: draft.author, name: snapshot.room, body: snapshot.content, memory: snapshot.id }
    }
    const event = {
      ...validate(draft),
      origin: this.origin,
      seq: (this.vector(id)[this.origin] ?? 0) + 1,
      time: Date.now(),
    }
    this.insert(id, event)
    void this.sync(s)
    return true
  }

  status(wing: string, filter: { kind?: string; query?: string; offset?: number; thread?: string } = {}): TeamState {
    const s = this.session
    const rooms = this.db
      .prepare('SELECT id,wing,label,recall FROM memory_teams WHERE wing=? ORDER BY rowid DESC')
      .all(wing) as TeamState['rooms']
    const id = s?.wing === wing ? s.id : ''
    const { kind = '', query = '', offset = 0, thread = '' } = filter
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error('页码无效。')
    const where = ` FROM memory_events WHERE room=? AND (?='' OR json_extract(data,'$.kind')=?)
      AND (?='' OR instr(lower(data),lower(?))) AND (?='' OR json_extract(data,'$.thread')=? OR origin||':'||seq=?)`
    const params = [id, kind, kind, query, query, thread, thread, thread]
    const total = Number(this.db.prepare('SELECT COUNT(*) n' + where).get(...params)!.n)
    const events = this.db
      .prepare('SELECT data' + where + ' ORDER BY time DESC,origin,seq DESC LIMIT 20 OFFSET ?')
      .all(...params, offset)
      .map(row => JSON.parse(String(row.data)))
    return {
      rooms,
      id,
      wing: s?.wing ?? '',
      mode: s?.mode ?? 'offline',
      last: s?.last ?? 0,
      error: s?.error ?? '',
      invites: id && s ? s.invites : [],
      origin: this.origin,
      peers: s ? [...s.peers.values()].filter(n => Date.now() - n < 15000).length : 0,
      total,
      events,
    }
  }

  allow(wing: string, id: string, enable: boolean) {
    this.require(wing, id)
    this.db.prepare('UPDATE memory_teams SET recall=? WHERE id=?').run(enable === true ? 1 : 0, id)
    if (enable) void this.index()
    return true
  }

  private async index() {
    if (this.indexing || this.closed) return
    this.indexing = true
    try {
      while (!this.closed) {
        const row = this.db
          .prepare(
            `SELECT r.rowid,r.seq,r.content FROM memory_replicas r JOIN memory_teams t ON t.id=r.room
          WHERE t.recall=1 AND r.vector IS NULL AND r.origin<>? LIMIT 1`,
          )
          .get(this.origin)
        if (!row) break
        const vector = await this.vectors.encode(String(row.content))
        if (!vector || this.closed) break
        this.db.prepare('UPDATE memory_replicas SET vector=? WHERE rowid=? AND seq=?').run(vector, row.rowid, row.seq)
      }
    } finally {
      this.indexing = false
    }
  }

  replicas(wing: string) {
    return this.db
      .prepare(
        `SELECT r.content,r.vector,t.label FROM memory_replicas r JOIN memory_teams t ON t.id=r.room
      WHERE t.recall=1 AND t.wing=? AND r.origin<>?`,
      )
      .iterate(wing, this.origin)
  }

  stop() {
    const s = this.session
    this.session = undefined
    if (s) {
      clearInterval(s.timer)
      s.abort.abort()
      s.server?.close()
      s.server?.closeAllConnections()
    }
    return true
  }

  close() {
    this.closed = true
    this.stop()
  }
}
