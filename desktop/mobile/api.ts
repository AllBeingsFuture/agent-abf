import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import type { Engine } from '../engine.js'
import type { DraftImage, Project, Task } from '../shared.js'
import { validateAnswer } from '../questions.js'
import { exact, maxPlain } from './protocol.js'
import { createMode, taskMode, type Grants, type Limit } from './access.js'
import { workspaceEnv } from '../workspaceEnv.js'

const errors = {
  invalid_request: '请检查请求格式和字段。', forbidden: '当前授权不允许此操作。', not_found: '找不到项目或任务。',
  busy: '任务状态已改变，请刷新后再试。', stale_question: '问题已失效，请刷新。',
  too_large: '内容过长，请在电脑上处理。', internal: '操作未完成，请在电脑上查看。'
}
type Code = keyof typeof errors
class MobileError extends Error { constructor(readonly code: Code) { super(errors[code]) } }
function fail(code: Code): never { throw new MobileError(code) }
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
function text(raw: unknown, hasImages = false) {
  if (typeof raw !== 'string' || (!raw.trim() && !hasImages)) fail('invalid_request')
  if ([...raw].length > 12000) fail('too_large')
  return raw.trim()
}
function clip(raw: string, max = 8192) {
  const buf = Buffer.from(raw)
  if (buf.length <= max) return { text: raw, truncated: false }
  let end = max
  while ((buf[end] & 192) === 128) end--
  return { text: buf.toString('utf8', 0, end), truncated: true }
}
function cursor(n: unknown, fallback: number, end: number) {
  if (n === undefined) return fallback
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || n > end) fail('invalid_request')
  return n
}
function questions(t: Task) {
  if (t.phase !== 'waiting') return []
  const forms = t.questions.map(({ id, title, detail, fields }) => ({ id, title, detail,
    fields: fields.map(({ key, title, hint, required, kind, min, max, choices, format }) => ({
      key, title, hint, required, kind, min, max, format,
      choices: choices?.map(({ value, title, hint }) => ({ value, title, hint }))
    }))
  }))
  if (bytes(forms) > 32768 || forms.some(q => q.fields.length > 32 ||
    q.fields.some(f => !['string','number','integer','boolean','array'].includes(f.kind) ||
      (f.kind === 'array' && !f.choices)))) return []
  return forms
}
async function changes(t: Task) {
  if (!t.cwd || !t.base) return null
  try {
    const { stdout } = await promisify(execFile)('git',
      ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status', '--porcelain=v1', '-z', '--no-renames'],
      { cwd: t.cwd, env: workspaceEnv(), timeout: 4000, maxBuffer: 1024 * 1024, encoding: 'utf8' })
    const files = []
    let truncated = false
    for (const line of stdout.split('\0')) {
      if (!line) continue
      const path = line.slice(3)
      if (!path || /^(?:[/\\]|[A-Za-z]:)|(?:^|[/\\])\.\.(?:[/\\]|$)/.test(path) ||
          Buffer.byteLength(path) > 512 || files.length === 50) { truncated = true; continue }
      files.push({ path, status: line.slice(0, 2).trim() })
    }
    return { branch: t.branch || undefined, files, truncated }
  } catch { return null }
}
const visible = (t: Task) => !t.archived && !t.folded && !t.parent && t.project !== 'chat'
type Reply = { type: 'result'; id: string; ok: boolean; data?: unknown; error?: { code: Code; message: string } }
type Receipt = { projectId: string; hash: string; expires: number; promise: Promise<Reply> }
type Upload = { scope: string; data: Buffer; received: number; preview: string; expires: number }
export type Policy = { grants: Grants; limit: Limit }
export class MobileAPI {
  private receipts = new Map<string, Receipt>()
  private reads = 0
  private uploads = new Map<string, Upload>()
  // One immutable image per paired client. Recheck task visibility and image
  // membership for every chunk, but only read and decode the blob once.
  private download?: { task: string; image: string; data: Buffer; expiry: NodeJS.Timeout }
  constructor(private engine: Pick<Engine, 'state' | 'command' | 'stopTask' | 'mobileBusy'>, public policy: Policy) {}

