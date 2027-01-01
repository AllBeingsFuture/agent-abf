import { spawn, type ChildProcess } from 'node:child_process'
import { dirname } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { groupFile, stopGroup } from '../children.js'
import { magpieEnv, type Installation } from './installation.js'
import { magpiePage } from './viewPolicy.js'

// stdout contains an administrator credential. Only accept the loopback link
// on the official announcement line. Never log stdout or include it in IPC.
export function webAnnouncement(line: string) {
  const match = /^(?:●\s*)?(magpie web on|the magpie (?:service|app) serves this page:)\s+(\S+)$/.exec(
    stripVTControlCharacters(line).trim())
  if (!match || !magpiePage(match[2])) return
  return { link: match[2], external: match[1] !== 'magpie web on' }
}

export class MagpieWeb {
  private child?: ChildProcess
  private link?: string
  get url() { return this.link }
  get pid() { return this.child?.pid }

  constructor(private changed: (error?: string) => void) {}

  async start(app: Installation, env = magpieEnv(), signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (this.link) return
    const child = this.child = spawn(groupFile(app.file, env), ['web', '--no-open', '--addr', '127.0.0.1:0'], {
      cwd: env.MAGPIE_TEST_SANDBOX || dirname(app.file), env, detached: process.platform !== 'win32', windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const failed = '无法启动 Magpie 管理页，请检查安装、端口和版本。'
    const abort = () => { if (this.child === child) void this.stop() }
    signal?.addEventListener('abort', abort, { once: true })
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('启动 Magpie 管理页超时。')), 30_000)
        let pending = ''
        child.once('error', () => {
          clearTimeout(timer)
          reject(Error(failed))
        })
        child.once('close', code => {
          clearTimeout(timer)
          reject(Error(failed))
          if (this.child !== child) return
          this.child = undefined
          this.link = undefined
          this.changed(code === 0 ? undefined : 'Magpie 已退出，请重新连接。')
        })
        child.stdout.setEncoding('utf8').on('data', data => {
          if (this.child !== child) return
          const lines = (pending + data).split('\n')
          pending = lines.pop()!.slice(-2048)
          for (const line of lines) {
            const page = webAnnouncement(line)
            if (!page) continue
            clearTimeout(timer)
            // A running daemon prints its own link and exits. Never take
            // ownership of that process. A web self-update can announce again.
            if (page.external) this.child = undefined
            this.link = page.link
            this.changed()
            resolve()
            if (page.external) break
          }
        })
      })
    } catch (err) {
      if (this.child === child) await this.stop()
      throw err
    } finally {
      signal?.removeEventListener('abort', abort)
    }
  }

  async stop() {
    const child = this.child
    this.child = undefined
    this.link = undefined
    this.changed()
    // Magpie uses up to seven seconds on SIGTERM for requests already in
    // flight. The normal idle shutdown still completes on the first poll.
    await stopGroup(child, 8000)
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); child.off('exit', done); resolve() }
        const timer = setTimeout(done, 1500)
        child.once('exit', done)
      })
    }
  }
}
