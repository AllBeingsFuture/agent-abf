import { useEffect, useRef, useState } from 'react'
import { Brain, FileUp, Link2, Pencil, Plus, Search, Trash2, X } from 'lucide-react'
import { memoryScope, type MemoryEntry, type MemoryPage, type MemoryScope, type Project, type State } from '../desktop/shared'
import { MemoryGraph } from './MemoryGraph'
import { MemoryMining } from './MemoryMining'
import { MemoryTeam } from './MemoryTeam'
import { composing, isWindows, metaGap } from './platform'
import './memory.css'
import './windows-memory.css'

type Props = {
  onTask: (project: string, text: string) => void
  state: State
  project?: Project
  call: (op: string, data?: any) => Promise<any>
}
type Draft = Pick<MemoryEntry, 'wing' | 'room' | 'kind' | 'content'> & { id?: string; source?: string }
type Related = MemoryEntry & MemoryPage['links'][number]
const panels = { library: '记忆库', graph: '知识图谱', mine: '批量挖掘', team: '分布式协作' }
type Panel = keyof typeof panels
const kinds = { note: '笔记', fact: '事实', diary: '日记', checkpoint: '会话记录', file: '文档' }

export const memoryLabels = { global: '全局记忆', project: '项目记忆', chat: '独立聊天记忆' }
export function memoryReceipt(scope: MemoryScope, duplicate: boolean) {
  return duplicate ? memoryLabels[scope] + '中已有这条内容' : '已保存至' + memoryLabels[scope]
}

