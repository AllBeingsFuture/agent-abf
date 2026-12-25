import { useEffect, useState } from 'react'
import { ArrowRight, FileUp, Network, Plus } from 'lucide-react'
import type { Entity, Fact, GraphPage } from '../desktop/memoryTypes'
import type { MemoryEntry } from '../desktop/shared'

export type ModuleProps = { wing: string; call: (op: string, data?: any) => Promise<any> }
const time = (n: number | null) => (n == null ? '' : new Date(n).toLocaleString())
const instant = (value: string) => (value ? new Date(value).getTime() : null)
const blank = {
  subject: '',
  predicate: '',
  object: '',
  source: '',
  drawer: '',
  confidence: 1,
  from: '',
  to: '',
  id: '',
}
const emptyEntity = { name: '', type: '', properties: '{}' }

export function MemoryGraph({ wing, call, source }: ModuleProps & { source?: MemoryEntry }) {
  const [page, setPage] = useState<GraphPage>()
  const [entity, search] = useState('')
  const [predicate, filter] = useState('')
  const [history, timeline] = useState(false)
  const [direction, direct] = useState('both')
  const [asOf, date] = useState('')
  const [target, goal] = useState('')
  const [hops, depth] = useState(1)
  const [offset, skip] = useState(0)
  const [rev, refresh] = useState(0)
  const [draft, edit] = useState<typeof blank | undefined>(
    source ? { ...blank, drawer: source.id, source: source.source || source.room } : undefined,
  )
  const [node, describe] = useState<Entity>()
  const [end, expire] = useState('')
  const [at, when] = useState('')
  const [normalize, rename] = useState(false)
  const [before, oldName] = useState('')
  const [after, newName] = useState('')
  const [plan, preview] = useState<{ ids: string[]; examples: string[][] }>()
  const [notice, report] = useState('')
  const [busy, wait] = useState(false)
  function reset() {
    skip(0)
    report('')
  }
  function focus(name: string) {
    search(name)
    goal('')
    filter('')
    direct('both')
    reset()
  }
  const action = (op: string, data = {}) => call('memPalace', { action: 'graph', wing, op, ...data })
  useEffect(() => {
    let alive = true
    const timer = setTimeout(async () => {
      const result = await call('memPalace', {
        action: 'graph',
        op: 'query',
        wing,
        entity,
        predicate,
        direction,
        offset,
        history,
        hops,
        asOf: instant(asOf),
        target: history || !entity.trim() ? '' : target,
      })
      if (alive) setPage(result)
    }, 120)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [wing, call, entity, predicate, history, direction, offset, hops, asOf, target, rev])
  async function save(op: string, data: object) {
    wait(true)
    try {
      const r = await action(op, data)
      if (!r) return
      if (op === 'normalize') {
        if (r.ids) {
          preview(r)
          return
        }
        preview(undefined)
        rename(false)
        focus('')
        filter(after)
        report('已统一 ' + r.changed + ' 条关系。')
        refresh(n => n + 1)
        return
      }
      preview(undefined)
      if (node) focus(node.name)
      if (draft) focus(draft.subject)
      report(
        op === 'import'
          ? '读入 ' + r.entities + ' 个实体，新增 ' + r.added + ' 条关系，跳过 ' + r.duplicate + ' 条重复记录。'
          : r.duplicate
            ? '此关系已存在。'
            : '已保存',
      )
      edit(undefined)
      describe(undefined)
      expire('')
      skip(0)
      refresh(n => n + 1)
    } finally {
      wait(false)
    }
  }
  function replace(row: Fact) {
    edit({
      ...blank,
      id: row.id,
      subject: row.subject,
      predicate: row.predicate,
      object: row.object,
      confidence: row.confidence,
      source: row.source,
    })
    describe(undefined)
    expire('')
  }
  const matches = page?.matches ?? 0
  return (
    <div className="memoryModule">
      <div className="memoryBar">
        <span>
          {page &&
            page.entities +
              ' 个实体 · ' +
              page.active +
              ' 条生效 · ' +
              page.future +
              ' 条待生效 · 共 ' +
              page.total +
              ' 条关系'}
        </span>
        <button className="secondary" disabled={busy || !!draft || !!node} onClick={() => save('import', {})}>
          <FileUp />
          导入图谱
        </button>
        <button
          className="secondary"
          disabled={!!draft || !!node}
          onClick={() => describe({ ...emptyEntity, name: entity })}
        >
          新建实体
        </button>
        <button className="primary" disabled={!!draft || !!node} onClick={() => edit({ ...blank, subject: entity })}>
          <Plus />
          添加关系
        </button>
      </div>
      {!!page?.total && !node && !draft && (
        <button
          className="memoryExpire"
          onClick={() => {
            rename(!normalize)
            preview(undefined)
          }}
        >
          批量统一关系名称
        </button>
      )}
      {normalize && !node && !draft && (
        <form
          className="form"
          onSubmit={e => {
            e.preventDefault()
            void save('normalize', { before, after, ids: plan?.ids })
          }}
        >
          <div className="mpGrid">
            <label>
              原关系
              <select
                required
                value={before}
                onChange={e => {
                  oldName(e.target.value)
                  preview(undefined)
                }}
              >
                <option value="">选择关系</option>
                {page?.predicates.map(p => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            <label>
              统一为
              <input
                required
                list="mpPredicates"
                maxLength={256}
                value={after}
                onChange={e => {
                  newName(e.target.value)
                  preview(undefined)
                }}
              />
            </label>
          </div>
          {plan && (
            <div className="mpSamples">
              {plan.examples.map(([a, b], i) => (
                <div key={i}>
                  {a} → {after} → {b}
                </div>
              ))}
              <p>当前范围共 {plan.ids.length} 条生效且未设结束时间的关系。原名称保留在时间线中。</p>
            </div>
          )}
          <div className="memoryBar">
            <button type="button" onClick={() => rename(false)}>
              取消
            </button>
            <button className="primary" disabled={busy || (!!plan && !plan.ids.length)}>
              {plan ? '确认统一' : '预览变更'}
            </button>
          </div>
        </form>
      )}
      {node && (
        <form
          className="form"
          onSubmit={e => {
            e.preventDefault()
            void save('entity', node)
          }}
        >
          <div className="mpGrid">
            <label>
              实体名称
              <input
                required
                maxLength={256}
                value={node.name}
                onChange={e => describe({ ...node, name: e.target.value })}
              />
            </label>
            <label>
              实体类型
              <input maxLength={100} value={node.type} onChange={e => describe({ ...node, type: e.target.value })} />
            </label>
          </div>
          <label>
            属性 · JSON 对象
            <textarea
              value={node.properties}
              maxLength={32000}
              onChange={e => describe({ ...node, properties: e.target.value })}
            />
          </label>
          <div className="memoryBar">
            <span>同名实体合并属性，填 null 可移除对应属性。</span>
            <button type="button" onClick={() => describe(undefined)}>
              取消
            </button>
            <button className="primary" disabled={busy}>
              保存实体
            </button>
          </div>
        </form>
      )}
      {draft && (
        <form
          className="form"
          onSubmit={e => {
            e.preventDefault()
            const data = { ...draft, validFrom: instant(draft.from), validTo: instant(draft.to) }
            void save(
              draft.id ? 'end' : 'add',
              draft.id ? { id: draft.id, at: data.validFrom, replacement: data } : data,
            )
          }}
        >
          <h3>{draft.id ? '替换关系并保留历史' : '建立关系'}</h3>
          {draft.drawer && source && <p className="mpSnippet">{source.content.slice(0, 400)}</p>}
          <div className="mpGrid">
            <label>
              主体
              <input
                required
                list="mpEntities"
                disabled={!!draft.id}
                maxLength={256}
                value={draft.subject}
                onChange={e => edit({ ...draft, subject: e.target.value })}
              />
            </label>
            <label>
              关系
              <input
                required
                list="mpPredicates"
                maxLength={256}
                value={draft.predicate}
                onChange={e => edit({ ...draft, predicate: e.target.value })}
              />
            </label>
            <label>
              对象
              <input
                required
                list="mpEntities"
                maxLength={256}
                value={draft.object}
                onChange={e => edit({ ...draft, object: e.target.value })}
              />
            </label>
            <label>
              置信度
              <input
                type="number"
                required
                min="0"
                max="1"
                step="any"
                value={draft.confidence}
                onChange={e => edit({ ...draft, confidence: Number(e.target.value) })}
              />
            </label>
            <label>
              {draft.id ? '替换时间 · 默认现在' : '开始时间 · 可选'}
              <input
                type="datetime-local"
                value={draft.from}
                onChange={e => edit({ ...draft, from: e.target.value })}
              />
            </label>
            {!draft.id && (
              <label>
                结束时间 · 可选
                <input type="datetime-local" value={draft.to} onChange={e => edit({ ...draft, to: e.target.value })} />
              </label>
            )}
          </div>
          <label>
            来源
            <input maxLength={2000} value={draft.source} onChange={e => edit({ ...draft, source: e.target.value })} />
          </label>
          <div className="memoryBar">
            <span>按本机时间生效，结束时刻起停止引用。</span>
            <button type="button" onClick={() => edit(undefined)}>
              取消
            </button>
            <button disabled={busy} className="primary">
              保存关系
            </button>
          </div>
        </form>
      )}
      <div role="status">{notice}</div>
      <div className="form mpFilter">
        <div className="memoryBar">
          <input
            aria-label="查询实体"
            maxLength={256}
            value={entity}
            placeholder="输入实体，留空查看全部"
            list="mpEntities"
            onChange={e => {
              search(e.target.value)
              reset()
            }}
          />
          <select
            aria-label="关系方向"
            value={direction}
            onChange={e => {
              direct(e.target.value)
              reset()
            }}
          >
            <option value="both">双向</option>
            <option value="out">出向</option>
            <option value="in">入向</option>
          </select>
          <input
            aria-label="指定关系"
            list="mpPredicates"
            maxLength={256}
            value={predicate}
            placeholder="全部关系"
            onChange={e => {
              filter(e.target.value)
              reset()
            }}
          />
        </div>
        <datalist id="mpEntities">
          {page?.candidates.map(c => (
            <option key={c.name}>{c.name}</option>
          ))}
        </datalist>
        <datalist id="mpPredicates">
          {page?.predicates.map(p => (
            <option key={p}>{p}</option>
          ))}
        </datalist>
        <div className="memoryBar">
          <select
            aria-label="图谱视图"
            value={history ? 'history' : 'graph'}
            onChange={e => {
              timeline(e.target.value === 'history')
              reset()
            }}
          >
            <option value="graph">关系图</option>
            <option value="history">时间线</option>
          </select>
          {!history && (
            <>
              <input
                aria-label="查询时点"
                type="datetime-local"
                value={asOf}
                onChange={e => {
                  date(e.target.value)
                  reset()
                }}
              />
              <select
                disabled={!entity.trim()}
                aria-label="最大跳数"
                value={hops}
                onChange={e => {
                  depth(Number(e.target.value))
                  reset()
                }}
              >
                {Array.from({ length: 8 }, (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    {i + 1} 跳
                  </option>
                ))}
              </select>
              <input
                disabled={!entity.trim()}
                aria-label="路径终点"
                maxLength={256}
                value={target}
                placeholder="最短路径终点"
                onChange={e => {
                  goal(e.target.value)
                  reset()
                }}
              />
            </>
          )}
          <button
            onClick={() => {
              focus('')
              date('')
              depth(1)
              timeline(false)
            }}
          >
            重置
          </button>
        </div>
      </div>
      <div className="mpChips">
        {page?.candidates.slice(0, 8).map(n => (
          <button key={n.name} onClick={() => focus(n.name)} title={n.type}>
            {n.name}
          </button>
        ))}
      </div>
      {page?.candidates
        .slice(0, 1)
        .filter(n => n.name.toLowerCase() === entity.toLowerCase())
        .map(n => (
          <div className="memoryBar mpEntity" key={n.name}>
            <b>{n.name}</b>
            <span>
              {n.type === 'unknown' ? '未设类型' : n.type}
              {n.properties !== '{}' && ' · ' + n.properties}
            </span>
            <button disabled={!!draft} onClick={() => describe(n)}>
              编辑属性
            </button>
          </div>
        ))}
      {page && !matches && (
        <div className="emptyArchive">
          <Network />
          <h3>{page.total ? '没有符合条件的关系' : '还没有关系'}</h3>
          <p>添加主体、关系和对象，或导入上游的 SQLite 图谱。选择起点和终点可以查询最短路径。</p>
        </div>
      )}
      {!history && page && <Neighborhood rows={page.rows} entity={entity} focus={focus} />}
      {page?.rows.map(row => (
        <article key={row.id} className="mpFact">
          <div className="mpEdge">
            {page.distances[row.id] && <small>{page.distances[row.id]} 跳</small>}
            <button onClick={() => focus(row.subject)}>{row.subject}</button>
            <span>
              {row.predicate}
              <ArrowRight size={15} />
            </span>
            <button onClick={() => focus(row.object)}>{row.object}</button>
          </div>
          <div className="memoryBar">
            <span>
              {time(row.validFrom) || '不限开始'} → {time(row.validTo) || '未设结束'} · 置信度 {row.confidence}
            </span>
            {row.validTo == null && !draft && !node && (
              <>
                <button onClick={() => replace(row)}>替换</button>
                <button
                  onClick={() => {
                    expire(row.id)
                    when('')
                  }}
                >
                  结束关系
                </button>
              </>
            )}
          </div>
          <details>
            <summary>来源与记录时间</summary>
            <p>{[row.source, row.drawer, row.adapter, row.closet, time(row.extracted)].filter(Boolean).join(' · ')}</p>
          </details>
          {end === row.id && (
            <div className="memoryBar form mpEnd">
              <span>默认现在结束</span>
              <input aria-label="关系结束时间" type="datetime-local" value={at} onChange={e => when(e.target.value)} />
              <button onClick={() => expire('')}>取消</button>
              <button
                disabled={busy}
                className="secondary"
                onClick={() => save('end', { id: row.id, at: instant(at) })}
              >
                确认结束
              </button>
            </div>
          )}
        </article>
      ))}
      {matches > 30 && (
        <div className="memoryBar">
          <button disabled={!offset} onClick={() => skip(offset - 30)}>
            上一页
          </button>
          <span>
            {offset / 30 + 1} / {Math.ceil(matches / 30)}
          </span>
          <button disabled={offset + 30 >= matches} onClick={() => skip(offset + 30)}>
            下一页
          </button>
        </div>
      )}
    </div>
  )
}

// The list below remains the authoritative, paginated view. The map uses a
// bounded neighborhood so long labels and high-degree nodes stay navigable.
function Neighborhood({ rows, entity, focus }: { rows: Fact[]; entity: string; focus: (name: string) => void }) {
  const root =
    rows.flatMap(r => [r.subject, r.object]).find(name => name.toLowerCase() === entity.trim().toLowerCase()) ||
    rows[0]?.subject
  if (!root) return null
  const nodes = new Map([[root, 0]])
  for (let level = 0; level < 8; level++) {
    for (const r of rows) {
      if (nodes.size >= 12) break
      if (nodes.get(r.subject) === level && !nodes.has(r.object)) nodes.set(r.object, level + 1)
      if (nodes.get(r.object) === level && !nodes.has(r.subject)) nodes.set(r.subject, level + 1)
    }
  }
  if (nodes.size < 3) return null
  const layers = Array.from({ length: Math.max(...nodes.values()) + 1 }, (_, level) =>
    [...nodes.keys()].filter(name => nodes.get(name) === level),
  )
  const height = Math.max(150, Math.max(...layers.map(group => group.length)) * 60)
  const width = Math.max(480, 180 * (layers.length - 1) + 156)
  function point(name: string) {
    const col = nodes.get(name)!
    return {
      x: 78 + (col * (width - 156)) / (layers.length - 1),
      y: ((layers[col].indexOf(name) + 0.5) * height) / layers[col].length,
    }
  }
  const short = (s: string) => ([...s].length > 9 ? [...s].slice(0, 8).join('') + '…' : s)
  return (
    <div className="mpMap" aria-label="关联实体图">
      <svg width={width} height={height} role="img" aria-label={'围绕 ' + root + ' 的 ' + nodes.size + ' 个实体'}>
        <defs>
          <marker id="mpArrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0 0 L10 5 L0 10Z" fill="var(--blue)" />
          </marker>
        </defs>
        {rows
          .filter(r => nodes.has(r.subject) && nodes.has(r.object) && r.subject !== r.object)
          .map(r => {
            const a = point(r.subject),
              b = point(r.object)
            const x = Math.sign(b.x - a.x) * 56,
              y = x ? 0 : Math.sign(b.y - a.y) * 17
            return (
              <g key={r.id}>
                <title>{r.subject + ' → ' + r.predicate + ' → ' + r.object}</title>
                <line
                  x1={a.x + x}
                  y1={a.y + y}
                  x2={b.x - x}
                  y2={b.y - y}
                  stroke="var(--blue)"
                  strokeOpacity=".55"
                  markerEnd="url(#mpArrow)"
                />
                {x !== 0 && (
                  <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 5}>
                    {short(r.predicate)}
                  </text>
                )}
              </g>
            )
          })}
      </svg>
      {[...nodes.keys()].map(name => (
        <button
          key={name}
          title={name}
          aria-label={'查询实体 ' + name}
          style={{ left: point(name).x, top: point(name).y }}
          onClick={() => focus(name)}
        >
          {name}
        </button>
      ))}
    </div>
  )
}
