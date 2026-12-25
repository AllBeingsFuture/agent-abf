import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { memoryScope, type MemPalaceSettings, type MemoryEntry, type MemoryPage, type MemoryScope, type Message, type Task } from './shared.js'
import { atomic, clean } from './memoryCommon.js'
import { MemoryGraph } from './memoryGraph.js'
import { MemoryMiner } from './memoryMiner.js'
import { MemoryTeam } from './memoryTeam.js'
import { MemoryVectors } from './memoryVectors.js'
import { memoryPrompt, savedMemoryPrompt, withQuotes } from './prompts.js'
import { estimateTokens, PromptBudget, recallQuery, terms } from './promptContext.js'

type MemoryLink = MemoryEntry & MemoryPage['links'][number]
type Draft = Pick<MemoryEntry, 'wing' | 'room' | 'content' | 'kind'> & Partial<Pick<MemoryEntry, 'id' | 'source'>>
type RecallOptions = { budget?: PromptBudget; known?: ReadonlySet<string>; selected?: Set<string>; history?: Message[] }
const explicit = /^\s*(?:(?<local>请?本?项目记住|project\s+remember|remember\s+for\s+this\s+project)|请?记住|remember)\s*[:：]\s*(?<content>\S[\s\S]*)$/iu
const fields = 'id, wing, room, content, kind, source, created, updated, ended'
const types = ['note', 'checkpoint', 'diary', 'file', 'fact']
// Keep only fingerprints in a live connection, never another copy of the chat.
function memoryKey(scope: MemoryScope, content: string) {
  return scope + ':' + createHash('sha256').update(content).digest('hex')
}

function cosine(a?: Float32Array, bytes?: Uint8Array | null) {
  if (!a || bytes?.byteLength !== a.byteLength) return 0
  const b = new Float32Array(bytes.buffer, bytes.byteOffset, a.length)
  let score = 0
  for (let i = 0; i < a.length; i++) score += a[i] * b[i]
  return score
}

// Tokenize before indexing: SQLite's default tokenizer treats an entire
// Chinese sentence as a single term. FTS5 handles BM25 ranking across all rows.
function indexTerms(text: string) {
  return terms(text).join(' ')
}

function snippet(content: string, query: string) {
  if (content.length <= 750) return content
  const lower = content.toLowerCase()
  const positions = [query.toLowerCase(), ...terms(query)].map(t => lower.indexOf(t))
  const start = Math.max(0, (positions.find(p => p >= 0) ?? 0) - 180)
  return content.slice(start, start + 750)
}

