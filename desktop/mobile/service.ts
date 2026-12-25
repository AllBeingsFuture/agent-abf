import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import QRCode from 'qrcode'
import type { Engine } from '../engine.js'
import { MobileAPI, type Policy } from './api.js'
import { credential, decode, exact, maxPlain, relayURL, type Credential } from './protocol.js'
import type { MobileStatus } from './status.js'
import { Host } from './host.js'

type Device = Credential & { name: string; lastSeen?: number }
type Config = Policy & {
  enabled: boolean; background: boolean; awake: boolean; url: string; token: string; device?: Device
}
type Vault = { read(): Config | undefined; save(data: Config): void }
type Storage = { isEncryptionAvailable(): boolean; encryptString(s: string): Buffer; decryptString(b: Buffer): string }
export function vault(dir: string, storage: Storage): Vault {
  const path = join(dir, 'mobile.secure')
  return {
    read() {
      if (!existsSync(path)) return
      if (!storage.isEncryptionAvailable()) throw Error()
      return JSON.parse(storage.decryptString(readFileSync(path)))
    },
    save(data) {
      if (!storage.isEncryptionAvailable()) throw Error('系统安全存储不可用。')
      writeFileSync(path + '.tmp', storage.encryptString(JSON.stringify(data)), { mode: 0o600 })
      renameSync(path + '.tmp', path)
    }
  }
}
type Pairing = { expiresAt: number; qr?: string; name?: string; code?: string; grant?: Device; saved?: boolean }
const defaultConfig = (): Config => ({
  enabled: false, background: false, awake: false, url: '', token: '', grants: {}, limit: 'agent-full-access'
})

