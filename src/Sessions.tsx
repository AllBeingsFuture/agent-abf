import { useState } from 'react'
import { Archive, ArchiveRestore, Check, Pencil, Pin, PinOff, Search, Trash2, X } from 'lucide-react'
import type { State, Task } from '../desktop/shared'
import { phases } from '../desktop/shared'
import './sessions.css'

export const recentFirst = (a: Task, b: Task) =>
  Number(!!b.pinned) - Number(!!a.pinned) || b.updated - a.updated

type Props = {
  state: State
  open: (task: Task) => void
  call: (op: string, data: unknown) => Promise<unknown>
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
          <input autoFocus aria-label="会话名称" maxLength={100} value={title}
            onChange={e => setTitle(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') setEdit('') }} />
          <button title="保存" disabled={!title.trim()}><Check size={16} /></button>
          <button type="button" title="取消" onClick={() => setEdit('')}><X size={16} /></button>
        </form>
      ) : (
        <div className="row">
          <button className="sessionName" disabled={t.archived} onClick={() => open(t)}>
            <strong title={t.title}>{t.title}</strong>
            <span>{name} · AG-{t.seq} · {phases[t.phase]} · {new Date(t.updated).toLocaleDateString()}</span>
          </button>
          {t.archived ? <>
            <button title="恢复" onClick={() => run('restore')}><ArchiveRestore size={16} /></button>
            <button title="删除" onClick={() => setEdit('delete')}><Trash2 size={16} /></button>
          </> : <>
            <button title={t.pinned ? '取消置顶' : '置顶'} aria-pressed={!!t.pinned} onClick={() => run('pin')}>
              {t.pinned ? <PinOff size={16} /> : <Pin size={16} />}
            </button>
            <button title="重命名" onClick={() => { setTitle(t.title); setEdit('rename') }}><Pencil size={16} /></button>
            <button title="归档" onClick={() => run('archive')}><Archive size={16} /></button>
          </>}
        </div>
      )}
      {edit === 'delete' && (
        <div className="row">
          <span className="spacer">永久删除本地会话和附件？工作目录及文件会保留。</span>
          <button onClick={() => setEdit('')}>取消</button>
          <button className="deleteSession" onClick={() => run('delete')}>确认删除</button>
        </div>
      )}
    </div>
  )
}

export function Sessions({ state, open, call }: Props) {
  const [query, setQuery] = useState('')
  const [archived, setArchived] = useState(false)
  const names = new Map(state.projects.map(p => [p.id, p.name]))
  names.set('chat', '独立聊天')
  const q = query.trim().toLowerCase()
  const visible = state.tasks.filter(t => !!t.archived === archived && (
    !q || [names.get(t.project), t.title, t.branch, 'AG-' + t.seq].join(' ').toLowerCase().includes(q)
      || t.messages.some(m => m.text.toLowerCase().includes(q))
  )).sort(recentFirst)
  return (
    <div className="page sessions">
      <h1>全部会话</h1>
      <div className="row">
        <label className="search">
          <Search size={15} />
          <input id="sessionSearch" autoFocus type="search" placeholder="搜索项目、标题或消息"
            value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        <button className="secondary" aria-pressed={archived} onClick={() => setArchived(!archived)}>
          <Archive size={15} />{archived ? '返回会话' : '已归档'}
        </button>
      </div>
      {visible.map(t => <SessionRow key={t.id} t={t} open={open} call={call}
        name={names.get(t.project) || t.project} />)}
      {!visible.length && <div className="blank">{q ? '没有找到匹配的会话' : archived ? '暂无归档' : '暂无会话'}</div>}
    </div>
  )
}