export class MemPalace {
  readonly graph: MemoryGraph
  readonly miner: MemoryMiner
  readonly team: MemoryTeam
  private vectors: MemoryVectors
  private closed = false
  constructor(
    private db: DatabaseSync,
    modelDir: string,
    private settings: () => MemPalaceSettings | undefined,
  ) {
    this.vectors = new MemoryVectors(modelDir)
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_drawers(
        id TEXT PRIMARY KEY, wing TEXT NOT NULL, room TEXT NOT NULL, content TEXT NOT NULL,
        kind TEXT NOT NULL, source TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
        ended INTEGER, vector BLOB
      );
      CREATE INDEX IF NOT EXISTS memory_scope ON memory_drawers(wing, room, updated);
      CREATE UNIQUE INDEX IF NOT EXISTS memory_unique ON memory_drawers(wing,room,kind,content) WHERE ended IS NULL;
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_index USING fts5(id UNINDEXED, words);
      CREATE TABLE IF NOT EXISTS memory_links(a TEXT, b TEXT, label TEXT NOT NULL, PRIMARY KEY(a,b));
    `)
    this.graph = new MemoryGraph(db)
    this.miner = new MemoryMiner(db, this.vectors, (draft, vector) => this.write(draft, vector))
    this.team = new MemoryTeam(db, this.vectors)
  }

  manage(d: any, tasks: Task[]) {
    const wing = clean(d.wing, 120)
    if (d.action === 'graph') {
      switch (d.op) {
        case 'query':
          return this.graph.query(wing, d)
        case 'normalize':
          return this.graph.normalize(wing, d.before, d.after, d.ids)
        case 'entity':
          return this.graph.entity(wing, d)
        case 'add':
          return this.graph.add(wing, d)
        case 'end':
          return this.graph.end(wing, d.id, d.at, d.replacement)
        case 'import':
          return this.graph.importFile(wing, d.path)
      }
    } else if (d.action === 'mine') {
      switch (d.op) {
        case 'directory':
          return this.miner.preview(wing, d.room, clean(d.path, 4096))
        case 'chats':
          return this.miner.preview(wing, d.room, tasks)
        case 'status':
          return this.miner.status() ?? null
        case 'files':
          return this.miner.files(d.id, wing, d.offset)
        case 'run':
          if (this.miner.status()?.wing !== wing) throw Error('请在预览的范围内导入。')
          return this.miner.run(d.id, d.prune === true, d.excluded)
        case 'discardPreview':
          if (this.miner.status()?.phase === 'ready') this.miner.cancel(d.id)
          return true
        case 'cancel':
          return this.miner.cancel(d.id)
      }
    } else if (d.action === 'team') {
      switch (d.op) {
        case 'status':
          return this.team.status(wing, d)
        case 'host':
          return this.team.host(wing, d.id, d.label)
        case 'select':
          return this.team.select(wing, d.id, d.label)
        case 'relay':
          return this.team.relay(wing, d.id)
        case 'join':
          return this.team.join(wing, d.code, d.label)
        case 'stop':
          return this.team.stop()
        case 'sync':
          return this.team.refresh(wing, d.id)
        case 'allow':
          return this.team.allow(wing, d.id, d.enable)
        case 'append': {
          const row = d.event.kind === 'memory' ? this.drawer(d.event.memory) : undefined
          if (row && row.updated !== d.version) throw Error('原文已修改，请重新选择要发布的记忆。')
          return this.team.append(wing, d.id, d.event, row)
        }
      }
    }
    throw Error('未知的记忆操作。')
  }

  close() {
    this.closed = true
    this.miner.cancel()
    this.team.close()
    this.vectors.close()
  }
  pause() {
    this.miner.cancel()
    this.team.stop()
    this.vectors.close()
  }

  drawer(id: string) {
    const row = this.db.prepare('SELECT ' + fields + ' FROM memory_drawers WHERE id=?').get(id)
    if (!row) throw Error('记忆不存在。')
    return row as MemoryEntry
  }

  async save(draft: Draft, canWrite?: () => boolean) {
    const embedding = await this.vectors.encode(clean(draft.content, 32000))
    if (this.closed || (canWrite && !canWrite())) return
    return this.write(draft, embedding)
  }

  private write(draft: Draft, embedding?: Float32Array) {
    const wing = clean(draft.wing, 120)
    const room = clean(draft.room, 100)
    clean(draft.content, 32000)
    const content = draft.content
    const source = draft.source ? clean(draft.source.slice(0, 2000), 2000) : ''
    const kind = draft.kind
    if (!types.includes(kind)) throw Error('未知的记忆类型。')
    const existing = draft.id ? this.drawer(draft.id) : undefined
    const duplicate = this.db
      .prepare('SELECT id FROM memory_drawers WHERE wing=? AND room=? AND kind=? AND content=? AND ended IS NULL')
      .get(wing, room, kind, content)
    if (duplicate && duplicate.id !== draft.id) {
      if (existing) throw Error('此分类中已有相同记忆。')
      return { id: String(duplicate.id), duplicate: true }
    }
    const now = Date.now()
    // Keep superseded facts on the timeline. A changed fact gets a new
    // validity interval while the previous one remains available for review.
    const supersede = existing?.kind === 'fact' && existing.content !== content && !existing.ended
    const id = supersede ? randomUUID() : (existing?.id ?? randomUUID())
    atomic(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO memory_drawers(${fields}, vector) VALUES (?,?,?,?,?,?,?,?,NULL,?)
        ON CONFLICT(id) DO UPDATE SET wing=excluded.wing,room=excluded.room,content=excluded.content,
        kind=excluded.kind,updated=excluded.updated,vector=excluded.vector`,
        )
        .run(id, wing, room, content, kind, source, now, now, embedding ?? null)
      if (existing) this.db.prepare('DELETE FROM memory_owned WHERE id=?').run(existing.id)
      if (existing && supersede) {
        this.expire(existing.id)
        this.link(existing.id, id, 'superseded by')
      } else if (existing) this.db.prepare('DELETE FROM memory_index WHERE id=?').run(id)
      this.db.prepare('INSERT INTO memory_index(id,words) VALUES (?,?)').run(id, indexTerms(room + ' ' + content))
    })
    return { id, duplicate: false }
  }

  private async search(query: string, wing: string, room: string, recall: boolean, offset = 0) {
    const conditions: string[] = []
    const values: string[] = []
    if (wing) {
      conditions.push(recall ? "wing IN (?, 'global')" : 'wing=?')
      values.push(wing)
    }
    if (room) {
      conditions.push('room=?')
      values.push(room)
    }
    if (recall) conditions.push('ended IS NULL')
    const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : ''
    const table = ' FROM memory_drawers' + where
    const sort = ' ORDER BY updated DESC, id'
    const count = Number(this.db.prepare('SELECT COUNT(*) AS n' + table).get(...values)!.n)
    if (!query || !count) {
      const rows = this.db
        .prepare('SELECT ' + fields + table + sort + ' LIMIT 30 OFFSET ?')
        .all(...values, offset) as MemoryEntry[]
      return { rows, matches: count, semantic: false }
    }
    const vector = await this.vectors.encode(query)
    if (this.closed) return { rows: [], matches: 0, semantic: false }
    const keys = [...new Set(terms(query).slice(0, 48))]
    const matches = new Map<string, number>()
    if (keys.length) {
      const fts = keys.map(term => '"' + term + '"').join(' OR ')
      for (const hit of this.db.prepare('SELECT id, rank FROM memory_index WHERE words MATCH ?').iterate(fts))
        matches.set(String(hit.id), -Number(hit.rank))
    }
    const hits: { id: string; score: number; local: boolean }[] = []
    const candidates = this.db.prepare('SELECT id, wing, vector, instr(lower(content), lower(?)) AS exact' + table + sort)
    const han = /\p{Script=Han}/u.test(query)
    const minimum = han ? 0.68 : 0.46
    for (const row of candidates.iterate(query, ...values)) {
      const id = String(row.id)
      const lexical = matches.get(id) ?? 0
      const semantic = cosine(vector, row.vector as Uint8Array | null)
      if (!row.exact && !lexical && semantic < minimum + (recall ? 0.06 : 0)) continue
      // MiniLM can assign identical vectors to unrelated short Chinese queries.
      // Require a textual anchor for automatic recall; manual search stays broad.
      if (recall && han && !row.exact && keys.length <= 3) {
        if (!lexical) continue
        const content = this.drawer(id).content.toLowerCase()
        if (keys.filter(term => content.includes(term)).length < Math.min(2, keys.length)) continue
      } else if (recall && !row.exact && semantic < minimum && keys.length > 3 && lexical < 0.1) {
        // FTS5 gives terms seen in most documents a tiny IDF. In a new
        // palace multiple matching words are still useful evidence.
        const content = this.drawer(id).content.toLowerCase()
        if (keys.filter(term => content.includes(term)).length < 2) continue
      }
      const score = (row.exact ? 2 : 0) + Math.log1p(lexical * 1e6) / 20 + Math.max(0, semantic)
      hits.push({ id, score, local: recall && row.wing === wing })
    }
    hits.sort((a, b) => b.score - a.score)
    let page = hits.slice(offset, offset + (recall ? 4 : 30))
    if (recall) {
      // Keep the strongest direct match in each scope before adding links or graph facts.
      const local = hits.find(hit => hit.local)
      const global = hits.find(hit => !hit.local)
      if (local && global) page = [...new Set([local, global, ...page])].slice(0, 4)
    }
    const rows = page.map(hit => this.drawer(hit.id))
    return { rows, matches: hits.length, semantic: !!vector }
  }

  async list({
    query = '',
    wing = '',
    room = '',
    offset = 0,
  }: {
    query?: string
    wing?: string
    room?: string
    offset?: number
  }): Promise<MemoryPage> {
    if (typeof query !== 'string' || query.length > 1000 || !Number.isSafeInteger(offset) || offset < 0)
      throw Error('无效的检索条件。')
    const results = await this.search(query.trim(), wing, room, false, offset)
    const counts = this.db.prepare('SELECT COUNT(*) AS total,COUNT(vector) AS indexed FROM memory_drawers').get()!
    const rooms = this.db
      .prepare("SELECT DISTINCT room FROM memory_drawers WHERE ?='' OR wing=? ORDER BY room")
      .all(wing, wing)
    const ids = JSON.stringify(results.rows.map(r => r.id))
    const links = this.db
      .prepare(
        'SELECT a,b,label FROM memory_links WHERE a IN (SELECT value FROM json_each(?)) OR b IN (SELECT value FROM json_each(?))',
      )
      .all(ids, ids) as MemoryPage['links']
    return {
      ...results,
      total: Number(counts.total),
      indexed: Number(counts.indexed),
      rooms: rooms.map(r => String(r.room)),
      links,
    }
  }

  link(a: string, b: string, label: string) {
    if (a === b) throw Error('请选择两条不同的记忆。')
    this.drawer(a)
    this.drawer(b)
    this.db.prepare('INSERT OR REPLACE INTO memory_links VALUES (?,?,?)').run(a, b, clean(label, 80))
  }

  unlink(a: string, b: string) {
    this.db.prepare('DELETE FROM memory_links WHERE a=? AND b=?').run(a, b)
  }

  related(id: string): MemoryLink[] {
    const item = this.drawer(id)
    return this.db
      .prepare(
        `SELECT ${fields},label,a,b FROM memory_links JOIN memory_drawers
      ON id=CASE WHEN a=? THEN b ELSE a END WHERE a=? OR b=? ORDER BY updated DESC LIMIT 100`,
      )
      .all(item.id, id, id) as MemoryLink[]
  }

  remove(ids: string[]) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 100) throw Error('请选择要删除的记忆。')
    atomic(this.db, () => {
      for (const id of ids) {
        this.drawer(id)
        this.db.prepare('DELETE FROM memory_index WHERE id=?').run(id)
        this.db.prepare('DELETE FROM memory_links WHERE a=? OR b=?').run(id, id)
        this.db.prepare('DELETE FROM memory_drawers WHERE id=?').run(id)
      }
    })
  }

  expire(id: string) {
    this.db.prepare('UPDATE memory_drawers SET ended=? WHERE id=? AND ended IS NULL').run(Date.now(), id)
  }

  // Parse only the user's own text, never quoted material, history or an agent-generated prompt.
  async capture(task: Task, message: Message, text: string, current: () => boolean) {
    if (message.role !== 'user' || !this.settings()?.enabled || task.parent || task.github || task.scheduleId) return
    const command = explicit.exec(message.text)?.groups
    if (!command || command.content.length > 32000) return
    // An unacknowledged live follow-up can become a regular turn.
    if (message.memorySaved) return savedMemoryPrompt(text, message.memorySaved.scope)
    const wing = command.local ? task.project : 'global'
    const result = await this.save(
      { wing, kind: 'note', source: task.title, room: 'chat', content: command.content },
      () => !!this.settings()?.enabled && current(),
    )
    if (result) {
      const scope = memoryScope(wing)
      message.memorySaved = { scope, duplicate: result.duplicate }
      return savedMemoryPrompt(text, scope)
    }
  }

  async prepare(task: Task, text: string, question?: string, options: RecallOptions = {}) {
    const message = task.messages.at(-1)
    if (question && message?.text === question && task.pending === withQuotes(question, message.quotes)) {
      const saved = await this.capture(task, message, text, () => task.messages.at(-1) === message && !task.archived)
      if (saved) return saved
    }
    return this.recall(task, text, question || task.pending, { ...options, history: task.messages })
  }

  private async sharedSnapshot(wing: string, query: string) {
    const replicas = this.team.replicas(wing)
    const first = replicas.next()
    if (first.done) return
    replicas.return?.()
    const keys = [...new Set(terms(query).slice(0, 48))]
    const vector = await this.vectors.encode(query)
    if (this.closed) return
    let score = 0,
      match
    for (const row of this.team.replicas(wing)) {
      const content = String(row.content),
        lower = content.toLowerCase()
      const lexical = keys.filter(word => lower.includes(word)).length
      const semantic = cosine(vector, row.vector as Uint8Array | null)
      if (!lower.includes(query.toLowerCase()) && lexical < Math.min(2, keys.length || 1) &&
          (semantic < 0.7 || (keys.length <= 3 && /\p{Script=Han}/u.test(query)))) continue
      if (lexical + semantic + 1 > score) {
        score = lexical + semantic + 1
        match = { scope: memoryScope(wing), room: 'team/' + row.label, content: snippet(content, query) }
      }
    }
    return match
  }

  async recall(task: Task, request: string, query = request, options: RecallOptions = {}) {
    if (!this.settings()?.enabled || !query?.trim() || task.github || task.scheduleId || /^\s*\//.test(request))
      return request
    try {
      if (!task.project) return request
      const budget = options.budget ?? new PromptBudget(request, task.contextUsage)
      if (!budget.remaining) return request
      const prompt = recallQuery(query, options.history)
      if (!prompt) return request
      const hits = await this.search(prompt, task.project, '', true)
      const alreadyInChat = (row: MemoryEntry) => row.kind === 'checkpoint' &&
        options.known?.has(memoryKey(memoryScope(row.wing), row.content))
      const rows = hits.rows.filter(row => !alreadyInChat(row))
      if (this.closed) return request
      const snapshot = await this.sharedSnapshot(task.project, prompt)
      if (!this.settings()?.enabled || this.closed) return request
      const direct = rows.map(row => ({ scope: memoryScope(row.wing), room: row.room, content: snippet(row.content, prompt) }))
      const context: { scope: MemoryScope; room: string; content: string; relation?: string }[] = direct.slice(0, 2)
      const seen = new Set(rows.map(row => row.id))
      for (const row of rows.slice(0, 2)) {
        const related = this.related(row.id).filter(item => !item.ended && !seen.has(item.id) && !alreadyInChat(item))
        const neighbor = related.find(item => item.wing === task.project) ?? related.find(item => item.wing === 'global')
        if (neighbor) {
          context.push({
            scope: memoryScope(neighbor.wing), room: neighbor.room,
            content: snippet(neighbor.content, prompt), relation: neighbor.label,
          })
          seen.add(neighbor.id)
        }
      }
      context.push(...direct.slice(2))
      const extra = this.graph.recall(task.project, prompt)
      if (snapshot) extra.unshift(snapshot)
      const candidates = [...context.slice(0, 2), ...extra, ...context.slice(2)]
      const selected: typeof candidates = []
      const seenContent = new Set<string>()
      let memoryTokens = 0
      for (const row of candidates) {
        const key = memoryKey(row.scope, row.content)
        if (seenContent.has(row.content) || options.known?.has(key) || request.includes(row.content)) continue
        const addition = selected.length ? ',' + JSON.stringify(row) : memoryPrompt([row], '')
        const cost = estimateTokens(addition)
        if (memoryTokens + cost > 1200 || !budget.include(addition)) continue
        selected.push(row)
        seenContent.add(row.content)
        options.selected?.add(key)
        memoryTokens += cost
        if (selected.length === 4) break
      }
      selected.sort((a, b) => Number(a.scope === 'global') - Number(b.scope === 'global'))
      return memoryPrompt(selected, request)
    } catch {
      return request
    }
  }

  async checkpoint(task: Task, question: string, answer: string, known?: Set<string>) {
    const settings = this.settings()
    if (
      !settings?.enabled ||
      !settings.autoSave ||
      explicit.test(question) ||
      this.closed ||
      task.parent ||
      task.github ||
      task.scheduleId ||
      task.role !== 'worker' ||
      !question.trim() ||
      !answer.trim() ||
      /^\s*\//.test(question)
    )
      return
    const content = question.slice(0, 8000) + '\n\n' + answer.slice(0, 22000)
    const saved = await this.save(
      {
        wing: task.project,
        room: 'chat',
        kind: 'checkpoint',
        source: task.title,
        content,
      },
      () => !!this.settings()?.enabled && !!this.settings()?.autoSave,
    )
    if (saved) known?.add(memoryKey(memoryScope(task.project), content))
  }
}
