import { randomUUID, createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, extname, join, relative, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import ignore from 'ignore'
import type { Task } from './shared.js'
import type { MineStatus } from './memoryTypes.js'
import { clean, atomic } from './memoryCommon.js'
import type { MemoryVectors } from './memoryVectors.js'

const document = /^\.(pdf|xlsx|pptx|docx|rtf|epub)$/i
const readable =
  /\.(txt|md|mdx|markdown|rst|adoc|csv|tsv|jsonl?|ndjson|ya?ml|toml|xml|html?|css|scss|less|sql|go|rs|py|rb|java|[cm]?[jt]sx?|vue|svelte|sh|swift|kt|c|cc|cpp|hpp|h|cs|php|lua|dart|scala|r|tex|org|diff|patch)$/i
const exclude =
  /^(\.|node_modules$|vendor$|dist$|coverage$|build$|target$|__pycache__$|venv$|package-lock\.json$|pnpm-lock\.yaml$|yarn\.lock$)|(?:^|[._-])(credentials?|secrets?|private[-_]?key|tokens?|passwords?|id_rsa|id_ed25519)(?:[._-]|$)|\.min\.[jt]s$/i
const maxFile = 32 * 1024 * 1024
const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
type Candidate = { path: string; name: string; text?: string }
type Job = { state: MineStatus; root: string; files: Candidate[]; missing: string[]; room: string; batch: string }
type Matcher = { root: string; rules: ReturnType<typeof ignore> }
type Write = (
  draft: { wing: string; room: string; source: string; content: string; kind: 'file' | 'checkpoint' },
  vector?: Float32Array,
) => { id: string; duplicate: boolean }

async function read(path: string, limit: number) {
  if ((await realpath(path)) !== path || !(await lstat(path)).isFile()) throw Error('跳过符号链接或非普通文件')
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > limit) throw Error('文件过大或不可读')
    const bytes = Buffer.alloc(stat.size)
    let start = 0
    while (start < stat.size) {
      const { bytesRead } = await file.read(bytes, start, stat.size - start)
      if (!bytesRead) throw Error('文件已变化，请重试')
      start += bytesRead
    }
    if ((await file.stat()).mtimeMs !== stat.mtimeMs) throw Error('文件已变化，请重试')
    return bytes
  } finally {
    await file.close()
  }
}

export function chunks(text: string) {
  const result = new Set<string>()
  let start = 0
  while (start < text.length) {
    let end = Math.min(start + 1800, text.length)
    if (end < text.length) {
      const window = text.slice(start, end)
      const boundary = start + Math.max(...['\n\n', '\n', '。', '. '].map(mark => window.lastIndexOf(mark)))
      if (boundary > start + 900) end = boundary + 1
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--
    }
    const value = text.slice(start, end).trim()
    if (value) result.add(value)
    if (result.size > 20000) throw Error('文档分块过多')
    start = end
  }
  return [...result]
}

// Only retain authored messages from known chat exports. Never ingest tool results.
function conversation(text: string, ext: string) {
  if (!['.json', '.jsonl', '.ndjson'].includes(ext)) return text
  let data
  try {
    data =
      ext === '.json'
        ? JSON.parse(text)
        : text
            .split('\n')
            .filter(s => s.trim())
            .map(s => JSON.parse(s))
  } catch {
    return text
  }
  const messages = Array.isArray(data) ? data : data?.messages
  if (!Array.isArray(messages)) return text
  let recognized = false
  const output: string[] = []
  for (const item of messages) {
    const m = item?.message ?? item?.payload ?? item
    if (typeof m?.role !== 'string') continue
    recognized = true
    if (!['assistant', 'user'].includes(m.role)) continue
    const body = Array.isArray(m.content)
      ? m.content
          .filter((v: any) => ['text', 'input_text', 'output_text'].includes(v?.type))
          .map((v: any) => v.text)
          .join('\n')
      : m.content
    if (typeof body === 'string' && body.trim()) output.push(m.role + '\n' + body)
  }
  return recognized ? output.join('\n\n') : text
}

