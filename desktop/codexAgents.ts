// The Rust controller owns paths, reservations, routing and V2 tool semantics.
// abf owns the durable task tree. Never expose a session id, channel or cwd as a tool argument.
import { readFileSync } from 'node:fs'
import { prompts } from './prompts.js'
import type { State, Task, TeamReport } from './shared.js'

type WaitOutcome = 'MailboxActivity' | 'Steered' | 'TimedOut'
type Output = {
  error?: string
  result: string | Record<string, unknown>
  path: string
  provider?: string
  worker_provider?: string
  model?: string
  reasoning_effort?: string
  message: string
  content: string
  full: boolean
  trigger: boolean
  timeout?: number
}

type Controller = {
  memory: WebAssembly.Memory
  prepare: (length: number) => number
  invoke: () => number
  size: () => number
}
let instance: Controller | undefined
function controller() {
  if (!instance) {
    const wasm = readFileSync(new URL('./codex_agents.wasm', import.meta.url))
    instance = new WebAssembly.Instance(new WebAssembly.Module(wasm)).exports as Controller
  }
  return instance
}

export function dispatchAgentTool(caller: Task, team: Task[], limit: number, name: string, args: unknown,
  outcome?: WaitOutcome, timeouts?: { min: number; max: number; default: number }) {
  const agents = team.map(t => {
    const busy = ['queued', 'waiting', 'running', 'team'].includes(t.phase) || !!t.teamInbox?.some(m => !m.passive)
    const includeResult = name === 'list_agents' || name === 'interrupt_agent'
    const status = t.phase === 'failed' ? { errored: t.error ?? prompts.noReport } : t.phase === 'paused' ? 'interrupted'
      : t.phase === 'queued' ? 'pending_init' : busy ? 'running'
      : { completed: includeResult ? t.messages?.findLast(m => m.role === 'agent')?.text ?? null : null }
    return { path: t.agentPath, busy, status }
  })
  return invoke({ event: 'tool', caller: caller.agentPath, agents, limit, name, args, outcome, timeouts })
}

export function roster(state: State, task: Task) {
  const root = task.teamRoot ?? task.parent ?? task.id
  return state.tasks.filter(t => !t.archived && (t.id === root || (t.teamRoot ?? t.parent) === root))
}

export function agentCompletion(report: TeamReport) {
  const status = report.failure ? { errored: report.text } : { completed: report.text }
  return invoke({ event: 'completion', caller: report.senderPath, status, next_action: prompts.agentError }).content
}

function invoke(input: object) {
  const bytes = Buffer.from(JSON.stringify(input))
  const wasm = controller()
  const dest = wasm.prepare(bytes.length)
  new Uint8Array(wasm.memory.buffer, dest, bytes.length).set(bytes)
  const ptr = wasm.invoke()
  const response: Output = JSON.parse(Buffer.from(wasm.memory.buffer, ptr, wasm.size()).toString())
  if (response.error) throw Error(response.error)
  return response
}

// V2 waits are interruptible and wake on the first piece of mail, even if other workers are active.
export class AgentWaits {
  private waits = new Map<string, (outcome: WaitOutcome) => void>()
  wake(id: string, outcome: WaitOutcome = 'MailboxActivity') {
    const finish = this.waits.get(id)
    finish?.(outcome)
    return !!finish
  }
  wait(id: string, ms: number, signal: AbortSignal) {
    if (this.waits.has(id)) throw Error('Another wait is already pending.')
    return new Promise<WaitOutcome>((resolve, reject) => {
      const finish = (outcome?: WaitOutcome) => {
        this.waits.delete(id)
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        if (outcome) resolve(outcome)
        else reject(Error('Wait cancelled.'))
      }
      const abort = () => finish()
      const timer = setTimeout(() => finish('TimedOut'), ms)
      this.waits.set(id, finish)
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    })
  }
}
