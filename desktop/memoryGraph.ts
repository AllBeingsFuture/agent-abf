import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { Entity, Fact, GraphPage } from './memoryTypes.js'
import { atomic, clean } from './memoryCommon.js'
import { memoryScope } from './shared.js'

type Temporal = string | number | null
type Assertion = Pick<Fact, 'subject' | 'predicate' | 'object'> &
  Partial<Omit<Fact, 'validFrom' | 'validTo' | 'extracted'>> & {
    validFrom?: Temporal
    validTo?: Temporal
    extracted?: Temporal
  }
type Query = {
  entity?: string
  predicate?: string
  direction?: 'both' | 'in' | 'out'
  asOf?: Temporal
  history?: boolean
  hops?: number
  target?: string
  offset?: number
}
const key = (name: string) => clean(name, 256).normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase()
const relation = (name: string) => key(name).replaceAll(' ', '_')
const optional = (s?: string, size = 2000) => (s ? clean(s, size) : '')
const facts = `SELECT f.id, f.wing, s.name subject, f.predicate, o.name object, f.validFrom, f.validTo,
  f.confidence, f.source, f.drawer, f.adapter, f.closet, f.extracted
  FROM memory_facts f JOIN memory_entities s ON s.wing=f.wing AND s.key=f.subject
  JOIN memory_entities o ON o.wing=f.wing AND o.key=f.object`
const active = '(f.validFrom IS NULL OR f.validFrom<=?) AND (f.validTo IS NULL OR f.validTo>?)'

// Match Latin identifiers as whole words, including beside unspaced Han text.
function mentions(text: string, name: string) {
  if (name.length < 2) return false
  const word = /[\p{Script=Latin}\p{N}_]/u
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    if (word.test(name[0]) && word.test(text[i - 1] ?? '')) continue
    if (word.test(name.at(-1)!) && word.test(text[i + name.length] ?? '')) continue
    return true
  }
  return false
}

function instant(value?: Temporal, end = false): number | null {
  if (value == null || value === '') return null
  if (typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) < 8640000000000000) return value
  if (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?$/.test(value)
  ) {
    const day = value.slice(0, 10)
    const time = Date.parse(value.length > 10 && !/(Z|[+-]\d\d:\d\d)$/.test(value) ? value + 'Z' : value)
    if (Number.isFinite(time) && new Date(day).toISOString().slice(0, 10) === day)
      return time + (end && value.length === 10 ? 86400000 : 0)
  }
  throw Error('请提供有效的日期或时间。')
}