export class MobileService {
  private cfg = defaultConfig()
  private host?: Host
  private probe?: Host
  private cancelTest?: () => void
  private pairing?: Pairing
  private expiry?: NodeJS.Timeout
  private retry?: NodeJS.Timeout
  private batch?: NodeJS.Timeout
  private attempts = 0
  private revision = 0
  private epoch = 0
  private projectSnapshot = ''
  private taskSnapshots = new Map<string, string>()
  private watchedTask?: string
  private api: MobileAPI
  private error = ''
  private locked = false
  constructor(private engine: Engine, private store: Vault, private dev: boolean, private power: (on: boolean) => void) {
    try {
      const saved = store.read()
      if (saved) {
        if (saved.url) relayURL(saved.url, dev)
        if (saved.device) { decode(saved.device.room, 16); decode(saved.device.secret, 32) }
        this.cfg = saved
      }
    } catch {
      this.error = '无法读取安全存储，请解锁系统钥匙串并重启。'
      this.locked = true
    }
    this.api = new MobileAPI(engine, this.cfg)
    this.resume()
  }
  get resident() { return this.cfg.enabled && this.cfg.background }
  private resume() {
    this.power(this.cfg.enabled && this.cfg.awake)
    if (this.cfg.enabled && this.cfg.device) this.connect(this.cfg.device)
  }
  private save(cfg: Config) {
    if (this.locked) throw Error(this.error)
    try { this.store.save(cfg) } catch { throw Error('无法写入系统安全存储。') }
    this.cfg = this.api.policy = cfg
    this.error = ''
  }
  private status(): MobileStatus {
    const { enabled, url, token, awake, background, grants, limit, device } = this.cfg
    const p = this.pairing
    return { enabled, url, hasToken: !!token, awake, background, grants, limit, error: this.error,
      connected: !!this.host?.connected, authenticated: !!device && !!this.host?.authenticated,
      device: device && { name: device.name, lastSeen: device.lastSeen },
      pairing: p && { qr: this.host?.connected ? p.qr : undefined, expiresAt: p.expiresAt, name: p.name, code: p.code, approving: !!p.grant } }
  }
  private disconnect() {
    clearTimeout(this.batch)
    clearTimeout(this.retry)
    clearTimeout(this.expiry)
    this.batch = undefined
    this.host?.close()
    this.taskSnapshots.clear()
    this.api.clearTransfers()
    this.host = undefined
    this.pairing = undefined
    this.epoch++
  }
  cancelPairing() {
    if (this.pairing) this.disconnect()
  }
  close() {
    this.disconnect()
    this.cancelTest?.()
    this.power(false)
  }
  private options(data: any) {
    let url: string
    try { url = relayURL(data.url, this.dev) } catch { throw Error('请填写有效的 wss:// 中转地址，以 /v1/relay 结尾。') }
    const token = data.token || (url === this.cfg.url ? this.cfg.token : '')
    if (typeof token !== 'string' || !/^[\w-]{43,256}$/.test(token)) throw Error('请填写有效的注册令牌。')
    return { url, token }
  }
  private test(data: any) {
    const { url, token } = this.options(data)
    if (this.probe) throw Error('正在测试连接。')
    return new Promise<void>((resolve, reject) => {
      const finish = (failure?: string) => {
        this.probe?.close()
        this.probe = this.cancelTest = undefined
        if (failure) reject(Error(failure))
        else resolve()
      }
      this.cancelTest = () => finish('测试已取消。')
      this.probe = new Host(url, token, credential(), {
        ready: () => finish(),
        closed: code => finish(code === 'unauthorized' ? '注册令牌无效。' : '中转连接失败。'),
        peer: () => {}, message: () => {}
      })
    })
  }
  async local(data: any) {
    switch (data.action) {
      case 'status': break
      case 'test': await this.test(data); break
      case 'configure': {
        const options = this.options(data)
        if (this.cfg.device && options.url !== this.cfg.url) throw Error('更换中转地址前请先撤销配对。')
        this.save({ ...this.cfg, ...options })
        this.disconnect()
        this.resume()
        break
      }
      case 'enabled': case 'awake': case 'background': {
        if (typeof data.value !== 'boolean') throw Error('设置无效。')
        this.save({ ...this.cfg, [data.action]: data.value })
        if (data.action === 'enabled') {
          this.disconnect()
          if (data.value) this.resume()
          else { this.cancelTest?.(); this.power(false) }
        } else this.power(this.cfg.enabled && this.cfg.awake)
        break
      }
      case 'limit': case 'grant': {
        const grants = { ...this.cfg.grants }
        let limit = this.cfg.limit
        if (data.action === 'limit') {
          if (!['read-only','workspace-write','agent-full-access'].includes(data.value)) throw Error('权限无效。')
          limit = data.value
        } else {
          if (!this.engine.state.projects.some(p => p.id === data.id && !p.removed && p.id !== 'chat') ||
              !['view','control','none'].includes(data.value)) throw Error('项目或权限无效。')
          if (data.value === 'none') delete grants[data.id]
          else grants[data.id] = data.value
        }
        this.save({ ...this.cfg, grants, limit })
        this.api.clearTransfers()
        this.cancelPairing()
        this.epoch++
        this.event('projects.changed')
        break
      }
      case 'pair': {
        if (!this.cfg.enabled || !this.cfg.token || this.cfg.device || !this.api.projects().length)
          throw Error('请先启用移动端控制、保存中转配置并选择项目。')
        this.disconnect()
        this.error = ''
        const auth = credential()
        const pairing: Pairing = this.pairing = { expiresAt: Date.now() + 120000 }
        this.expiry = setTimeout(() => {
          this.error = '配对已超时，请重新添加设备。'
          this.cancelPairing()
        }, 120000)
        this.connect(auth, true)
        const qr = await QRCode.toDataURL(JSON.stringify({ v: 1, url: this.cfg.url, ...auth, expiresAt: pairing.expiresAt }),
          { width: 300, margin: 4 })
        if (this.pairing === pairing) pairing.qr = qr
        break
      }
      case 'cancel': this.cancelPairing(); break
      case 'approve': {
        const p = this.pairing
        if (!p?.code || !p.name || p.grant || p.code !== data.code || Date.now() >= p.expiresAt || !this.host?.authenticated)
          throw Error('配对已失效。')
        const auth = credential()
        p.grant = { ...auth, name: p.name }
        this.host.send({ type: 'pair.grant', ...auth })
        break
      }
      case 'revoke':
        this.save({ ...this.cfg, device: undefined })
        this.disconnect()
        this.api = new MobileAPI(this.engine, this.cfg)
        break
      default: throw Error('未知操作。')
    }
    return this.status()
  }
  private connect(auth: Credential, temporary = false) {
    const cfg = this.cfg
    const host = this.host = new Host(cfg.url, cfg.token, auth, {
      ready: () => { this.attempts = 0; this.error = '' },
      peer: online => {
        this.api.clearTransfers()
        if (!online) {
          if (temporary) this.cancelPairing()
          else this.seen()
          return
        }
        if (temporary) return
        if (this.pairing) {
          const p = this.pairing
          if (!p.saved || !p.grant || Date.now() >= p.expiresAt) return this.cancelPairing()
          try { this.save({ ...this.cfg, device: p.grant }) }
          catch { this.error = '配对保存失败。'; return this.cancelPairing() }
          clearTimeout(this.expiry)
          this.pairing = undefined
        }
        this.seen()
        this.revision = 0
        this.watchedTask = undefined
        this.projectSnapshot = this.snapshot()
        this.changedTasks()
      },
      message: m => {
        if (temporary) return this.pairMessage(m)
        if (!this.cfg.device || m?.type !== 'request') throw Error()
        const generation = host.generation, epoch = this.epoch
        if (m.op === 'tasks.list' || m.op === 'projects.list') this.watchedTask = undefined
        void this.api.handle(m).then(result => {
          if (host === this.host && generation === host.generation && epoch === this.epoch) {
            if (result.ok && m.op === 'task.get' && m.args.before === undefined) this.watchedTask = m.args.taskId
            host.send(result)
          }
        })
      },
      closed: code => {
        this.api.clearTransfers()
        this.host = undefined
        this.error = code === 'unauthorized' ? '注册令牌无效，请更新配置。' : '中转连接已断开。'
        // A phone that saved the grant will retry in the permanent room until expiry.
        const pending = this.pairing
        const device = this.cfg.device ?? (pending?.saved ? pending.grant : undefined)
        if (!device || !this.cfg.enabled || code === 'unauthorized') return this.cancelPairing()
        if (pending) this.error = ''
        const delay = Math.min(pending ? 5000 : 30000, (750 + Math.random() * 500) * 2 ** Math.min(this.attempts++, 6))
        this.retry = setTimeout(() => {
          if (pending && Date.now() >= pending.expiresAt) return
          this.connect(device)
        }, delay)
      },
    })
  }
  private seen() {
    if (!this.cfg.device) return
    try { this.save({ ...this.cfg, device: { ...this.cfg.device, lastSeen: Date.now() } }) }
    catch { this.error = '最近在线时间保存失败。' }
  }
  private pairMessage(m: any) {
    const p = this.pairing
    if (!p || Date.now() >= p.expiresAt) return this.cancelPairing()
    if (!p.code && exact(m, ['type','deviceName','code']) && m.type === 'pair.request' &&
        typeof m.deviceName === 'string' && m.deviceName.trim() && m.deviceName.length <= 64 &&
        !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(m.deviceName) &&
        typeof m.code === 'string' && /^\d{6}$/.test(m.code)) {
      p.code = m.code
      p.name = m.deviceName.trim()
      p.qr = undefined
    } else if (p.grant && exact(m, ['type']) && m.type === 'pair.saved') {
      p.saved = true
      this.host?.close()
      this.connect(p.grant)
    } else this.cancelPairing()
  }
  private snapshot() { return JSON.stringify(this.api.projects().map(p => [p.id, p.name])) }
  private changedTasks() {
    const next = new Map<string, string>()
    const ids: string[] = []
    for (const t of this.api.tasks()) {
      // Only the open conversation streams body changes. List rows use metadata.
      // Include earlier tools here because output can arrive after a reply starts.
      const recent = []
      for (let i = t.id === this.watchedTask ? t.messages.length - 1 : -1; i >= 0 && recent.length < 30; i--) {
        const m = t.messages[i]
        if (m.role === 'user' || m.role === 'agent' || m.role === 'tool')
          recent.push([i, m.text, m.toolKind, m.output, m.toolEdits])
      }
      const summary = JSON.stringify([t.updated, t.phase, t.title, t.branch, t.messages.length, recent,
        t.questions.map(q => q.id), t.outbox?.length, t.controls?.find(c => c.kind === 'mode')?.value,
        this.engine.mobileBusy(t)])
      if (this.taskSnapshots.get(t.id) !== summary) ids.push(t.id)
      next.set(t.id, summary)
    }
    for (const id of this.taskSnapshots.keys()) if (!next.has(id)) ids.push(id)
    this.taskSnapshots = next
    // An empty list tells the phone to refresh unconditionally.
    return ids.length > 1000 ? [] : ids.length ? ids : undefined
  }
  private event(name: 'tasks.changed' | 'projects.changed') {
    if (!this.cfg.device || !this.host?.authenticated) return
    const changed = this.changedTasks()
    if (name === 'tasks.changed' && !changed) return
    const taskIds = name === 'tasks.changed' ? changed : []
    // Push the selected conversation while it is being generated. Git status is
    // only queried by task.get, never on the streaming path.
    let detail = name === 'tasks.changed' && this.watchedTask && taskIds?.includes(this.watchedTask)
      ? this.api.liveDetail(this.watchedTask) : undefined
    if (detail && Buffer.byteLength(JSON.stringify({ detail, taskIds })) > maxPlain - 256) detail = undefined
    this.host.send({ type: 'event', name, revision: ++this.revision, taskIds, detail })
  }
  changed() {
    if (!this.cfg.device || !this.host?.authenticated || this.batch) return
    this.batch = setTimeout(() => {
      this.batch = undefined
      const snapshot = this.snapshot()
      this.event(snapshot === this.projectSnapshot ? 'tasks.changed' : 'projects.changed')
      this.projectSnapshot = snapshot
    }, 100)
  }
}
