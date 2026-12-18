import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import { macPath } from './discovery.js'
import { terminal } from './terminal.js'
import type { Task, DevServerState } from './shared.js'

const host = '127.0.0.1'
type Script = { script: string; command: string }
type Run = { key: string; child?: ChildProcess; port?: number; status: DevServerState }
const runs = new Map<string, Run>()

export function activeDevServer(id: string) {
  const run = runs.get(id)
  if (run && !run.status.error) return { key: run.key, url: run.status.url }
}

// Discover known CLI shapes only. Never pass arbitrary package text to a shell
// or run pre/post lifecycle scripts that were not shown in the confirmation.
function detect(cwd: string): Script | undefined {
  try {
    const file = join(cwd, 'package.json')
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > 512 * 1024) return
    const scripts = JSON.parse(readFileSync(file, 'utf8'))?.scripts
    for (const script of ['dev', 'start']) {
      const command = scripts?.[script]
      if (typeof command === 'string' &&
          /^(?:vite(?: (?:dev|serve))?|next dev(?: --(?:turbo|turbopack|webpack))?)$/.test(command))
        return { script, command }
    }
  } catch {}
}

// Offer only a loopback origin, never paths, query strings, or terminal output.
function suggestion(t: Task) {
  const history = terminal('terminal', t, { cmd: 'read' })
  if (history === true || !history.running) return
  const lines = stripVTControlCharacters(history.text.slice(-8192))
  const hits = lines.match(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}(?=[/?#\s]|$)/gi)
  const last = hits?.at(-1)
  if (last && URL.canParse(last)) return new URL(last).origin
}

function availablePort() {
  return new Promise<number>((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, host, () => {
      const address = probe.address()
      probe.close(() => {
        if (address && typeof address !== 'string') resolve(address.port)
        else reject(Error('无法分配本地端口。'))
      })
    })
  })
}

function accepting(port: number) {
  return new Promise<boolean>(resolve => {
    const socket = createConnection({ host, port, timeout: 500 })
    const finish = (ready: boolean) => { socket.destroy(); resolve(ready) }
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

function terminate(child?: ChildProcess) {
  const pid = child?.pid
  if (!pid) return
  const signal = (sig: NodeJS.Signals) => {
    try { process.platform === 'win32' ? child.kill(sig) : process.kill(-pid, sig) } catch {}
  }
  signal('SIGTERM')
  setTimeout(() => signal('SIGKILL'), 600).unref()
}

export function closeDevServer(id: string) {
  const run = runs.get(id)
  runs.delete(id)
  terminate(run?.child)
}

export function closeDevServers() {
  for (const id of runs.keys()) closeDevServer(id)
}

async function launch(t: Task, script: Script, run: Run) {
  const live = () => runs.get(t.id) === run && run.status.starting
  const fail = (error: string) => {
    if (runs.get(t.id) !== run || run.status.error) return
    run.status = { script, error }
    terminate(run.child)
    run.child = undefined
  }
  try {
    let port: number
    do {
      port = await availablePort()
      if (!live()) return
    } while ([...runs.values()].some(other => other.port === port))
    run.port = port
    const [cli, ...args] = script.command.split(' ')
    args.push(...(cli === 'vite' ? ['--strictPort', '--host'] : ['--hostname']), host, '--port', String(port))
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: macPath(), BROWSER: 'none' }
    for (const key of Object.keys(env))
      if (/^(RELAY_|ELECTRON_|NODE_OPTIONS$)/.test(key)) delete env[key]
    const child = run.child = spawn(join(t.cwd, 'node_modules', '.bin', cli), args, {
      cwd: t.cwd, env, detached: true, stdio: ['ignore', 'ignore', 'pipe'],
    })
    let detail = ''
    child.stderr.setEncoding('utf8').on('data', text => {
      detail = stripVTControlCharacters((detail + text).slice(-1000))
    })
    child.on('error', () => fail('启动失败，请检查 Node.js 和任务目录中的项目依赖。'))
    child.once('exit', () => fail('开发服务器已退出。' + detail.trim().slice(0, 300)))
    for (let i = 0; i < 200 && live(); i++) {
      await delay(150)
      if (!live()) return
      if (await accepting(port)) {
        if (live()) run.status = { script, url: 'http://' + host + ':' + port }
        return
      }
    }
    if (live()) fail('服务器启动超时，请在任务终端检查项目。')
  } catch {
    fail('无法启动开发服务器，请检查本地端口和项目依赖。')
  }
}

export function devserver(t: Task, d: { action: string; script?: string; command?: string; key?: string }): DevServerState {
  if (!isAbsolute(t.cwd) || t.archived) throw Error('任务工作目录不可用。')
  const run = runs.get(t.id)
  if (d.action === 'start') {
    if (run && !run.status.error) throw Error('任务已启动开发服务器。')
    const script = detect(t.cwd)
    if (!script || script.script !== d.script || script.command !== d.command)
      throw Error('开发命令已变化，请刷新后重试。')
    const next = { key: randomUUID(), status: { script, starting: true } }
    runs.set(t.id, next)
    void launch(t, script, next)
    return next.status
  }
  if (d.action === 'stop') {
    if (d.key !== undefined && run?.key !== d.key) throw Error('开发服务器已更换。')
    closeDevServer(t.id)
  }
  else if (d.action !== 'state') throw Error('不支持此服务器操作。')
  else if (run && !run.status.error) return run.status
  return { script: detect(t.cwd), suggestion: suggestion(t), error: runs.get(t.id)?.status.error }
}
