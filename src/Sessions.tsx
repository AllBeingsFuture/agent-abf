import { ui, uiLabel, locale } from './i18n'
import { useState } from 'react'
import { Archive, ArchiveRestore, Check, Pencil, Pin, PinOff, Search, Trash2, X } from 'lucide-react'
import type { CleanupRow, State, Task } from '../desktop/shared'
import { phases } from '../desktop/shared'
import { HistoryImport } from './HistoryImport'
import './sessions.css'

export const recentFirst = (a: Task, b: Task) =>
  Number(!!b.pinned) - Number(!!a.pinned) || b.updated - a.updated

type Props = {
  state: State
  open: (task: Task) => void
  call: (op: string, data: unknown) => Promise<unknown>
}

function Cleanup({ tasks, call }: { tasks: Task[]; call: Props['call'] }) {
  const [rows, report] = useState<CleanupRow[]>()
  const [selected, choose] = useState<string[]>([])
  const [busy, wait] = useState(false)
  const [offset, page] = useState(0)
  const candidates = tasks.filter(t => t.cwd && t.branch)
  const start = offset < candidates.length ? offset : 0
  const batch = candidates.slice(start, start + 50)
  const ready = rows?.filter(r => r.status === 'ready').map(r => r.id) ?? []
  if (!candidates.length && !rows) return null
  async function check(action: 'release' | 'preview', ids: string[]) {
    if (busy || !ids.length) return
    wait(true)
    try {
      const result = await call('archiveWorkspaces', { action, ids }) as CleanupRow[] | null | false
      if (!result) return
      report(action === 'preview' ? result : rows?.map(r => result.find(v => v.id === r.id) ?? r))
      choose([])
    } finally { wait(false) }
  }
  return <div className="archiveCleanup">
    <div className="row">
      <span className="spacer">{ui('归档工作区 ·')} {candidates.length}</span>
      {candidates.length > 50 && <>
        <button disabled={!start || busy} onClick={() => { page(start - 50); report(undefined) }}>{ui('上一批')}</button>
        <span>{start + 1}–{start + batch.length}</span>
        <button disabled={start + 50 >= candidates.length || busy} onClick={() => { page(start + 50); report(undefined) }}>{ui('下一批')}</button>
      </>}
      {rows && <button disabled={busy} onClick={() => report(undefined)}>{ui('收起')}</button>}
      {!!batch.length && <button className="secondary" disabled={busy}
        onClick={() => check('preview', batch.map(t => t.id))}>{busy ? ui('检查中…') : ui('清理预检')}</button>}
    </div>
    {rows && <>
      <div>{ui('仅移除选中的干净工作区，保留分支和会话。确认后会再次检查。')}</div>
      {rows.map(row => {
        const task = tasks.find(t => t.id === row.id)
        if (!task) return null
        const eligible = row.status === 'ready' && task.cwd
        return <label className="row" key={row.id}>
          <input type="checkbox" disabled={!eligible || busy} checked={selected.includes(row.id)}
            onChange={e => choose(e.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))}/>
          <span>AG-{task.seq} · {task.title}<small className={row.status}>
            {row.status === 'released' ? ui('已清理') : eligible ? ui('可清理 · ') + task.branch : row.reason || ui('工作区已变化')}
          </small></span>
        </label>
      })}
      {!!ready.length && <div className="row">
        <button disabled={busy} onClick={() => choose(selected.length === ready.length ? [] : ready)}>
          {selected.length === ready.length ? ui('取消全选') : ui('全选可清理项')}
        </button>
        <span className="spacer"/>
        <button className="secondary" disabled={busy || !selected.length}
          onClick={() => check('release', selected)}>{ui('清理选中项（')}{selected.length}{ui('）')}</button>
      </div>}
    </>}
  </div>
}