export class MemoryMiner {
  private job?: Job
  private worker?: Worker
  constructor(
    private db: DatabaseSync,
    private vectors: MemoryVectors,
    private write: Write,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_sources(batch TEXT, path TEXT, digest TEXT, PRIMARY KEY(batch,path));
      CREATE TABLE IF NOT EXISTS memory_chunks(batch TEXT, path TEXT, id TEXT REFERENCES memory_drawers(id) ON DELETE CASCADE,
        PRIMARY KEY(batch,path,id), FOREIGN KEY(batch,path) REFERENCES memory_sources(batch,path) ON DELETE CASCADE);
      CREATE INDEX IF NOT EXISTS memory_chunk_id ON memory_chunks(id);
      CREATE TABLE IF NOT EXISTS memory_owned(id TEXT PRIMARY KEY REFERENCES memory_drawers(id) ON DELETE CASCADE);
    `)
  }

  status() {
    return this.job?.state
  }
  cancel(id?: string) {
    const state = this.status()
    if (state && (!id || state.id === id) && ['scanning', 'ready', 'running'].includes(state.phase)) {
      state.phase = 'cancelled'
      void this.worker?.terminate()
      this.job = undefined
    }
    return true
  }

  async preview(wing: string, room: string, source: string | Task[]) {
    if (['scanning', 'running'].includes(this.status()?.phase ?? '')) throw Error('已有挖掘任务在运行。')
    const directory = typeof source === 'string'
    const state: MineStatus = {
      id: randomUUID(),
      wing,
      source: directory ? basename(source) : 'abf 会话',
      phase: 'scanning',
      files: 0,
      processed: 0,
      unchanged: 0,
      skipped: 0,
      failed: 0,
      added: 0,
      retired: 0,
      stale: 0,
      errors: [],
      current: '',
    }
    const job: Job = { state, root: '', files: [], missing: [], room: room ? clean(room, 100) : '', batch: '' }
    this.job = job
    try {
      if (directory) {
        job.root = await realpath(source)
        await this.scan(job, job.root, [])
      } else {
        for (const task of source) {
          if (task.project !== wing || task.parent || task.github || task.scheduleId || task.role !== 'worker') continue
          const text = task.messages
            .filter(m => m.role === 'user' || m.role === 'agent')
            .map(m => m.role + '\n' + m.text)
            .join('\n\n')
          if (text.trim()) job.files.push({ path: task.id, name: task.title || task.id, text })
        }
      }
      if (job !== this.job) return
      job.batch = digest(JSON.stringify([wing, job.root, job.room]))
      const present = new Set(job.files.map(f => f.path))
      if (!state.failed)
        job.missing = this.db
          .prepare('SELECT path FROM memory_sources WHERE batch=?')
          .all(job.batch)
          .map(r => String(r.path))
          .filter(p => !present.has(p))
      state.stale = job.missing.length
      state.files = job.files.length
      state.phase = 'ready'
      return state
    } catch (e) {
      state.phase = 'failed'
      throw e
    }
  }

  files(id: string, wing: string, offset: number) {
    const job = this.job
    if (
      !job ||
      job.state.id !== id ||
      job.state.wing !== wing ||
      job.state.phase !== 'ready' ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    )
      throw Error('请重新预览。')
    return job.files.slice(offset, offset + 50).map(f => f.name)
  }

  private async scan(job: Job, root: string, inherited: Matcher[]) {
    if (job !== this.job) return
    if ((await realpath(root)) !== root) throw Error('目录已变化，请重新扫描。')
    const { state } = job
    const files = await readdir(root, { withFileTypes: true })
    const rules = ignore()
    for (const file of [
      join(root, '.gitignore'),
      ...(root === job.root ? [join(root, '.git', 'info', 'exclude')] : []),
    ]) {
      try {
        rules.add((await read(file, 1024 * 1024)).toString('utf8'))
      } catch (e: any) {
        if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw Error('无法读取排除规则，请检查目录权限。')
      }
    }
    const matchers = [...inherited, { root, rules }]
    for (const entry of files) {
      if (job !== this.job) return
      const path = join(root, entry.name)
      const folder = entry.isDirectory()
      if (
        entry.isSymbolicLink() ||
        exclude.test(entry.name) ||
        matchers.some(m => m.rules.ignores(relative(m.root, path).split(sep).join('/') + (folder ? '/' : '')))
      ) {
        state.skipped++
        continue
      }
      if (folder) {
        await this.scan(job, path, matchers)
        continue
      }
      if (!entry.isFile() || (!readable.test(entry.name) && !document.test(extname(entry.name)))) {
        state.skipped++
        continue
      }
      const name = relative(job.root, path)
      job.files.push({ path: name, name })
      state.files = job.files.length
    }
  }

  private async extract(bytes: Buffer, ext: string) {
    if (!document.test(ext)) return conversation(new TextDecoder('utf-8', { fatal: true }).decode(bytes), ext)
    const worker = (this.worker = new Worker(new URL('./memoryDocuments.js', import.meta.url), {
      workerData: { bytes, ext },
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    }))
    const timer = setTimeout(() => void worker.terminate(), 60000)
    try {
      return await new Promise<string>((resolve, reject) => {
        worker.once('message', resolve)
        worker.once('error', reject)
        worker.once('exit', () => reject(Error('解析文档超时或失败')))
      })
    } finally {
      clearTimeout(timer)
      void worker.terminate()
      if (worker === this.worker) this.worker = undefined
    }
  }

  private replace(
    job: Job,
    path: string,
    hash?: string,
    parts: { content: string; vector?: Float32Array }[] = [],
    room = '',
    name = '',
  ) {
    const { batch, state } = job
    let added = 0,
      retired = 0
    atomic(this.db, () => {
      const old = this.db.prepare('SELECT id FROM memory_chunks WHERE batch=? AND path=?').all(batch, path)
      this.db.prepare('DELETE FROM memory_sources WHERE batch=? AND path=?').run(batch, path)
      if (hash) this.db.prepare('INSERT INTO memory_sources VALUES(?,?,?)').run(batch, path, hash)
      for (const { content, vector } of parts) {
        const result = this.write(
          { wing: state.wing, room, content, kind: job.root ? 'file' : 'checkpoint', source: name },
          vector,
        )
        if (!result.duplicate) {
          added++
          this.db.prepare('INSERT INTO memory_owned VALUES(?)').run(result.id)
        }
        this.db.prepare('INSERT OR IGNORE INTO memory_chunks VALUES(?,?,?)').run(batch, path, result.id)
      }
      for (const row of old) {
        retired += Number(
          this.db
            .prepare(
              `UPDATE memory_drawers SET ended=? WHERE id=? AND ended IS NULL
          AND id IN (SELECT id FROM memory_owned) AND NOT EXISTS (SELECT 1 FROM memory_chunks WHERE id=?)`,
            )
            .run(Date.now(), row.id, row.id).changes,
        )
      }
    })
    state.added += added
    state.retired += retired
  }

  async run(id: string, prune: boolean, excluded: number[] = []) {
    const job = this.job
    if (!job || job.state.id !== id || job.state.phase !== 'ready') throw Error('请重新预览。')
    const { state } = job
    if (!Array.isArray(excluded) || excluded.some(n => !Number.isSafeInteger(n) || n < 0 || n >= job.files.length))
      throw Error('文件选择无效。')
    const omit = new Set(excluded)
    job.files = job.files.filter((_, i) => !omit.has(i))
    state.skipped += omit.size
    state.files = job.files.length
    state.phase = 'running'
    try {
      for (const file of job.files) {
        if (this.job !== job) break
        state.current = file.name
        try {
          const bytes = file.text ?? (await read(join(job.root, file.path), maxFile))
          if (this.job !== job) break
          const hash = digest(bytes)
          if (
            this.db
              .prepare('SELECT 1 FROM memory_sources WHERE batch=? AND path=? AND digest=?')
              .get(job.batch, file.path, hash)
          ) {
            state.unchanged++
            continue
          }
          const text = typeof bytes === 'string' ? bytes : await this.extract(bytes, extname(file.path).toLowerCase())
          if (this.job !== job) break
          if (text.includes('\0') || text.length > maxFile) throw Error('内容过大或包含二进制数据')
          const room =
            job.room || (!job.root ? 'chat' : file.path.includes(sep) ? file.path.split(sep)[0].slice(0, 100) : 'docs')
          const parts = []
          for (const content of chunks(text)) {
            if (job !== this.job) break
            parts.push({ content, vector: await this.vectors.encode(content) })
          }
          if (this.job === job) this.replace(job, file.path, hash, parts, room, file.name)
        } catch (e) {
          if (job !== this.job) break
          state.failed++
          if (state.errors.length < 8)
            state.errors.push(file.name + ' · ' + (e instanceof Error ? e.message : '读取失败'))
        } finally {
          state.processed++
        }
      }
      if (this.job === job && prune) for (const path of job.missing) this.replace(job, path)
      if (this.job === job) state.phase = 'finished'
      return state
    } catch (error) {
      state.phase = 'failed'
      throw error
    } finally {
      state.current = ''
      job.files = []
      job.missing = []
    }
  }
}
