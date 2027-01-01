import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChannelConnection } from '../channels.js'
import { findMagpie, installedVersion, localToken, managedDesktop, openDesktop, preferences, type Installation } from './installation.js'
import { gatewayIdle, identify } from './gateway.js'
import { buildSource, upstreamHead, validRevision } from './source.js'
import type { MagpieStage, MagpieStatus } from './types.js'
import { MagpieWeb } from './web.js'
import { desktopLauncher, retireBuild } from './versions.js'

type Settings = Pick<MagpieStatus, 'autoStart' | 'automatic' | 'revision' | 'previous' | 'latest' | 'checkedAt'>
type Integration = {
  channel: (value?: ChannelConnection) => void
  inUse: () => boolean
  editing?: () => boolean
  closeView: () => void
}

function readSettings(file: string): Settings {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    const revision = validRevision(data.revision) ? data.revision : undefined
    return {
      revision, autoStart: data.autoStart === true, automatic: !!revision && data.automatic === true,
      previous: validRevision(data.previous) && data.previous !== revision ? data.previous : undefined,
      latest: validRevision(data.latest) ? data.latest : undefined,
      checkedAt: Number.isSafeInteger(data.checkedAt) ? data.checkedAt : undefined,
    }
  } catch { return { autoStart: false, automatic: false } }
}

function message(e: unknown) {
  return e instanceof Error && !('code' in e) ? e.message : '操作失败，请检查磁盘空间和目录权限。'
}
const short = (version?: string) => version?.replace(/^abf-([0-9a-f]{8})[0-9a-f]{32}$/, '$1')

export class MagpieRuntime {
  private readonly file: string
  private settings: Settings
  private app?: Installation
  private web = new MagpieWeb(error => {
    this.state.generation++
    this.state.error = error
    this.integration.closeView()
    this.disconnectGateway()
    if (this.link && !this.connecting) void this.refreshGateway()
  })
  private state: Omit<MagpieStatus, keyof Settings | 'connected'> = { generation: 0 }
  private connection?: ChannelConnection
  private pending?: AbortController
  private heartbeat?: NodeJS.Timeout
  private clock?: NodeJS.Timeout
  private closed = false
  private deferred?: string
  private connecting = false
  private desktop?: Installation

  constructor(readonly dir: string, private integration: Integration) {
    this.file = join(dir, 'integration.json')
    this.settings = readSettings(this.file)
    this.app = findMagpie(dir, this.settings.revision)
  }

  get link() { return this.web.url }
  get native() { return this.app?.native }
  get folder() { return this.app?.config }
  get channel() { return this.connection }
  get externalPage() { return !!this.link && !this.web.pid }

  async openNative(reopen: (path: string) => Promise<string>) {
    if (!this.app || !managedDesktop(this.app) || this.closed || this.pending)
      throw Error('暂时无法打开 Magpie 原生桌面。')
    // A second macOS CLI invocation delegates to the system app's bundle ID.
    // Reopen our actual running bundle so its current window comes forward.
    if (this.desktop?.native && process.platform === 'darwin') {
      if (await reopen(this.desktop.native)) throw Error('无法重新打开 Magpie 原生桌面。')
      return
    }
    const app = this.app
    const child = await openDesktop(app, desktopLauncher(this.dir, app))
    if (process.platform === 'darwin') {
      this.desktop = app
      child.once('exit', () => { if (this.desktop === app) this.desktop = undefined })
    }
  }

  status(): MagpieStatus {
    return { ...this.settings, ...this.state, connected: !!this.link, source: this.app?.source,
      executable: this.app?.file, native: !!this.native, nativeManaged: managedDesktop(this.app),
      deferred: !!this.deferred, version: short(this.state.version) }
  }

