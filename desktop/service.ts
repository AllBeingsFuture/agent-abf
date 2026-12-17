import { tickSchedules } from './schedules.js'
import { Engine } from './engine.js'
const port = process.parentPort
const engine = new Engine(process.argv[2], process.argv[3], process.argv[4], (state) =>
  port.postMessage({ state }),
)
port.on('message', async ({ data }) => {
  const { key, op, d } = data
  if (op === 'shutdown') {
    engine.shutdown()
    port.postMessage({ key })
    setTimeout(() => process.exit(), 1000)
    return
  }
  try {
    port.postMessage({ key, result: await engine.command(op, d) })
  } catch (e: any) {
    port.postMessage({ key, error: e.message || String(e) })
  }
})
port.postMessage({ ready: true })
const runSchedules = () => void tickSchedules(engine).catch(console.error)
runSchedules()
setInterval(runSchedules, 15000).unref()
setInterval(() => {
  if (!engine.state.gh || engine.quitting) return
  for (const t of engine.state.tasks)
    if (t.pr?.state === 'OPEN' && ['review', 'done'].includes(t.phase))
      void engine.command('refresh', { id: t.id }).catch(() => {})
}, 120000).unref()
