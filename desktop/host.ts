import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { frame, readFrames } from './transport.js'

export const hostProtocol = 1
type HostKind = 'desktop'
export type HostSettings = { dir: string; root: string; kind: HostKind }
export type HostEvents = { onEvent?: (event: any) => void; onClose?: () => void }

// sun_path is only 104 bytes on macOS. Use a short, user-private socket
// directory even for installations with very long Application Support paths.
export function endpoint(dir: string) {
  if (process.platform === 'win32') {
    // Each backend gets a private pipe address derived from its per-launch secret.
    const key = join(dir, 'host.key')
    return { folder: dir, key, get socket() {
      const id = createHash('sha256').update(readFileSync(key)).digest('hex')
      return '\\\\.\\pipe\\abf-' + id
    } }
  }
  const uid = process.getuid!()
  const name = createHash('sha256').update(realpathSync(dir)).digest('hex').slice(0, 24)
  const folder = '/tmp/abf-' + uid + '-' + name
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const info = lstatSync(folder)
  if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o077))
    throw Error('本地后台通信目录权限无效。')
  return { socket: join(folder, 'host.sock'), key: join(folder, 'host.key'), folder }
}

export class HostClient {
  private serial = 0
  private callbacks = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  pid = 0
  constructor(private socket: Socket, events: HostEvents, kind: HostKind, secret: string) {
    socket.once('close', () => {
      for (const cb of this.callbacks.values()) cb.reject(Error('后台连接中断，操作结果未确认。请重连查看，勿重复提交。'))
      this.callbacks.clear()
      if (this.pid) events.onClose?.()
      this.pid = 0
    })
    socket.on('error', () => socket.destroy())
    readFrames(socket, () => 256 * 1024 * 1024, m => {
      if (m.key === 0 && m.result?.pid) this.pid = m.result.pid
      if (!this.pid && m.key !== 0) return socket.destroy()
      if (m.key == null) return events.onEvent?.(m)
      const cb = this.callbacks.get(m.key)
      this.callbacks.delete(m.key)
      if (m.error) cb?.reject(Error(m.error))
      else cb?.resolve(m.result)
    }, () => socket.destroy())
    frame(socket, { kind, version: hostProtocol, secret })
  }
  async ready() {
    const timeout = setTimeout(() => this.close(), 10000)
    try {
      await new Promise((resolve, reject) => this.callbacks.set(0, { resolve, reject }))
      if (!this.pid) throw Error('后台启动失败。')
      return this
    } catch (e) {
      this.close()
      throw e
    } finally { clearTimeout(timeout) }
  }
  postMessage(message: unknown) { frame(this.socket, message) }
  call<T = any>(op: string, d?: unknown): Promise<T> {
    if (!this.pid || !this.socket.writable) return Promise.reject(Error('本地后台暂不可用。'))
    return new Promise((resolve, reject) => {
      const key = ++this.serial
      this.callbacks.set(key, { resolve, reject })
      this.postMessage({ key, op, d })
    })
  }
  close() { this.socket.destroy() }
}

function dial(path: string): Promise<Socket | undefined> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path)
    const error = (e: NodeJS.ErrnoException) => {
      socket.destroy()
      if (e.code === 'ENOENT' || e.code === 'ECONNREFUSED') resolve(undefined)
      else reject(Error('无法连接到本机任务服务。'))
    }
    socket.once('error', error)
    socket.once('connect', () => {
      socket.off('error', error)
      resolve(socket)
    })
  })
}

// Only the daemon that obtains the database lock can replace a stale socket.
// Never repeat an application command after a lost acknowledgement.
export async function openHost({ dir, root, kind }: HostSettings, events: HostEvents = {}) {
  const path = endpoint(dir)
  let starting = false, failed = false, retryAfter = 0
  for (let attempt = 0; attempt < 160; attempt++) {
    let socket: Socket | undefined
    try { socket = await dial(path.socket) }
    catch (err) {
      if (process.platform !== 'win32' || (err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
    if (socket) {
      let secret: string
      try { secret = readFileSync(path.key, 'utf8') }
      catch (error) {
        socket.destroy()
        // A previous owner might have begun shutdown between dial and read.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') { await delay(50); continue }
        throw Error('无法校验本地后台身份。')
      }
      return new HostClient(socket, events, kind, secret).ready()
    }
    if (failed) break
    if (!starting && Date.now() >= retryAfter) {
      starting = true
      const child = spawn(process.execPath, [join(root, 'build', 'service.js'), dir, root, kind], {
        cwd: dir, detached: true, stdio: 'ignore',
        env: { ...process.env, NODE_OPTIONS: '', ELECTRON_RUN_AS_NODE: '1' },
      })
      child.once('error', () => { failed = true })
      child.once('exit', code => {
        if (code !== 73) { failed = true; return }
        // The lock may be held by a shutting-down host. Retry only after
        // a confirmed lock conflict. Never race a slow, live startup.
        starting = false
        retryAfter = Date.now() + 250
      })
      child.unref()
    }
    await delay(50)
  }
  throw Error('无法启动任务后台。请检查应用版本、数据目录权限和可用空间。')
}