function SessionRow({ t, name, open, call }: Omit<Props, 'state'> & { t: Task; name: string }) {
  const [edit, setEdit] = useState('')
  const [title, setTitle] = useState(t.title)
  async function run(action: string) {
    const ok = await call('session', { id: t.id, action, title, confirm: action === 'delete' ? t.id : undefined })
    if (ok) setEdit('')
  }
  return (
    <div className="sessionRow">
      {edit === 'rename' ? (
        <form className="row" onSubmit={e => { e.preventDefault(); void run('rename') }}>
          <input autoFocus aria-label={ui('会话名称')} maxLength={100} value={title}
            onChange={e => setTitle(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') setEdit('') }} />
          <button title={ui('保存')} disabled={!title.trim()}><Check size={16} /></button>
          <button type="button" title={ui('取消')} onClick={() => setEdit('')}><X size={16} /></button>
        </form>
      ) : (
        <div className="row">
          <button className="sessionName" disabled={t.archived || t.folded} onClick={() => open(t)}>
            <strong title={t.title}>{t.title}</strong>
            <span>{name} · AG-{t.seq} · {t.approvals[0]?.fields ? ui('等待回答') : uiLabel(phases[t.phase])} · {new Date(t.updated).toLocaleDateString(locale())}</span>
          </button>
          {t.folded && !t.archived ? (
            <button title={ui('取消归档')} onClick={() => run('restore')}><ArchiveRestore size={16} />{ui('取消归档')}</button>
          ) : t.archived ? <>
            <button title={ui('恢复')} onClick={() => run('restore')}><ArchiveRestore size={16} /></button>
            <button title={ui('删除')} onClick={() => setEdit('delete')}><Trash2 size={16} /></button>
          </> : <>
            <button title={t.pinned ? ui('取消置顶') : ui('置顶')} aria-pressed={!!t.pinned} onClick={() => run('pin')}>
              {t.pinned ? <PinOff size={16} /> : <Pin size={16} />}
            </button>
            <button title={ui('重命名')} onClick={() => { setTitle(t.title); setEdit('rename') }}><Pencil size={16} /></button>
            <button title={ui('归档')} onClick={() => run('archive')}><Archive size={16} /></button>
          </>}
        </div>
      )}
      {edit === 'delete' && (
        <div className="row">
          <span className="spacer">{ui('永久删除本地会话和附件？工作目录及文件会保留。')}</span>
          <button onClick={() => setEdit('')}>{ui('取消')}</button>
          <button className="deleteSession" onClick={() => run('delete')}>{ui('确认删除')}</button>
        </div>
      )}
    </div>
  )
}

export function Sessions({ state, open, call, scope, close }: Props & { scope?: string; close?: () => void }) {
  const [query, setQuery] = useState('')
  const [archived, setArchived] = useState(!!scope)
  const names = new Map(state.projects.map(p => [p.id, p.name]))
  names.set('chat', ui('独立聊天'))
  const q = query.trim().toLowerCase()
  const visible = state.tasks.filter(t => (!scope || t.project === scope) && !!(t.archived || t.folded) === archived && (
    !q || [names.get(t.project), t.title, t.branch, 'AG-' + t.seq].join(' ').toLowerCase().includes(q)
      || t.messages.some(m => m.text.toLowerCase().includes(q))
  )).sort(recentFirst)
  return (
    <div className="page sessions">
      {scope ? <div className="row">
        <h2 className="spacer">{ui('已归档会话 ·')} {names.get(scope)}</h2>
        <button title={ui('关闭')} onClick={close}><X size={18} /></button>
      </div> : <div className="row"><h1 className="spacer">{ui('全部会话')}</h1>
        <HistoryImport state={state} open={open} />
      </div>}
      <div className="row">
        <label className="search">
          <Search size={15} />
          <input id={scope ? 'archiveSearch' : 'sessionSearch'} autoFocus type="search" placeholder={ui('搜索项目、标题或消息')}
            value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        {!scope && <button className="secondary" aria-pressed={archived} onClick={() => setArchived(!archived)}>
          <Archive size={15} />{archived ? ui('返回会话') : ui('已归档')}
        </button>}
      </div>
      {archived && <p className="hint">{ui('归档会话不会自动删除。取消归档会恢复所属项目。')}</p>}
      {archived && <Cleanup key={q} tasks={visible} call={call}/>}
      {visible.map(t => <SessionRow key={t.id} t={t} open={task => { close?.(); open(task) }} call={call}
        name={names.get(t.project) || t.project} />)}
      {!visible.length && <div className="blank">{q ? ui('没有找到匹配的会话') : archived ? ui('暂无归档') : ui('暂无会话')}</div>}
    </div>
  )
}