export function MemPalacePreferences({ state, project, call, onTask }: Props) {
  const { enabled, autoSave } = state.memPalace ?? { enabled: true, autoSave: false }
  const [panel, view] = useState<Panel>('library')
  const [target, bind] = useState(project?.id || 'chat')
  const [source, attach] = useState<MemoryEntry>()
  function open(next: Panel, row?: MemoryEntry) {
    if (isWindows) { select([]); confirm(false); name(''); report('') }
    if (row) bind(row.wing)
    else if (panel === 'library' && wing) bind(wing)
    if (next === 'library') refresh(n => n + 1)
    attach(row)
    view(next)
  }
  const [page, setPage] = useState<MemoryPage>()
  const [query, search] = useState('')
  const [wing, scope] = useState('')
  const [room, category] = useState('')
  const [offset, skip] = useState(0)
  const [revision, refresh] = useState(0)
  const [draft, edit] = useState<Draft>()
  const [selected, select] = useState<string[]>([])
  const [related, showLinks] = useState<Related[]>([])
  const [opened, expand] = useState('')
  const [label, name] = useState('')
  const [deleting, confirm] = useState(false)
  const [busy, wait] = useState(false)
  const [notice, report] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const scopes = [{ id: 'global', name: '跨项目共享' }, { id: 'chat', name: '独立聊天' }, ...state.projects]
  const options = scopes.map(p => (
    <option value={p.id} key={p.id}>
      {p.name}
    </option>
  ))
  const action = (action: string, data = {}) => call('memPalace', { ...data, action })
  const reset = () => {
    if (isWindows) { select([]); name('') }
    skip(0)
    expand('')
    confirm(false)
    report('')
  }
  const newDraft = (content = '', source?: string): Draft => ({
    content,
    source,
    wing: wing || project?.id || 'chat',
    room: room || (source ? 'docs' : 'general'),
    kind: source ? 'file' : 'note',
  })

  useEffect(() => {
    let alive = true
    const timer = setTimeout(
      async () => {
        const result = await call('memPalace', { action: 'list', query, wing, room, offset })
        if (alive && result) setPage(result)
      },
      query ? 200 : 0,
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [call, query, wing, room, offset, revision])
  useEffect(() => {
    let alive = true
    showLinks([])
    if (opened)
      void call('memPalace', { action: 'related', id: opened }).then(r => {
        if (alive && r) showLinks(r)
      })
    return () => {
      alive = false
    }
  }, [call, opened, revision])

  async function mutate(op: string, data: object) {
    wait(true)
    try {
      const result = await action(op, data)
      if (!result) return
      reset()
      report(op === 'save' && draft ? memoryReceipt(memoryScope(draft.wing), result.duplicate) : '')
      if (op === 'save' && draft) {
        scope(draft.wing)
        category('')
        search('')
      }
      select([])
      name('')
      edit(undefined)
      refresh(v => v + 1)
    } finally {
      wait(false)
    }
  }

  return (
    <>
      <div className="settingRow">
        <div>
          <h3>启用本地记忆</h3>
          {isWindows ? <p>{enabled
            ? '“记住：”保存为全局记忆。“项目记住：”或消息旁的保存按钮只存到当前项目；在独立聊天中使用时，仅在独立聊天之间共享。'
            : '已暂停引用和共享连接，原有记忆仍保存在本机'}</p> : <>
            <p>发送“记住：…”保存到全局记忆，所有项目和独立聊天都可引用。个人偏好可用这个口令。</p>
            <p>发送“项目记住：…”或点击消息旁的保存按钮，只存到当前项目。在独立聊天中使用时，只在独立聊天之间共享。</p>
            <p>abf 优先将当前范围的相关记忆提供给模型，再补充全局记忆。向量检索在本机运行，关闭后保留数据。</p>
          </>}
        </div>
        <input
          type="checkbox"
          role="switch"
          aria-label="启用本地记忆"
          checked={enabled}
          onChange={e => action('settings', { enabled: e.target.checked, autoSave })}
        />
      </div>
      <div className="settingRow">
        <div>
          <h3>自动保存问答</h3>
          <p>{isWindows ? '按项目或独立聊天保存提问和最终回复，可能含隐私。删除会话后记忆仍保留'
            : '按当前项目或独立聊天分别保存用户消息和最终回复，可能包含敏感信息。不会保存工具输出。删除会话不会删除已存记忆。'}</p>
        </div>
        <input
          type="checkbox"
          role="switch"
          aria-label="自动保存问答"
          disabled={!enabled}
          checked={autoSave}
          onChange={e => action('settings', { enabled, autoSave: e.target.checked })}
        />
      </div>
      <section className="memoryLibrary" onKeyDown={e => {
        if (!isWindows || panel !== 'library' || e.key !== 'Escape' || e.defaultPrevented || composing(e.nativeEvent)) return
        if (draft || deleting || selected.length || query) {
          e.preventDefault()
          if (draft) return
          if (deleting) confirm(false)
          else if (selected.length) select([])
          else { search(''); reset() }
        }
      }}>
        <div className="memoryBar mpTabs">
          {(Object.keys(panels) as Panel[]).map(key => (
            <button key={key} aria-pressed={panel === key} disabled={!!draft} onClick={() => open(key)}>
              {panels[key]}
            </button>
          ))}
          {panel !== 'library' && (
            <select
              aria-label="记忆操作范围"
              value={target}
              onChange={e => {
                attach(undefined)
                bind(e.target.value)
              }}
            >
              {options}
            </select>
          )}
        </div>
        {panel === 'graph' && <MemoryGraph key={target} wing={target} call={call} source={source} />}
        {panel === 'mine' && (
          <MemoryMining key={target} wing={target} call={call} changed={() => refresh(v => v + 1)} />
        )}
        {panel === 'team' && (
          <MemoryTeam
            onTask={onTask}
            key={target}
            wing={target}
            enabled={enabled}
            call={call}
            source={source}
            clear={() => attach(undefined)}
          />
        )}
        {panel === 'library' && (
          <>
            <div className="memoryBar">
              <h3>记忆库</h3>
              <span>{page && page.total + ' 条' + metaGap + page.indexed + ' 条已向量化'}</span>
              <button className="secondary" disabled={!!draft} onClick={() => file.current?.click()}>
                <FileUp />
                导入文本
              </button>
              <input
                type="file"
                hidden
                ref={file}
                accept=".txt,.md,.json,.csv,.log"
                onChange={async e => {
                  const item = e.target.files?.[0]
                  e.target.value = ''
                  if (!item) return
                  if (item.size > 128000) return report('文件过大，请选择不超过 32,000 字符的文本。')
                  try {
                    const body = await item.text()
                    if (body.length > 32000 || body.includes('\0')) return report('请选择不超过 32,000 字符的纯文本。')
                    report('')
                    edit(newDraft(body, item.name))
                  } catch {
                    report('无法读取文件。')
                  }
                }}
              />
              <button
                className="primary"
                disabled={!!draft}
                onClick={() => {
                  report('')
                  edit(newDraft())
                }}
              >
                <Plus />
                新建记忆
              </button>
            </div>
            {draft && (
              <form
                className="form"
                onSubmit={e => {
                  e.preventDefault()
                  void mutate('save', draft)
                }}
              >
                <div className="memoryBar">
                  <select
                    aria-label="保存范围"
                    value={draft.wing}
                    onChange={e => edit({ ...draft, wing: e.target.value })}
                  >
                    {options}
                  </select>
                  <input
                    aria-label="分类"
                    required
                    maxLength={100}
                    placeholder="分类"
                    value={draft.room}
                    onChange={e => edit({ ...draft, room: e.target.value })}
                  />
                  <select
                    aria-label="类型"
                    value={draft.kind}
                    onChange={e => edit({ ...draft, kind: e.target.value as Draft['kind'] })}
                  >
                    {Object.entries(kinds).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                {draft.kind === 'fact' && <span>修改事实会保留旧版本，并停止自动引用旧内容。</span>}
                <textarea
                  autoFocus
                  aria-label="记忆内容"
                  placeholder="输入要保留的原文"
                  maxLength={32000}
                  value={draft.content}
                  onChange={e => edit({ ...draft, content: e.target.value })}
                />
                <div className="memoryBar">
                  <span>
                    {draft.source && draft.source + metaGap}
                    {draft.content.length} / 32000
                  </span>
                  <button type="button" disabled={busy} onClick={() => edit(undefined)}>
                    取消
                  </button>
                  <button className="primary" disabled={busy || !draft.content.trim() || !draft.room.trim()}>
                    保存
                  </button>
                </div>
              </form>
            )}
            <div className="memoryBar">
              <label className="search">
                <Search size={15} />
                <input
                  aria-label="搜索记忆"
                  maxLength={1000}
                  placeholder="关键词或语义搜索"
                  value={query}
                  onChange={e => {
                    search(e.target.value)
                    reset()
                  }}
                />
              </label>
              <select
                aria-label="项目范围"
                value={wing}
                onChange={e => {
                  scope(e.target.value)
                  category('')
                  reset()
                }}
              >
                <option value="">全部范围</option>
                {options}
              </select>
              <select
                aria-label="筛选分类"
                value={room}
                onChange={e => {
                  category(e.target.value)
                  reset()
                }}
              >
                <option value="">全部分类</option>
                {page?.rooms.map(r => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </div>
            <div role="status">
              {notice ||
                (query && page ? page.matches + ' 条匹配' + metaGap + (page.semantic ? '混合检索' : '关键词检索') : '')}
            </div>
            {selected.length > 0 && (
              <div className="memoryBar memorySelect">
                <span>已选 {selected.length} 条</span>
                {selected.length === 2 && !deleting && (
                  <>
                    <input
                      value={label}
                      aria-label="关系"
                      placeholder="描述两条记忆的关系"
                      maxLength={80}
                      onChange={e => name(e.target.value)}
                    />
                    <button
                      disabled={!label.trim() || busy}
                      onClick={() => mutate('link', { a: selected[0], b: selected[1], label })}
                    >
                      <Link2 />
                      关联
                    </button>
                  </>
                )}
                <button
                  className="memoryRemove"
                  disabled={busy}
                  onClick={() => (deleting ? mutate('remove', { ids: selected }) : confirm(true))}
                >
                  <Trash2 />
                  {deleting ? '确认永久删除' : '删除'}
                </button>
                <button
                  onClick={() => {
                    select([])
                    confirm(false)
                  }}
                >
                  取消
                </button>
              </div>
            )}
            {page && !page.rows.length && (
              <div className="emptyArchive">
                <Brain />
                <h3>{page.total ? '没有匹配的记忆' : '还没有记忆'}</h3>
                <p>新建笔记、导入文本或从对话中保存。选中两条记忆可以建立关联。</p>
              </div>
            )}
            {page?.rows.map(row => (
              <article key={row.id}>
                <div className="memoryBar">
                  <input
                    type="checkbox"
                    aria-label={'选择记忆 ' + row.content.slice(0, 20)}
                    checked={selected.includes(row.id)}
                    onChange={e => {
                      confirm(false)
                      select(e.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))
                    }}
                  />
                  <span>
                    {scopes.find(s => s.id === row.wing)?.name || '已移除项目'}{metaGap}{row.room}{metaGap}{kinds[row.kind]}{metaGap}
                    {new Date(row.updated).toLocaleDateString()}
                    {row.ended ? metaGap + '已失效' : ''}
                    {row.source && metaGap + row.source}
                  </span>
                  {page.links.some(l => l.a === row.id || l.b === row.id) && <Link2 size={14} />}
                  <button title="编辑记忆" disabled={!!draft || !!row.ended} onClick={() => edit(row)}>
                    <Pencil />
                  </button>
                </div>
                <button
                  className="memoryContent"
                  aria-expanded={opened === row.id}
                  onClick={() => expand(opened === row.id ? '' : row.id)}
                >
                  {row.content}
                </button>
                {opened === row.id && (
                  <>
                    {related.map(link => (
                      <div className="memoryBar memoryRelation" key={link.a + link.b}>
                        <strong>
                          {link.label === 'superseded by' ? (link.a === row.id ? '更新为' : '旧版本') : link.label}
                        </strong>
                        <span>{link.content}</span>
                        <button title="取消关联" onClick={() => mutate('unlink', { a: link.a, b: link.b })}>
                          <X />
                        </button>
                      </div>
                    ))}
                    {!row.ended && (
                      <div className="memoryBar">
                        <button className="memoryExpire" onClick={() => open('graph', row)}>
                          建立图谱关系
                        </button>
                        {enabled && (
                          <button className="memoryExpire" onClick={() => open('team', row)}>
                            分享快照…
                          </button>
                        )}
                        <button className="memoryExpire" onClick={() => mutate('expire', { id: row.id })}>
                          标为失效，停止自动引用
                        </button>
                      </div>
                    )}
                  </>
                )}
              </article>
            ))}
            {page && (offset > 0 || page.matches > 30) && (
              <div className="memoryBar">
                <button disabled={!offset} onClick={() => skip(offset - 30)}>
                  上一页
                </button>
                <span>
                  {offset / 30 + 1} / {Math.ceil(page.matches / 30)}
                </span>
                <button disabled={offset + 30 >= page.matches} onClick={() => skip(offset + 30)}>
                  下一页
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </>
  )
}
