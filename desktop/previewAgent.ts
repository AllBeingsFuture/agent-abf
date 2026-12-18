import { browserInstructions, browserResult } from './prompts.js'
import { randomUUID } from 'node:crypto'
import type { Link } from './acp.js'
import type { BrowserAction, BrowserResult } from './previewTypes.js'
import type { Followup, Message, Task } from './shared.js'

type Request = { key: number; id: string; grant: string; action: BrowserAction }
type Reply = { key: number; result?: BrowserResult; error?: string }
const labels: Record<BrowserAction['action'], string> = {
  snapshot: '读取页面', screenshot: '截图', click: '点击', type: '输入', scroll: '滚动',
  console: '读取控制台', network: '读取网络记录', navigate: '打开页面',
  reload: '刷新', back: '后退', forward: '前进',
}
const maxSteps = 8
const prefix = 'ABF_BROWSER_'
const maxLine = 16384

// A command can span multiple ACP chunks. Keep potential commands out of the
// streaming transcript and SQLite, but let ordinary answers stream immediately.
class PreviewReply {
  private buffer = ''
  private ordinary = false

  chunk(text: string) {
    const joined = this.buffer + text
    let end = joined.indexOf(prefix)
    if (end === -1) {
      end = joined.length
      // The next chunk may complete a marker at the end of this one.
      for (let n = 1; n < prefix.length && n <= joined.length; n++)
        if (prefix.startsWith(joined.slice(-n))) end = joined.length - n
    }
    this.buffer = joined.slice(end, end + maxLine + 1)
    const visible = joined.slice(0, end)
    if (visible.trim()) this.ordinary = true
    return this.ordinary ? visible : ''
  }

  finish(t: Task, token: string): BrowserAction | undefined {
    const line = this.buffer.trim()
    if (!line.startsWith(prefix)) {
      if (line) {
        const last = t.messages.at(-1)
        if (last?.role === 'agent') last.text += this.buffer
        else t.messages.push({ role: 'agent', agent: t.agent, text: this.buffer })
      }
      return
    }
    if (!this.ordinary && token && line.startsWith(token + ' ') && this.buffer.length <= maxLine && !line.includes('\n')) {
      try {
        const value = JSON.parse(line.slice(token.length))
        if (typeof value?.action === 'string' && Object.hasOwn(labels, value.action)) return value
      } catch {}
    }
    t.messages.push({ role: 'system', text: token ? '浏览器指令无效，未执行。' : '已停止浏览器操作。' })
  }
}

export class PreviewAgent {
  private grants = new Map<string, string>()
  private authorized = new WeakMap<Task | Followup, string>()
  private replies = new Map<string, PreviewReply>()
  private pending = new Map<number, { id: string; finish: (reply: Reply) => void }>()
  private serial = 0

  constructor(private post: (request: Request) => void) {}

  detach() {
    for (const id of this.grants.keys()) this.setGrant({ id, grant: '' })
    this.authorized = new WeakMap()
  }

  setGrant({ id, grant }: { id: string; grant: string }) {
    if (grant === this.grants.get(id)) return
    if (grant) this.grants.set(id, grant)
    else this.grants.delete(id)
    this.cancelPending(id)
  }

  // Only desktop user messages received after opt-in qualify. Neither queued
  // messages nor persisted tasks can inherit a later grant or a different one.
  authorize(t: Task, item: Followup) {
    const grant = this.grants.get(t.id)
    if (grant && t.role === 'worker') this.authorized.set(item, grant)
  }

  prepare(t: Task, item: Followup) {
    this.authorized.delete(t)
    const grant = this.authorized.get(item)
    if (grant && !item.sender) this.authorized.set(t, grant)
  }

  controlling(t: Task) {
    return this.authorized.has(t) || this.replies.has(t.id) || this.grants.has(t.id)
  }

  chunk(id: string, text: string) {
    return this.replies.get(id)?.chunk(text) ?? text
  }

  stop(t: Task) {
    this.authorized.delete(t)
    this.cancelPending(t.id)
  }

  private cancelPending(id: string) {
    for (const [key, call] of this.pending)
      if (call.id === id) call.finish({ key, error: 'Action canceled.' })
  }

  reply(reply: Reply) {
    this.pending.get(reply.key)?.finish(reply)
  }

  private async request(id: string, grant: string, action: BrowserAction) {
    const key = ++this.serial
    let timer: NodeJS.Timeout | undefined
    try {
      return await new Promise<BrowserResult>((resolve, reject) => {
        this.pending.set(key, { id, finish: ({ error, result }) => {
          if (error || !result) reject(Error(error || 'No browser result received.'))
          else resolve(result)
        } })
        timer = setTimeout(() => reject(Error('Browser action timed out. Check the page.')), 15000)
        this.post({ key, id, grant, action })
      })
    } finally {
      clearTimeout(timer)
      this.pending.delete(key)
    }
  }

  async send(t: Task, link: Link, text: string, images: string[], notify: () => void) {
    const grant = this.authorized.get(t)
    this.authorized.delete(t)
    if (!grant || grant !== this.grants.get(t.id) || t.role !== 'worker')
      return link.send(text, images)

    let token = prefix + randomUUID()
    text = browserInstructions(token, link.supportsImages, maxSteps) + '\n\n' + text
    for (let step = 1; ; step++) {
      const reply = new PreviewReply()
      this.replies.set(t.id, reply)
      let usage
      try {
        usage = await link.send(text, images)
      } finally {
        this.replies.delete(t.id)
      }
      if (t.phase !== 'running') return usage
      const action = reply.finish(t, token)
      if (!action || !token || step > maxSteps) return usage
      const title = '浏览器 · ' + labels[action.action] + ' · '
      const tool: Message = { role: 'tool', toolKind: 'browser', text: title + '执行中' }
      t.messages.push(tool)
      notify()
      images = []
      try {
        if (grant !== this.grants.get(t.id)) throw Error('Browser authorization expired.')
        if (action.action === 'screenshot' && !link.supportsImages) throw Error('This agent does not support images.')
        const result = await this.request(t.id, grant, action)
        if (grant !== this.grants.get(t.id) || t.phase !== 'running') throw Error('Browser action canceled.')
        if (result.image && link.supportsImages) images = [result.image]
        text = result.text.slice(0, 20000)
        tool.text = title + '完成'
      } catch (e) {
        tool.text = title + '失败'
        text = 'Action failed. ' + String(e instanceof Error ? e.message : e).slice(0, 500)
      }
      notify()
      if (t.phase !== 'running') return usage
      token = step < maxSteps && grant === this.grants.get(t.id) ? prefix + randomUUID() : ''
      text = browserResult(text, token, maxSteps - step)
    }
  }
}