export class MemoryGraph {
  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_entities(
        wing TEXT, key TEXT, name TEXT NOT NULL, type TEXT NOT NULL, properties TEXT NOT NULL,
        PRIMARY KEY (wing,key));
      CREATE TABLE IF NOT EXISTS memory_facts(
        id TEXT PRIMARY KEY, wing TEXT NOT NULL, subject TEXT NOT NULL, predicate TEXT NOT NULL,
        object TEXT NOT NULL, validFrom INTEGER, validTo INTEGER, confidence REAL NOT NULL,
        source TEXT NOT NULL, drawer TEXT NOT NULL, adapter TEXT NOT NULL, closet TEXT NOT NULL, extracted INTEGER NOT NULL,
        FOREIGN KEY (wing,subject) REFERENCES memory_entities(wing,key),
        FOREIGN KEY (wing,object) REFERENCES memory_entities(wing,key));
      CREATE INDEX IF NOT EXISTS memory_subject ON memory_facts(wing,subject,predicate,object);
      CREATE INDEX IF NOT EXISTS memory_object ON memory_facts(wing,object);
      CREATE INDEX IF NOT EXISTS memory_predicate ON memory_facts(wing,predicate);
    `)
  }

  entity(wing: string, data: Partial<Entity> & { name: string }) {
    const name = clean(data.name, 256)
    const properties = JSON.parse(data.properties ? clean(data.properties, 32000) : '{}')
    if (!properties || typeof properties !== 'object' || Array.isArray(properties))
      throw Error('实体属性需为 JSON 对象。')
    this.db
      .prepare(
        `INSERT INTO memory_entities VALUES(?,?,?,?,?) ON CONFLICT(wing,key) DO UPDATE SET
      type=CASE WHEN excluded.type='unknown' THEN type ELSE excluded.type END,
      properties=json_patch(properties,excluded.properties)`,
      )
      .run(clean(wing, 120), key(name), name, optional(data.type, 100) || 'unknown', JSON.stringify(properties))
    return key(name)
  }

  add(wing: string, data: Assertion) {
    return atomic(this.db, () => {
      const from = instant(data.validFrom),
        to = instant(data.validTo, true)
      if (from !== null && to !== null && from > to) throw Error('结束时间早于开始时间。')
      const confidence = data.confidence ?? 1
      if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw Error('置信度需在 0 至 1 之间。')
      const subject = this.entity(wing, { name: data.subject }),
        object = this.entity(wing, { name: data.object })
      const predicate = relation(data.predicate)
      const source = optional(data.source),
        drawer = optional(data.drawer),
        adapter = optional(data.adapter),
        closet = optional(data.closet)
      const existing = this.db
        .prepare(
          `SELECT id FROM memory_facts WHERE wing=? AND subject=? AND predicate=?
        AND object=? AND validTo IS ? AND validFrom IS ?
        AND confidence=? AND source=? AND drawer=? AND adapter=? AND closet=?`,
        )
        .get(wing, subject, predicate, object, to, from, confidence, source, drawer, adapter, closet)
      if (existing) return { id: String(existing.id), duplicate: true }
      const id = randomUUID()
      this.db
        .prepare('INSERT INTO memory_facts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(
          id,
          wing,
          subject,
          predicate,
          object,
          from,
          to,
          confidence,
          source,
          drawer,
          adapter,
          closet,
          instant(data.extracted) ?? Date.now(),
        )
      return { id, duplicate: false }
    })
  }

  end(wing: string, id: string, at?: Temporal, replacement?: Assertion) {
    return atomic(this.db, () => {
      const old = this.db.prepare(facts + ' WHERE f.wing=? AND f.id=? AND f.validTo IS NULL').get(wing, id) as
        | Fact
        | undefined
      if (!old) throw Error('该关系不存在或已经结束。')
      const boundary = instant(at, !replacement) ?? Date.now()
      if (old.validFrom != null && old.validFrom > boundary) throw Error('结束时间早于开始时间。')
      this.db.prepare('UPDATE memory_facts SET validTo=? WHERE id=?').run(boundary, id)
      if (!replacement) return true
      if (relation(replacement.predicate) === old.predicate && key(replacement.object) === key(old.object))
        throw Error('请更改关系或对象。')
      const result = this.add(wing, { ...replacement, subject: old.subject, validFrom: boundary, validTo: null })
      if (result.duplicate) {
        const row = this.db.prepare('SELECT validFrom FROM memory_facts WHERE id=?').get(result.id)!
        if (Number(row.validFrom) > boundary) throw Error('新关系将在更晚的时间生效。')
      }
      return result
    })
  }

  normalize(wing: string, old: string, next: string, ids?: string[]) {
    const before = relation(old),
      after = relation(next)
    if (before === after) throw Error('请选择不同的关系名称。')
    const now = Date.now()
    return atomic(this.db, () => {
      const rows = this.db
        .prepare(
          facts +
            ` WHERE f.wing=? AND f.predicate=? AND f.validTo IS NULL
        AND (f.validFrom IS NULL OR f.validFrom<=?) ORDER BY f.id`,
        )
        .all(wing, before, now) as Fact[]
      const current = rows.map(r => r.id)
      if (!ids) return { ids: current, examples: rows.slice(0, 5).map(r => [r.subject, r.object]) }
      if (JSON.stringify(current) !== JSON.stringify(ids)) throw Error('关系已变化，请重新预览。')
      for (const row of rows) this.end(wing, row.id, now, { ...row, predicate: after, extracted: now })
      return { changed: rows.length }
    })
  }

  query(
    wing: string,
    {
      entity = '',
      predicate = '',
      direction = 'both',
      asOf,
      history = false,
      hops = 1,
      target = '',
      offset = 0,
    }: Query,
  ): GraphPage {
    const at = instant(asOf) ?? Date.now()
    const start = entity.trim() ? key(entity) : '',
      goal = target.trim() ? key(target) : ''
    if (
      !Number.isInteger(hops) ||
      hops < 1 ||
      hops > 8 ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !['in', 'out', 'both'].includes(direction) ||
      (goal && (!start || history))
    )
      throw Error('图谱查询条件无效。')
    const params: (string | number)[] = [wing]
    let where = ' WHERE f.wing=?'
    if (!history) {
      where += ' AND ' + active
      params.push(at, at)
    }
    if (predicate.trim()) {
      where += ' AND f.predicate=?'
      params.push(relation(predicate))
    }
    const candidates = this.db
      .prepare(
        `SELECT name,type,properties FROM memory_entities WHERE wing=? AND instr(key,?)>0
      ORDER BY key=? DESC,length(name),name LIMIT 25`,
      )
      .all(wing, start, start) as Entity[]
    const stats = this.db
      .prepare(
        `SELECT COUNT(*) total, COUNT(*) FILTER(WHERE ${active}) active,
      COUNT(*) FILTER(WHERE validFrom>?) future FROM memory_facts f WHERE wing=?`,
      )
      .get(at, at, at, wing)!
    const entities = Number(this.db.prepare('SELECT COUNT(*) n FROM memory_entities WHERE wing=?').get(wing)!.n)
    const predicates = this.db
      .prepare('SELECT DISTINCT predicate FROM memory_facts WHERE wing=? ORDER BY predicate')
      .all(wing)
      .map(r => String(r.predicate))
    const distances: Record<string, number> = {}
    let rows: Fact[], matches: number
    if (start && !history && (hops > 1 || goal)) {
      // Walk a layer at a time. Keep a single predecessor per node so cycles
      // and dense graphs do not multiply the number of candidate paths.
      const seen = new Map<string, { prev: string; edge: Fact } | null>([[start, null]])
      const edges = new Map<string, Fact>()
      let frontier = [start]
      for (let depth = 1; depth <= hops && frontier.length && !seen.has(goal); depth++) {
        const next: string[] = []
        const sides = direction === 'in' ? ['object'] : direction === 'out' ? ['subject'] : ['subject', 'object']
        for (const side of sides) {
          const sql = facts + where + ' AND f.' + side + ' IN (SELECT value FROM json_each(?)) ORDER BY f.id'
          for (const raw of this.db.prepare(sql).iterate(...params, JSON.stringify(frontier))) {
            const edge = raw as Fact
            const a = key(side === 'subject' ? edge.subject : edge.object)
            const b = key(side === 'subject' ? edge.object : edge.subject)
            if (!edges.has(edge.id)) {
              edges.set(edge.id, edge)
              distances[edge.id] = depth
            }
            if (!seen.has(b)) {
              seen.set(b, { prev: a, edge })
              next.push(b)
            }
            if (edges.size > 20000) throw Error('关联过多，请缩小跳数或指定关系。')
          }
        }
        frontier = next
      }
      const path: Fact[] = []
      for (let step = seen.get(goal); step; step = seen.get(step.prev)) path.unshift(step.edge)
      const all = goal ? path : [...edges.values()]
      matches = all.length
      rows = all.slice(offset, offset + 30)
    } else {
      if (start) {
        where +=
          direction === 'both'
            ? ' AND (f.subject=? OR f.object=?)'
            : direction === 'in'
              ? ' AND f.object=?'
              : ' AND f.subject=?'
        params.push(start)
        if (direction === 'both') params.push(start)
      }
      matches = Number(this.db.prepare('SELECT COUNT(*) n FROM memory_facts f' + where).get(...params)!.n)
      rows = this.db
        .prepare(facts + where + ' ORDER BY coalesce(f.validFrom,f.extracted) DESC,f.id LIMIT 30 OFFSET ?')
        .all(...params, offset) as Fact[]
    }
    return {
      rows,
      matches,
      distances,
      entities,
      candidates,
      predicates,
      total: Number(stats.total),
      active: Number(stats.active),
      future: Number(stats.future),
    }
  }

  recall(wing: string, query: string) {
    const at = Date.now(),
      text = query.normalize('NFKC').toLowerCase()
    const matches = this.db
      .prepare(
        facts +
          ` WHERE f.wing IN (?,'global') AND ${active}
      AND ((length(f.subject)>=2 AND instr(?,f.subject)) OR (length(f.object)>=2 AND instr(?,f.object)))
      ORDER BY f.wing=? DESC,f.confidence DESC,f.extracted DESC`,
      )
      .iterate(wing, at, at, text, text, wing)
    const entries: (Fact & { wing: string })[] = []
    for (const row of matches) {
      const fact = row as Fact & { wing: string }
      if (mentions(text, key(fact.subject)) || mentions(text, key(fact.object))) entries.push(fact)
      if (entries.length === 3) break
    }
    return entries.map(f => ({
      scope: memoryScope(f.wing),
      room: 'graph',
      id: f.id, kind: 'fact', source: f.source.slice(0, 200), updated: f.extracted,
      content: JSON.stringify([f.subject, f.predicate, f.object, f.confidence]),
    }))
  }

  importFile(wing: string, path: string) {
    const source = new DatabaseSync(path, { readOnly: true })
    try {
      source.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
      if (
        source
          .prepare("SELECT COUNT(*) n FROM sqlite_schema WHERE type='table' AND name IN ('entities','triples')")
          .get()!.n !== 2
      )
        throw Error('请选择 MemPalace 知识图谱数据库。')
      return atomic(this.db, () => {
        let entities = 0,
          added = 0,
          duplicate = 0
        const names = new Map<string, string>()
        for (const row of source.prepare('SELECT id,name,type,properties FROM entities').iterate()) {
          this.entity(wing, row as Entity)
          names.set(String(row.id), String(row.name))
          entities++
        }
        for (const row of source.prepare('SELECT * FROM triples').iterate()) {
          const result = this.add(wing, {
            subject: names.get(String(row.subject))!,
            object: names.get(String(row.object))!,
            predicate: row.predicate as string,
            validFrom: row.valid_from as Temporal,
            validTo: row.valid_to as Temporal,
            confidence: row.confidence as number,
            source: row.source_file as string,
            drawer: row.source_drawer_id as string,
            adapter: row.adapter_name as string,
            closet: row.source_closet as string,
            extracted: row.extracted_at as Temporal,
          })
          if (result.duplicate) duplicate++
          else added++
        }
        return { entities, added, duplicate }
      })
    } finally {
      source.close()
    }
  }
}