  private clearDownload() {
    clearTimeout(this.download?.expiry)
    this.download = undefined
  }
  clearTransfers() {
    this.uploads.clear()
    this.clearDownload()
  }
  private expireUploads() {
    for (const [id, upload] of this.uploads) if (upload.expires < Date.now()) this.uploads.delete(id)
  }
  private upload(a: any) {
    if (!exact(a, ['uploadId', 'total', 'offset', 'data', 'preview'], ['projectId', 'taskId']) ||
        (a.projectId !== undefined) === (a.taskId !== undefined) ||
        typeof a.uploadId !== 'string' || !uuid.test(a.uploadId) ||
        !Number.isSafeInteger(a.total) || a.total < 1 || a.total > 6 * 1024 * 1024 ||
        !Number.isSafeInteger(a.offset) || a.offset < 0 ||
        typeof a.data !== 'string' || a.data.length > 90000 ||
        typeof a.preview !== 'string' || a.preview.length > 16000 ||
        !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(a.preview)) fail('invalid_request')
    let scope: string
    if (a.taskId !== undefined) {
      const t = this.tasks().find(t => t.id === a.taskId) ?? fail('not_found')
      const p = this.project(t.project)
      if (!this.allowed(t, p).includes('task.send')) fail('forbidden')
      scope = 'task:' + t.id
    } else {
      const p = this.project(a.projectId)
      if (this.policy.grants[p.id] !== 'control' || !createMode(p, this.policy.limit)) fail('forbidden')
      scope = 'project:' + p.id
    }
    const chunk = Buffer.from(a.data, 'base64')
    if (!chunk.length || chunk.length > 64 * 1024 || chunk.toString('base64') !== a.data || a.offset + chunk.length > a.total) fail('invalid_request')
    this.expireUploads()
    let upload = this.uploads.get(a.uploadId)
    if (!upload) {
      if (a.offset !== 0) fail('invalid_request')
      const allocated = [...this.uploads.values()].reduce((sum, u) => sum + u.data.length, 0)
      if (this.uploads.size >= 16 || allocated + a.total > 24 * 1024 * 1024) fail('too_large')
      upload = { scope, data: Buffer.alloc(a.total), received: 0, preview: a.preview, expires: 0 }
      this.uploads.set(a.uploadId, upload)
    }
    if (upload.scope !== scope || upload.data.length !== a.total || upload.preview !== a.preview) fail('invalid_request')
    if (a.offset === upload.received) {
      chunk.copy(upload.data, a.offset)
      upload.received += chunk.length
    } else if (a.offset + chunk.length > upload.received || !upload.data.subarray(a.offset, a.offset + chunk.length).equals(chunk)) {
      fail('invalid_request')
    }
    upload.expires = Date.now() + 600000
    return { uploadId: a.uploadId, nextOffset: upload.received }
  }
  private images(ids: unknown, scope: string): DraftImage[] {
    if (ids === undefined) return []
    if (!Array.isArray(ids) || ids.length > 4 || new Set(ids).size !== ids.length) fail('invalid_request')
    this.expireUploads()
    return ids.map(id => {
      if (typeof id !== 'string') fail('invalid_request')
      const image = this.uploads.get(id)
      if (!image || image.scope !== scope || image.received !== image.data.length) fail('invalid_request')
      const data = image.data.toString('base64')
      if (!/^(?:\/9j\/|iVBORw0KGgo)/.test(data)) fail('invalid_request')
      return { data, preview: image.preview }
    })
  }
  private consumed(ids: unknown) {
    if (Array.isArray(ids)) for (const id of ids) this.uploads.delete(id)
  }

