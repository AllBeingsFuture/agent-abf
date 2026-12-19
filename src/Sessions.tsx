import { useState } from 'react'
import { Archive, ArchiveRestore, Trash2, X } from 'lucide-react'
import type { CleanupRow, State, Task } from '../desktop/shared'
import { phases } from '../desktop/shared'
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
      <span className="spacer">归档工作区 · {candidates.length}</span>
      {candidates.length > 50 && <>
        <button disabled={!start || busy} onClick={() => { page(start - 50); report(undefined) }}>上一批</button>
        <span>{start + 1}–{start + batch.length}</span>
        <button disabled={start + 50 >= candidates.length || busy} onClick={() => { page(start + 50); report(undefined) }}>下一批</button>
      </>}
      {rows && <button disabled={busy} onClick={() => report(undefined)}>收起</button>}
      {!!batch.length && <button className="secondary" disabled={busy}
        onClick={() => check('preview', batch.map(t => t.id))}>{busy ? '检查中…' : '清理预检'}</button>}
    </div>
    {rows && <>
      <div>仅移除选中的干净工作区，保留分支和会话。确认后会再次检查。</div>
      {rows.map(row => {
        const task = tasks.find(t => t.id === row.id)
        if (!task) return null
        const eligible = row.status === 'ready' && task.cwd
        return <label className="row" key={row.id}>
          <input type="checkbox" disabled={!eligible || busy} checked={selected.includes(row.id)}
            onChange={e => choose(e.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))}/>
          <span>AG-{task.seq} · {task.title}<small className={row.status}>
            {row.status === 'released' ? '已清理' : eligible ? '可清理 · ' + task.branch : row.reason || '工作区已变化'}
          </small></span>
        </label>
      })}
      {!!ready.length && <div className="row">
        <button disabled={busy} onClick={() => choose(selected.length === ready.length ? [] : ready)}>
          {selected.length === ready.length ? '取消全选' : '全选可清理项'}
        </button>
        <span className="spacer"/>
        <button className="secondary" disabled={busy || !selected.length}
          onClick={() => check('release', selected)}>清理选中项（{selected.length}）</button>
      </div>}
    </>}
  </div>
}

function ArchivedSession({ t, call, open }: Omit<Props, 'state'> & { t: Task }) {
  const [deleting, confirm] = useState(false)
  function run(action: string) {
    return call('session', { id: t.id, action, confirm: action === 'delete' ? t.id : undefined })
  }
  return <div className="sessionRow">
    <div className="row">
      <button className="sessionName" disabled={t.archived} onClick={async () => { if (await run('restore')) open({ ...t, folded: false }) }}>
        <strong title={t.title}>{t.title}</strong>
        <span>AG-{t.seq} · {phases[t.phase]} · {new Date(t.updated).toLocaleDateString()}</span>
      </button>
      <button title="取消归档" onClick={() => run('restore')}><ArchiveRestore size={16} />取消归档</button>
      {t.archived ? <button title="删除" onClick={() => confirm(true)}><Trash2 size={16} /></button>
        : <button title="结束会话并允许清理工作区" onClick={() => run('archive')}><Archive size={16} />完成归档</button>}
    </div>
    {deleting && <div className="row">
      <span className="spacer">永久删除本地会话和附件？工作目录及文件会保留。</span>
      <button onClick={() => confirm(false)}>取消</button>
      <button className="deleteSession" onClick={() => run('delete')}>确认删除</button>
    </div>}
  </div>
}

export function Sessions({ state, open, call, scope, close }: Props & { scope: string; close: () => void }) {
  const name = scope === 'chat' ? '独立聊天' : state.projects.find(p => p.id === scope)?.name
  const visible = state.tasks.filter(t => t.project === scope && (t.archived || t.folded)).sort(recentFirst)
  return <div className="page sessions">
    <div className="row">
      <h2 className="spacer">已归档会话 · {name}</h2>
      <button title="关闭" onClick={close}><X size={18} /></button>
    </div>
    <p className="hint">归档会话不会自动删除。完成归档后可删除记录。</p>
    <Cleanup tasks={visible} call={call}/>
    {visible.map(t => <ArchivedSession key={t.id} t={t} open={task => { close(); open(task) }} call={call} />)}
    {!visible.length && <div className="blank">暂无归档</div>}
  </div>
}
