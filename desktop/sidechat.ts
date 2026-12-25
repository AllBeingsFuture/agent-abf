import { enhancementInstructions } from './modelEnhancement.js'
import { validateQuotes } from './shared.js'
import { prompts, withQuotes } from './prompts.js'
import { browserReply } from './browserCompletion.js'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Link, deadline } from './acp.js'
import { readMode } from './permissions.js'
import type { Engine } from './engine.js'
import type { Agent, Choice, Task } from './shared.js'

type Request = {
  id: string
  action: 'state' | 'models' | 'send' | 'stop' | 'clear'
  agent: string
  model?: string
  text?: string
  quotes?: string[]
  context?: boolean
}
type Turn = {
  agent: string
  name: string
  model: string
  quotes?: string[]
  question: string
  reply: string
  completions?: string[]
  error?: string
}
export type SideState = { turns: Turn[]; running: boolean; models?: Choice[] }
type Job = { link?: Link; turn: Turn; row?: number | bigint }
const active = new WeakMap<Engine, Map<string, Job>>()

export function activeSidechat(e: Engine, id: string) {
  return !!active.get(e)?.has(id)
}

function jobs(e: Engine) {
  if (!active.has(e)) {
    e.db.exec('CREATE TABLE IF NOT EXISTS sidechat (id INTEGER PRIMARY KEY, task TEXT, data TEXT);' +
      'CREATE INDEX IF NOT EXISTS sidechat_task ON sidechat(task)')
    active.set(e, new Map())
  }
  return active.get(e)!
}

function finish(e: Engine, id: string, job: Job, error?: string) {
  if (active.get(e)?.get(id) !== job) return
  active.get(e)!.delete(id)
  job.link?.close()
  if (job.row !== undefined) {
    job.turn.error = error
    e.db.prepare('UPDATE sidechat SET data=? WHERE id=?').run(JSON.stringify(job.turn), job.row)
  }
}

export function closeSidechat(e: Engine, id: string, remove = false) {
  const job = active.get(e)?.get(id)
  if (job) {
    job.link?.cancel()
    finish(e, id, job, '侧聊已停止。')
  }
  if (remove) {
    jobs(e)
    e.db.prepare('DELETE FROM sidechat WHERE task=?').run(id)
  }
}

export function closeSidechats(e: Engine) {
  for (const id of active.get(e)?.keys() ?? []) closeSidechat(e, id)
}

function read(e: Engine, id: string): SideState {
  const job = jobs(e).get(id)
  const turns: Turn[] = e.db.prepare('SELECT data FROM sidechat WHERE task=? ORDER BY id DESC LIMIT 50')
    .all(id).reverse().map(row => JSON.parse(String(row.data)))
  if (job?.row !== undefined) turns[turns.length - 1] = job.turn
  const replies = turns.map(turn => {
    const { text, titles } = browserReply({ role: 'agent', agent: turn.agent, text: turn.reply }, turn === job?.turn)
    return text === turn.reply ? turn : { ...turn, reply: text, completions: titles }
  })
  return { turns: replies, running: !!job }
}

// Create a fresh ACP session per question. Sharing only text keeps the task's
// working directory, permissions and active session independent.
async function respond(e: Engine, t: Task, agent: Agent, job: Job, context?: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'abf-sidechat-'))
  try {
    const link = job.link = new Link(agent, cwd, e.root, e.host, {
      turnInstructions: model => enhancementInstructions(e.state, agent.id, model),
      update: u => {
        if (u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text')
          job.turn.reply = (job.turn.reply + u.content.text).slice(0, 64000)
      },
    }, 'read-only')
    await link.init()
    const info = await link.start(cwd, undefined, context ? prompts.sidechat : undefined)
    if (!context) return info.models
    if (job.turn.model && job.turn.model !== info.model) {
      const result = await link.setModel(job.turn.model)
      if (result) Object.assign(info, result)
    }
    job.turn.model = info.model || job.turn.model
    const mode = info.controls.find(c => c.kind === 'mode')
    if (mode) {
      const safe = readMode(mode)
      if (!safe) throw Error('此适配器未提供只读或规划模式。')
      if (mode.value !== safe) await link.setControl(mode, safe)
    }
    if (active.get(e)?.get(t.id) !== job) return
    const request = await e.memPalace.recall(t, context, job.turn.question)
    if (active.get(e)?.get(t.id) !== job) return
    await deadline(link.send(request), 300000, '侧聊')
    if (!job.turn.reply.trim()) throw Error('未收到侧聊回复。')
  } finally {
    job.link?.close()
    // Windows can keep the session directory locked until the adapter exits.
    await rm(cwd, { recursive: true, force: true, maxRetries: 6 })
  }
}

async function ask(e: Engine, t: Task, agent: Agent, job: Job, d: Request, turns: Turn[]) {
  try {
    const recent = t.messages.filter(m => m.role === 'user' || m.role === 'agent')
    const history = turns.filter(x => !x.error).slice(-4)
      .map(x => [x.question.slice(0, 1000), x.reply.slice(0, 2000)])
    const references = {
      history,
      task: d.context === true ? {
        title: t.title, phase: t.phase, goal: recent[0]?.text.slice(0, 2000),
        recent: recent.slice(-6).map(x => [x.role, browserReply(x).text.slice(-1600)]),
      } : undefined,
    }
    if (active.get(e)?.get(t.id) !== job) return
    const question = withQuotes(job.turn.question, job.turn.quotes)
    const prompt = !history.length && !references.task ? question :
      JSON.stringify(references) + prompts.question + question
    await respond(e, t, agent, job, prompt)
    finish(e, t.id, job)
  } catch (error: any) {
    finish(e, t.id, job, String(error.message || error).slice(0, 500))
  }
}

export async function sidechat(e: Engine, d: Request): Promise<SideState> {
  const t = e.task(d.id)
  if (t.archived || e.quitting || e.cleaning.has(t.id)) throw Error('侧聊不可用。')
  if (d.action === 'stop') closeSidechat(e, t.id)
  if (d.action === 'state' || d.action === 'stop') return read(e, t.id)
  if (jobs(e).has(t.id)) throw Error('侧聊正在进行中。')
  if (d.action === 'clear') {
    closeSidechat(e, t.id, true)
    return read(e, t.id)
  }
  const agent = e.agent(d.agent)
  const job: Job = { turn: { agent: agent.id, name: agent.name, model: '', question: '', reply: '' } }
  if (d.action === 'models') {
    jobs(e).set(t.id, job)
    try {
      const models = await respond(e, t, agent, job)
      return { ...read(e, t.id), running: false, models }
    } finally {
      finish(e, t.id, job)
    }
  }
  if (d.action !== 'send' || typeof d.text !== 'string' || !d.text.trim() || d.text.length > 12000)
    throw Error('请输入 1 至 12000 个字符的侧聊问题。')
  if (d.model != null && (typeof d.model !== 'string' || d.model.length > 512)) throw Error('侧聊模型无效。')
  const { turns } = read(e, t.id)
  validateQuotes(d.quotes)
  if (d.quotes?.length) job.turn.quotes = d.quotes
  job.turn.question = d.text.trim()
  job.turn.model = d.model || ''
  const pending = { ...job.turn, error: '上次侧聊中断，请重新提问。' }
  job.row = e.db.prepare('INSERT INTO sidechat(task,data) VALUES (?,?)').run(t.id, JSON.stringify(pending)).lastInsertRowid
  jobs(e).set(t.id, job)
  void ask(e, t, agent, job, d, turns)
  return read(e, t.id)
}
