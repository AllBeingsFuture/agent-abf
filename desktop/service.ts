import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { tickSchedules } from './schedules.js'
import { pollGitHub } from './githubObserver.js'
import { pollIntake } from './githubIntake.js'
import { Engine } from './engine.js'
import { PreviewAgent } from './previewAgent.js'
import { endpoint, hostProtocol } from './host.js'
import { frame, readFrames } from './transport.js'

// Single writer per data directory. Replacing the UI never reruns a prompt,
// drops an approval resolver or hands an adapter to a second controller.
const [, , dir, root, kind] = process.argv
if (!dir || !root || kind !== 'desktop') process.exit(2)
delete process.env.ELECTRON_RUN_AS_NODE
process.umask(0o077)
const lock = new DatabaseSync(join(dir, 'worker.lock.db'))
try { lock.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE') }
catch { process.exit(73) }
const path = endpoint(dir)
const secret = randomBytes(32).toString('hex')
if (process.platform !== 'win32') rmSync(path.socket, { force: true })
rmSync(path.key, { force: true })
writeFileSync(path.key, secret, { mode: 0o600, flag: 'wx' })
let owner: Socket | undefined
let detachedAt = Date.now(), keep = false
const preview = new PreviewAgent(previewRequest => { if (owner) frame(owner, { previewRequest }) })
const engine = new Engine(dir, root, process.execPath, state => {
  if (owner) frame(owner, { state })
}, preview)

function shutdown() {
  if (engine.quitting) return
  server.close()
  rmSync(path.key, { force: true })
  engine.shutdown()
  setTimeout(() => process.exit(0), 1000)
}
function detach(socket: Socket) {
  if (owner !== socket) return
  owner = undefined
  detachedAt = Date.now()
  if (!engine.quitting) engine.detachDesktop()
}
function hasWork() {
  return engine.jobs.size || engine.busy.size || engine.state.tasks.some(t =>
    ['queued', 'running', 'waiting'].includes(t.phase))
}
async function handle(socket: Socket, m: any) {
  if (owner !== socket || engine.quitting) return
  if (m.previewGrant) return preview.setGrant(m.previewGrant)
  if (m.previewReply) return preview.reply(m.previewReply)
  const { key, op, d } = m
  if (!Number.isSafeInteger(key) || key <= 0 || typeof op !== 'string') return socket.destroy()
  if (op === 'shutdown') {
    shutdown()
    return socket.end(JSON.stringify({ key, result: true }) + '\n')
  }
  if (op === 'detach') {
    keep = d?.keep === true
    if (d?.onlyIfActive && !hasWork()) shutdown()
    else detach(socket)
    return socket.end(JSON.stringify({ key, result: true }) + '\n')
  }
  try {
    const result = await engine.command(op, d, true)
    if (owner === socket) frame(socket, { key, result })
  } catch (e: any) {
    if (owner === socket) frame(socket, { key, error: e.message || String(e) })
  }
}
const server = createServer(socket => {
  socket.on('error', () => socket.destroy())
  socket.once('close', () => detach(socket))
  socket.setTimeout(3000, () => socket.destroy())
  let authenticated = false
  readFrames(socket, () => authenticated ? 64 * 1024 * 1024 : 512, m => {
    if (authenticated) { void handle(socket, m); return }
    if (typeof m.secret !== 'string' || !/^[0-9a-f]{64}$/.test(m.secret) ||
        !timingSafeEqual(Buffer.from(secret), Buffer.from(m.secret))) return socket.destroy()
    if (m.version !== hostProtocol || m.kind !== kind || owner || engine.quitting) {
      const error = owner ? '已有窗口连接本地后台，请先断开原连接。' : '本地后台正在退出或版本不兼容。'
      return socket.end(JSON.stringify({ key: 0, error }) + '\n')
    }
    authenticated = true
    socket.setTimeout(0)
    owner = socket
    engine.detached = false
    keep = false
    frame(socket, { key: 0, result: { pid: process.pid } })
    frame(socket, { state: engine.state })
    void engine.detectRepositories().catch(() => {})
    runSchedules()
    pollRepositories()
  }, () => socket.destroy())
})
server.listen(path.socket, () => {
  if (process.platform !== 'win32') chmodSync(path.socket, 0o600)
})
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, shutdown)

// An unplanned UI crash has a two-minute reconnect window. Explicit retention
// runs accepted work until idle or a bounded lease expires. No new schedules,
// issue intake or remote feedback are started while the UI is disconnected.
setInterval(() => {
  if (owner || engine.quitting) return
  const age = Date.now() - detachedAt
  if (age > 120000 && (!keep || !hasWork() || age >= 24 * 3600000)) shutdown()
}, 5000).unref()
function runSchedules() {
  if (owner && !engine.quitting) void tickSchedules(engine).catch(() => {})
}
function pollRepositories() {
  if (!owner || engine.quitting) return
  void pollGitHub(engine).catch(() => {})
  void pollIntake(engine).catch(() => {})
}
setInterval(runSchedules, 15000).unref()
setInterval(() => void engine.checkNotices().catch(() => {}), 30000).unref()
setInterval(pollRepositories, 60000).unref()
setInterval(() => {
  if (!owner || !engine.state.gh || engine.quitting) return
  for (const t of engine.state.tasks)
    if (!t.archived && t.cwd && t.pr?.state === 'OPEN' && ['review', 'done'].includes(t.phase) &&
        engine.state.projects.some(p => p.id === t.project && !p.removed))
      void engine.command('refresh', { id: t.id }).catch(() => {})
}, 120000).unref()
