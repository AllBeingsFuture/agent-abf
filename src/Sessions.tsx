import { isWindows, metaGap } from './platform'
import { useState } from 'react'
import { Archive, ArchiveRestore, Trash2, X } from 'lucide-react'
import type { CleanupRow, State, Task } from '../desktop/shared'
import { archiveDays, archiveExpiry, phases } from '../desktop/shared'
import './sessions.css'

export const recentFirst = (a: Task, b: Task) =>
  Number(!!b.pinned) - Number(!!a.pinned) || b.updated - a.updated
const expiryDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

type Props = {
  state: State
  open: (task: Task) => void
  call: (op: string, data: unknown) => Promise<unknown>
}

function Cleanup({ tasks, call }: { tasks: Task[]; call: Props['call'] }) {
  const [rows, report] = useState<CleanupRow[]>()
  const [selection, choose] = useState<string[]>([])
  const [busy, wait] = useState(false)
  const [offset, page] = useState(0)
  const candidates = tasks.filter(t => t.cwd && t.branch)
  const start = offset < candidates.length ? offset : 0
  const batch = candidates.slice(start, start + 50)
  // A session can be restored or deleted while the preview is open.
  const visible = rows?.flatMap(row => {
    const task = tasks.find(t => t.id === row.id)
    return task ? [{ row, task, eligible: row.status === 'ready' && !!task.cwd && !!task.branch }] : []
  })
  const ready = visible?.filter(item => item.eligible).map(item => item.row.id) ?? []
  const selected = selection.filter(id => ready.includes(id))
  if (!candidates.length && !visible?.length) return null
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
      <span className="spacer">已归档会话的工作区{metaGap}{candidates.length}</span>
      {candidates.length > 50 && <>
        <button disabled={!start || busy} onClick={() => { page(start - 50); report(undefined) }}>上一批</button>
        <span>{start + 1}–{start + batch.length}</span>
        <button disabled={start + 50 >= candidates.length || busy} onClick={() => { page(start + 50); report(undefined) }}>下一批</button>
      </>}
      {rows && <button disabled={busy} onClick={() => report(undefined)}>收起</button>}
      {!!batch.length && <button className="secondary" disabled={busy}
        onClick={() => check('preview', batch.map(t => t.id))}>{busy ? '检查中…' : '清理预检'}</button>}
    </div>
    {visible && <>
      <div>仅移除选中的干净工作区，保留分支和会话。确认后会再次检查。</div>
      {visible.map(({ row, task, eligible }) => (
        <label className="row" key={row.id}>
          <input type="checkbox" disabled={!eligible || busy} checked={selected.includes(row.id)}
            onChange={e => choose(e.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))}/>
          <span>AG-{task.seq}{metaGap}{task.title}<small className={row.status}>
            {row.status === 'released' ? '已清理' : eligible ? (isWindows ? '可清理 ' : '可清理 · ') + task.branch : row.reason || '工作区已变化'}
          </small></span>
        </label>
      ))}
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

function ArchivedSession({ t, call, open, state, project }: Props & { t: Task; project?: string }) {
  const [deleting, confirm] = useState(false)
  const expiry = archiveExpiry(t, state.archiveRetention)
  function run(action: string) {
    return call('session', { id: t.id, action, confirm: action === 'delete' ? t.id : undefined })
  }
  return <div className="sessionRow">
    <div className="row">
      <button className="sessionName" title="取消归档并打开会话" onClick={async () => {
        if (await run('restore')) open({ ...t, archived: false, folded: false })
      }}>
        <strong title={t.title}>{t.title}</strong>
        {isWindows ? <span className="archiveMeta" title={'AG-' + t.seq}>
          {project && <span>{project}</span>}<span>AG-{t.seq}</span><span>{phases[t.phase]}</span>
          <time>{new Date(t.archivedAt ?? t.updated).toLocaleDateString()}</time>
        </span> : <span>{project && project + ' · '}AG-{t.seq} · {phases[t.phase]} · {new Date(t.archivedAt ?? t.updated).toLocaleDateString()}</span>}
        {expiry && <span>{expiry <= Date.now() ? '已到期，等待清理' : '预计删除于 ' + expiryDate.format(expiry)}</span>}
      </button>
      <button title="取消归档" onClick={() => run('restore')}><ArchiveRestore size={16} />取消归档</button>
      <button title="删除" onClick={() => confirm(true)}><Trash2 size={16} /></button>
    </div>
    {deleting && <div className="row">
      <span className="spacer">永久删除本地会话、附件和关联的压缩文件？{t.cwd && '工作目录及文件会保留。'}</span>
      <button onClick={() => confirm(false)}>取消</button>
      <button className="deleteSession" onClick={() => run('delete')}>确认删除</button>
    </div>}
  </div>
}

export function ArchiveSettings({ state, call, open }: Props) {
  const [scope, filter] = useState('')
  const [saving, save] = useState(false)
  const policy = state.archiveRetention
  const archived = state.tasks.filter(t => t.archived || t.folded)
  const projects = new Map(state.projects.map(p => [p.id, p.name]))
  projects.set('chat', '独立聊天')
  const scopes = [...new Set(archived.map(t => t.project))]
  const current = scopes.includes(scope) ? scope : ''
  const visible = archived.filter(t => !current || t.project === current)
    .sort((a, b) => (b.archivedAt ?? b.updated) - (a.archivedAt ?? a.updated))
  async function change(days: typeof archiveDays[number] | 0) {
    if (policy && days && days < policy.days) {
      const shorter = { ...policy, days }
      const due = archived.filter(t => (archiveExpiry(t, shorter) ?? Infinity) <= Date.now()).length
      if (due && !window.confirm('缩短时间后，' + due + ' 个已归档会话将立即到期，记录、附件和关联的压缩文件将永久删除。确定继续？')) return
    }
    save(true)
    try { await call('archiveRetention', { days }) }
    finally { save(false) }
  }
  return <>
    <div className="settingRow">
      <div>
        <h3>自动删除</h3>
        <p id="retentionHint">{policy ? '归档满 ' + policy.days + ' 天后，自动删除本地会话记录、附件和关联的压缩文件。取消归档可停止计时。'
          : '开启后，已有归档从开启时计时，到期将永久删除本地会话记录、附件和关联的压缩文件。'}
          工作区文件和 Git 分支会保留。</p>
      </div>
      <select aria-label="自动删除已归档的会话" aria-describedby="retentionHint" disabled={saving}
        value={policy?.days ?? 0} onChange={e => change(archiveDays.find(d => d === Number(e.target.value)) ?? 0)}>
        <option value="0">永久保留</option>
        {archiveDays.map(days => <option key={days} value={days}>{days} 天后删除</option>)}
      </select>
    </div>
    <div className="row archiveHeading">
      <h2>会话记录</h2><span className="mini">{visible.length}</span><span className="spacer" />
      {!!scopes.length && <select aria-label="筛选归档会话" value={current} onChange={e => filter(e.target.value)}>
        <option value="">全部来源</option>
        {scopes.map(id => <option key={id} value={id}>{projects.get(id)}</option>)}
      </select>}
    </div>
    {visible.map(t => <ArchivedSession key={t.id} state={state} t={t} project={projects.get(t.project)} call={call} open={open} />)}
    {current && current !== 'chat' && <Cleanup key={current} tasks={visible} call={call} />}
    {!visible.length && <div className="emptyArchive"><Archive size={28} /><h3>暂无归档会话</h3>
      {!isWindows && <p>归档的项目会话和独立聊天会显示在这里。</p>}</div>}
  </>
}

function ArchiveSession({ tasks, call }: { tasks: Task[]; call: Props['call'] }) {
  const [id, select] = useState('')
  const [busy, setBusy] = useState(false)
  const active = tasks.filter(t => !t.archived && !t.folded).sort(recentFirst)
  if (!active.length) return null
  const selected = active.find(t => t.id === id)
  const group = selected && active.some(t => t.parent === id || t.teamRoot === id)
  async function archive() {
    if (!selected || busy) return
    setBusy(true)
    try {
      if (await call('session', { id: selected.id, action: 'archive' })) select('')
    } finally { setBusy(false) }
  }
  return <>
    <div className="row">
      <select className="spacer" aria-label="选择要归档的会话" value={selected?.id ?? ''} disabled={busy}
        onChange={e => select(e.target.value)}>
        <option value="" disabled>选择要归档的会话</option>
        {active.map(t => <option key={t.id} value={t.id}>AG-{t.seq}{metaGap}{t.title}</option>)}
      </select>
      <button className="secondary" disabled={!selected || busy} onClick={archive}>
        <Archive />{group ? '归档整组会话' : '归档会话'}
      </button>
    </div>
    {selected && <p>{group ? '将同时归档其子会话。' : ''}归档会停止会话中正在执行的任务。</p>}
  </>
}

export function Sessions({ state, open, call, scope, close }: Props & { scope: string; close: () => void }) {
  const name = scope === 'chat' ? '独立聊天' : state.projects.find(p => p.id === scope)?.name
  const tasks = state.tasks.filter(t => t.project === scope)
  const visible = tasks.filter(t => t.archived || t.folded).sort(recentFirst)
  return <div className="page sessions">
    <div className="row">
      <h2 className="spacer" id="sessionArchiveTitle">{scope === 'chat' ? '已归档会话' : '会话归档'}{metaGap}{name}</h2>
      <button title="关闭" onClick={close}><X size={18} /></button>
    </div>
    {scope !== 'chat' && <ArchiveSession tasks={tasks} call={call} />}
    {(!isWindows || state.archiveRetention) && <p className="hint">{state.archiveRetention ? '归档满 ' + state.archiveRetention.days + ' 天后自动删除记录、附件和关联的压缩文件，取消归档可停止计时。'
      : '当前永久保留，可在设置中开启自动删除。'}{!isWindows && '点击会话名称可取消归档并打开。'}</p>}
    {visible.map(t => <ArchivedSession key={t.id} state={state} t={t} open={task => { close(); open(task) }} call={call} />)}
    {!visible.length && <div className="blank">暂无归档</div>}
    <Cleanup tasks={visible} call={call}/>
  </div>
}
