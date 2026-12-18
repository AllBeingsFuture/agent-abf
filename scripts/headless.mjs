import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { Engine } from '../build/engine.js'
import { tickSchedules } from '../build/schedules.js'

const { values } = parseArgs({
  options: {
    home: { type: 'string', default: resolve(homedir(), '.local', 'share') },
    stay: { type: 'boolean' },
    help: { type: 'boolean' },
  },
})
if (values.help) {
  console.log('node scripts/headless.mjs [--home DIR] [--stay]\nJSON lines over stdin. See docs/headless.md.')
  process.exit(0)
}

process.umask(0o077)
const dir = resolve(values.home, 'abf-headless')
mkdirSync(dir, { recursive: true, mode: 0o700 })
// A separate SQLite connection owns the lock until exit, including abnormal termination.
const lock = new DatabaseSync(resolve(dir, 'worker.lock.db'))
try {
  lock.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE')
} catch {
  console.error('无法锁定工作目录，请检查是否已有 abf 后台进程在运行。')
  process.exit(1)
}
const output = data => console.log(JSON.stringify(data))
const engine = new Engine(dir, resolve(import.meta.dirname, '..'), process.execPath, () => {})
const actions = new Set([
  'add', 'workflow', 'create', 'schedule', 'resume', 'send', 'launch', 'permission', 'answer', 'stop', 'done',
])
async function command({ op, ...data }) {
  if (op === 'list') {
    const { projects, tasks, agents, schedules } = engine.state
    return {
      projects, agents: agents.map(({ id, name }) => ({ id, name })), schedules: schedules || [],
      tasks: tasks.map(({ id, title, project, agent, phase }) => ({ id, title, project, agent, phase })),
    }
  }
  if (op === 'task') return engine.task(data.id)
  if (op === 'mobile') {
    if (data.action !== 'stop' && !(process.stdin.isTTY && process.stdout.isTTY))
      throw Error('请在交互式终端中开启手机连接，以免连接码被写入日志。')
    return engine.command(op, data)
  }
  if (!actions.has(op)) throw Error('未知操作。')
  return engine.command(op, data)
}

await tickSchedules(engine)
const input = createInterface({ input: process.stdin, terminal: false })
const timer = setInterval(() => void tickSchedules(engine), 15000)
function shutdown() {
  if (engine.quitting) return
  clearInterval(timer)
  input.close()
  engine.shutdown()
  // Leave a short grace period for ACP subprocesses to terminate.
  setTimeout(() => process.exit(0), 2000).unref()
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, shutdown)
output({ ready: true, dir })
for await (const line of input) {
  if (engine.quitting || !line.trim()) continue
  try {
    const data = JSON.parse(line)
    if (data.op === 'quit') {
      shutdown()
      break
    }
    output({ result: (await command(data)) ?? true })
  } catch (error) {
    output({ error: error.message })
  }
}
if (!values.stay) shutdown()