  private save(change: Partial<Settings>) {
    const settings = { ...this.settings, ...change }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    writeFileSync(this.file + '.tmp', JSON.stringify(settings), { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
    this.settings = settings
  }

  private disconnectGateway(error?: string) {
    clearTimeout(this.heartbeat)
    this.state.gateway = this.state.gatewayVersion = this.state.external = undefined
    this.state.gatewayError = error
    if (this.connection) {
      this.connection = undefined
      this.integration.channel()
    }
  }

  private async refreshGateway(starting?: AbortSignal) {
    if (!this.app || !this.link || this.closed) return
    const { generation } = this.state
    const app = this.app
    try {
      const { origin, localKey } = preferences(app)
      const info = await identify(app, origin, starting)
      if (this.closed || generation !== this.state.generation) return
      const apiKey = await localToken(app, localKey, starting)
      if (this.closed || generation !== this.state.generation) return
      const baseUrl = origin + '/v1'
      this.state.gateway = origin
      this.state.gatewayVersion = short(info.version)
      this.state.external = !this.web.pid || (process.platform === 'win32'
        ? info.serves !== 'web' : info.pid !== this.web.pid)
      this.state.gatewayError = undefined
      if (this.connection?.baseUrl !== baseUrl || this.connection.apiKey !== apiKey) {
        const validate = async () => {
          const current = () => !this.closed && this.connection?.validate === validate && generation === this.state.generation
          if (!current()) throw Error('Magpie 连接已失效，请重新连接。')
          await identify(app, origin)
          const prefs = preferences(app)
          if (prefs.origin !== origin || await localToken(app, prefs.localKey) !== apiKey || !current())
            throw Error('Magpie 网关已变更，请重新连接。')
        }
        this.connection = { id: 'magpie', name: 'Magpie', baseUrl, apiKey, validate }
        this.integration.channel(this.connection)
      }
    } catch (e) {
      if (this.closed || generation !== this.state.generation) return
      this.disconnectGateway(message(e))
    }
    this.heartbeat = setTimeout(() => void this.refreshGateway(), 8000)
    this.heartbeat.unref()
  }

  private async connect(signal: AbortSignal) {
    if (this.link) return
    if (!this.app) throw Error('未检测到 Magpie，请先拉取源码并启用。')
    this.state.version = await installedVersion(this.app, signal)
    this.connecting = true
    try {
      await this.web.start(this.app, undefined, signal)
      await this.refreshGateway(signal)
    } finally { this.connecting = false }
  }

  private report = (stage: MagpieStage, progress?: number) => {
    this.state.busy = stage
    this.state.progress = progress
  }

  private requireIdle() {
    if (this.integration.inUse()) throw Error('有任务正在使用 Magpie，请等任务结束后再操作。')
  }

  private async canSwitch(automatic: boolean) {
    const active = () => this.integration.inUse() || (automatic && this.integration.editing?.())
    const channel = this.connection
    if (active()) return false
    if (!this.web.pid || this.state.external) return true
    if (!channel) return !automatic // Manual recovery is still possible with a broken gateway.
    try {
      await channel.validate?.()
      return await gatewayIdle(channel.baseUrl, channel.apiKey) && channel === this.connection && !active()
    } catch { return false }
  }

  // Both versions remain intact until the new process is healthy and the
  // single active-revision pointer has been committed atomically.
  private async activate(revision: string, launch: boolean, rollback: boolean, signal: AbortSignal) {
    if (launch) this.requireIdle()
    this.report('activate')
    const next = findMagpie(this.dir, revision)
    if (!next || await installedVersion(next, signal) !== 'abf-' + revision)
      throw Error('指定的 Magpie 源码版本不可用，请重新同步。')
    if (this.app?.source === 'managed' && this.app.config !== next.config)
      throw Error('Magpie 使用了不同的便携数据目录。已保留原版本和数据，未自动切换。')
    if (!await this.canSwitch(!launch)) {
      if (launch) throw Error('有任务正在使用 Magpie 或网关状态未知，请稍后重试。')
      this.deferred = revision
      return
    }
    signal.throwIfAborted()
    this.requireIdle()
    const old = this.app, connected = !!this.link, working = !!this.connection
    const { revision: current, previous } = this.settings
    await this.web.stop()
    this.app = next
    try {
      this.state.version = 'abf-' + revision
      if (connected || launch) await this.connect(signal)
      signal.throwIfAborted()
      if (working && !this.connection) throw Error('新网关未就绪，已退回原版本。')
      this.save({ revision, previous: current === revision ? previous : current, automatic: !rollback && this.settings.automatic })
      this.deferred = undefined
    } catch (e) {
      await this.web.stop()
      this.app = old
      this.state.version = undefined
      if (connected && !this.closed) await this.connect(signal)
      throw e
    }
    desktopLauncher(this.dir, next)
    if (previous && current !== revision && previous !== revision && previous !== current &&
        this.desktop?.file !== findMagpie(this.dir, previous)?.file)
      await retireBuild(join(this.dir, 'versions', previous))
  }

  private async sync(signal: AbortSignal, checkOnly: boolean, automatic: boolean) {
    if (automatic && this.deferred && this.settings.latest === this.deferred) {
      const revision = this.deferred
      this.deferred = undefined
      await this.activate(revision, false, false, signal)
      return
    }
    this.report('check')
    const revision = await upstreamHead(this.dir, signal)
    signal.throwIfAborted()
    this.save({ latest: revision, checkedAt: Date.now() })
    if (checkOnly) return
    const cached = findMagpie(this.dir, revision)
    const current = revision === this.settings.revision
    const valid = cached && await installedVersion(cached, signal).catch(() => '') === 'abf-' + revision
    signal.throwIfAborted()
    const retryDesktop = current && !automatic && (process.platform === 'darwin' || process.platform === 'win32') && !managedDesktop(cached)
    if (current && valid && !retryDesktop) {
      this.app = cached
      if (!automatic && !this.link) await this.connect(signal)
      this.deferred = undefined
      return
    }
    if (!valid || retryDesktop) await buildSource(this.dir, revision, signal, this.report, managedDesktop(this.app))
    signal.throwIfAborted()
    await this.activate(revision, !automatic, false, signal)
  }

  async command(action: string, enabled?: boolean, automatic = false): Promise<MagpieStatus> {
    if (this.closed) throw Error('abf 正在退出。')
    if (action === 'status') return this.status()
    if (action === 'cancel') {
      if (['check', 'pull', 'toolchain', 'build', 'verify'].includes(this.state.busy ?? '')) this.pending?.abort()
      return this.status()
    }
    if (this.pending) throw Error('Magpie 正在处理其他操作。')
    const controller = this.pending = new AbortController()
    const { signal } = controller
    const updating = ['check', 'sync', 'rollback'].includes(action)
    if (updating) this.state.updateError = undefined
    else this.state.error = undefined
    try {
      if (action === 'start' || (action === 'reconnect' && this.externalPage)) {
        this.report('start')
        // External daemons may rotate the management key or listener. Ask
        // the CLI for a fresh link without stopping the user's daemon.
        if (action === 'reconnect') await this.web.stop()
        if (!this.link) this.app = findMagpie(this.dir, this.settings.revision)
        await this.connect(signal)
      } else if (action === 'stop') {
        this.requireIdle()
        this.report('stop')
        if (!await this.canSwitch(false)) throw Error('网关正在使用中，请等待请求结束后再断开。')
        this.requireIdle()
        await this.web.stop()
      } else if (action === 'sync' || action === 'check') {
        await this.sync(signal, action === 'check', automatic)
      } else if (action === 'rollback' && this.settings.previous) {
        await this.activate(this.settings.previous, true, true, signal)
      } else if ((action === 'autoStart' || action === 'automatic') && typeof enabled === 'boolean') {
        if (enabled && (action === 'automatic' ? !this.settings.revision : !this.app))
          throw Error('请先启用 Magpie。')
        this.save({ [action]: enabled })
        if (action === 'automatic' && !enabled) this.deferred = undefined
      } else throw Error('无效的 Magpie 操作。')
    } catch (e) {
      if (!signal.aborted) {
        if (updating) this.state.updateError = message(e)
        else this.state.error = message(e)
      }
    } finally {
      this.pending = undefined
      this.state.busy = this.state.progress = undefined
    }
    return this.status()
  }

  async startup() {
    if (this.settings.autoStart) await this.command('start')
    if (this.closed) return
    let next = 0
    const poll = () => {
      if (this.closed || this.pending || !this.settings.automatic) return
      if (this.deferred ? this.integration.inUse() || this.integration.editing?.() : Date.now() < next) return
      next = Date.now() + 6 * 3600_000
      void this.command('sync', undefined, true)
    }
    this.clock = setInterval(poll, 60_000)
    this.clock.unref()
    poll()
  }

  shutdown() {
    this.closed = true
    clearInterval(this.clock)
    this.pending?.abort()
    void this.web.stop()
  }
}