  projects() {
    return this.engine.state.projects.filter(p => !p.removed && p.id !== 'chat' && Object.hasOwn(this.policy.grants, p.id))
  }
  tasks() {
    const allowed = new Set(this.projects().map(p => p.id))
    return this.engine.state.tasks.filter(t => visible(t) && allowed.has(t.project))
  }
  private project(id: unknown) {
    if (typeof id !== 'string') fail('invalid_request')
    return this.projects().find(p => p.id === id) ?? fail('not_found')
  }
  private allowed(t: Task, p: Project) {
    if (this.policy.grants[p.id] !== 'control' || !taskMode(t, p, this.policy.limit) || this.engine.mobileBusy(t)) return []
    const ops: string[] = []
    if (['running', 'waiting', 'queued'].includes(t.phase)) ops.push('task.stop')
    if (['running', 'ready', 'review', 'done', 'paused', 'failed'].includes(t.phase)) ops.push('task.send')
    if (questions(t).length) ops.push('task.answer')
    return ops
  }
  private summary(t: Task, p: Project) {
    const { id, project: projectId, seq, title, phase, agent, updated, branch } = t
    const allowedOps = this.allowed(t, p)
    const readOnlyReason = this.policy.grants[p.id] !== 'control' ? '项目仅允许查看。'
      : this.engine.mobileBusy(t) ? '任务正忙或已授权浏览器预览，请在电脑上操作。'
      : !taskMode(t, p, this.policy.limit) ? '此任务的权限或工作流需要在电脑上操作。'
      : t.phase === 'waiting' && !allowedOps.includes('task.answer') ? '请在电脑上回答此问题。' : undefined
    return { id, projectId, seq, title: clip(title, 512).text, phase, agent, updated,
      branch: branch || undefined, allowedOps, readOnlyReason }
  }
  private async detail(t: Task, p: Project, before?: number) {
    const git = await changes(t)
    if (!this.tasks().includes(t)) fail('not_found')
    return this.conversation(t, p, before, git)
  }
  liveDetail(id: string) {
    const t = this.tasks().find(t => t.id === id)
    if (!t) return undefined
    return this.conversation(t, this.project(t.project))
  }
  private conversation(t: Task, p: Project, before?: number, git?: Awaited<ReturnType<typeof changes>>) {
    const data = { task: this.summary(t, p), questions: questions(t), changes: git, pendingCount: t.outbox?.length ?? 0 }
    let remaining = maxPlain - bytes(data) - 1024
    let i = cursor(before, t.messages.length, t.messages.length)
    const messages = []
    while (i > 0 && messages.length < 30) {
      const m = t.messages[i - 1]
      if (m.role !== 'user' && m.role !== 'agent' && m.role !== 'tool') { i--; continue }
      let limit = m.role === 'agent' ? 128 * 1024 : 8192
      const project = () => {
        const output = m.role === 'tool' && m.output !== undefined ? clip(m.output, Math.min(limit, 8192)) : undefined
        const edits = m.role === 'tool' && m.toolKind === 'edit' ? m.toolEdits : undefined
        return { index: i - 1, role: m.role, ...clip(m.text, limit),
          images: m.role === 'user' ? m.images?.slice(0, 4).map(image => ({ id: image.id,
            preview: image.preview.length <= 16000 ? image.preview : undefined })) : undefined,
          ...(m.role === 'tool' ? {
            toolKind: m.toolKind, output: output?.text, outputTruncated: output?.truncated,
            toolEdits: edits?.slice(0, 20).map(file => ({ path: clip(file.path, 512).text, stats: file.stats })),
            toolEditsTruncated: edits ? edits.length > 20 || edits.some(file => Buffer.byteLength(file.path) > 512) : undefined,
          } : {}) }
      }
      let entry = project()
      // Always include the newest message, even when JSON escaping expands it.
      while (!messages.length && bytes(entry) + 1 > remaining && limit > 256) {
        limit = Math.floor(limit / 2)
        entry = project()
      }
      if (bytes(entry) + 1 > remaining) break
      remaining -= bytes(entry) + 1
      messages.unshift(entry)
      i--
    }
    return { ...data, messages, messageStart: i, messageCount: t.messages.length, nextBefore: i || undefined }
  }
  private async dispatch(op: string, a: any) {
    const check = (keys: string[], optional: string[] = []) => {
      if (!exact(a, keys, optional)) fail('invalid_request')
    }
    if (op === 'image.upload') return this.upload(a)
    if (op === 'projects.list') {
      check([])
      return { projects: this.projects().map(p => {
        const access = this.policy.grants[p.id]
        return { id: p.id, name: p.name, access, canCreate: access === 'control' && !!createMode(p, this.policy.limit) }
      }) }
    }
    if (op === 'tasks.list') {
      check(['projectId'], ['cursor'])
      const p = this.project(a.projectId)
      const tasks = this.tasks().filter(t => t.project === p.id).sort((a, b) => b.updated - a.updated || b.seq - a.seq)
      const start = cursor(a.cursor, 0, tasks.length)
      return { tasks: tasks.slice(start, start + 30).map(t => this.summary(t, p)),
        nextCursor: start + 30 < tasks.length ? start + 30 : undefined }
    }
    if (op === 'task.create') {
      check(['projectId', 'text'], ['imageIds'])
      const p = this.project(a.projectId)
      const mode = createMode(p, this.policy.limit)
      if (this.policy.grants[p.id] !== 'control' || !mode) fail('forbidden')
      const images = this.images(a.imageIds, 'project:' + p.id)
      const taskId = await this.engine.command('create', { project: p.id, agent: 'codex', text: text(a.text, !!images.length), images,
        workflow: { executor: 'codex', codexMode: mode }, mobileLimit: mode })
      this.consumed(a.imageIds)
      return { taskId }
    }
    switch (op) {
      case 'task.get': check(['taskId'], ['before']); break
      case 'task.send': check(['taskId', 'text'], ['imageIds']); break
      case 'image.get': check(['taskId', 'imageId', 'offset']); break
      case 'task.stop': check(['taskId']); break
      case 'task.answer': check(['taskId', 'questionId', 'action'], ['content']); break
      default: fail('invalid_request')
    }
    const t = this.tasks().find(t => t.id === a.taskId) ?? fail('not_found')
    const p = this.project(t.project)
    if (op === 'task.get') return this.detail(t, p, a.before)
    if (op === 'image.get') {
      if (typeof a.imageId !== 'string' || !uuid.test(a.imageId) ||
          !Number.isSafeInteger(a.offset) || a.offset < 0 ||
          !t.messages.some(m => m.images?.some(image => image.id === a.imageId))) fail('not_found')
      if (a.offset >= 9_000_000) fail('invalid_request')
      if (this.download?.task !== t.id || this.download.image !== a.imageId) {
        const raw = await this.engine.command('messageImage', { id: t.id, imageId: a.imageId }, true)
        if (typeof raw !== 'string' || raw.length > 12000000 || !this.tasks().includes(t)) fail('not_found')
        this.clearDownload()
        this.download = { task: t.id, image: a.imageId, data: Buffer.from(raw, 'base64'),
          expiry: setTimeout(() => this.clearDownload(), 30000).unref() }
      }
      const { data, expiry } = this.download
      if (a.offset >= data.length) fail('invalid_request')
      const end = Math.min(data.length, a.offset + 64 * 1024)
      if (end === data.length) this.clearDownload()
      else expiry.refresh()
      return { data: data.subarray(a.offset, end).toString('base64'), offset: a.offset, total: data.length,
        nextOffset: end < data.length ? end : undefined }
    }
    const mobileLimit = taskMode(t, p, this.policy.limit)
    if (!mobileLimit || this.policy.grants[p.id] !== 'control') fail('forbidden')
    if (this.engine.mobileBusy(t)) fail('busy')
    const taskId = t.id
    if (op === 'task.answer') {
      const q = questions(t).find(q => q.id === a.questionId) ?? fail('stale_question')
      if (a.action !== 'accept' && a.content !== undefined) fail('invalid_request')
      try { validateAnswer(q.fields, a.action, a.content) } catch { fail('invalid_request') }
      await this.engine.command('answer', { id: taskId, key: q.id, action: a.action, content: a.content })
    } else {
      if (!this.allowed(t, p).includes(op)) fail('busy')
      if (op === 'task.stop') this.engine.stopTask(t)
      else {
        const images = this.images(a.imageIds, 'task:' + taskId)
        await this.engine.command('send', { id: taskId, text: text(a.text, !!images.length), images, mobileLimit })
        this.consumed(a.imageIds)
        return { taskId, status: 'accepted' }
      }
    }
    return { taskId }
  }
  async handle(req: any): Promise<Reply> {
    const id = typeof req?.id === 'string' && uuid.test(req.id) ? req.id : ''
    const error = (code: Code): Reply => ({ type: 'result', id, ok: false, error: { code, message: errors[code] } })
    if (!id || !exact(req, ['type','id','op','args']) || req.type !== 'request' || typeof req.op !== 'string')
      return error('invalid_request')
    const run = async (): Promise<Reply> => {
      try {
        const data = await this.dispatch(req.op, req.args)
        return bytes(data) > maxPlain - 256 ? error('too_large') : { type: 'result', id, ok: true, data }
      } catch (e) { return error(e instanceof MobileError ? e.code : 'internal') }
    }
    const now = Date.now()
    for (const [key, receipt] of this.receipts) if (receipt.expires <= now) this.receipts.delete(key)
    const key = id.toLowerCase()
    const previous = this.receipts.get(key)
    if (!previous && !['task.create','task.send','task.stop','task.answer'].includes(req.op)) {
      if (this.reads >= 6) return error('busy')
      this.reads++
      try { return await run() } finally { this.reads-- }
    }
    // Compare logical request contents even when a client reorders JSON keys.
    const stable = (obj: any) => Object.fromEntries(Object.keys(obj).sort().map(k => [k, obj[k]]))
    const args = req.args && typeof req.args === 'object' && !Array.isArray(req.args) ? stable(req.args) : req.args
    if (args?.content && typeof args.content === 'object' && !Array.isArray(args.content)) args.content = stable(args.content)
    const hash = createHash('sha256').update(JSON.stringify([req.op, args])).digest('hex')
    if (previous) {
      if (previous.hash !== hash) return error('invalid_request')
      if (this.policy.grants[previous.projectId] !== 'control' ||
          !this.projects().some(p => p.id === previous.projectId)) return error('forbidden')
      return { ...await previous.promise, id }
    }
    if (this.receipts.size >= 2048) return error('busy')
    const projectId = req.op === 'task.create' ? args?.projectId : this.tasks().find(t => t.id === args?.taskId)?.project
    const receipt = { projectId, hash, promise: run(), expires: Infinity }
    this.receipts.set(key, receipt)
    try { return await receipt.promise } finally { receipt.expires = Date.now() + 600000 }
  }
}
