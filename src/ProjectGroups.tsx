import { useEffect, useRef, useState } from 'react'
import { GitBranch, X } from 'lucide-react'
import type { Project, ProjectGroup } from '../desktop/shared'
import './project-groups.css'

export function GroupDialog({ group, projects, scope, select, close }: {
  group?: ProjectGroup
  projects: Project[]
  scope?: string
  select: (id: string) => void
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, rename] = useState(group?.name ?? '')
  const [remove, confirm] = useState(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [rows, update] = useState(() => projects.filter(p => p.base).map(p => ({
      project: p.id, name: p.name, path: p.path, branch: p.workflow?.baseBranch || p.base,
      picked: group ? group.projects.includes(p.id) : scope === p.id,
    })))
  const selected = rows.filter(r => r.picked)
  const valid = selected.length >= 2 && selected.length <= 6 && name.trim()
  const title = group ? '编辑项目组' : '新建项目组'
  useEffect(() => { dialog.current?.showModal() }, [])
  function change(index: number, patch: Partial<typeof rows[number]>) {
    update(rows.map((r, i) => i === index ? { ...r, ...patch } : r))
  }
  async function submit() {
    if (busy || (!valid && !remove)) return
    wait(true)
    fail('')
    try {
      const data = { id: group?.id, revision: group?.revision }
      const result = await window.relay.call('projectGroup', { ...data, ...(remove ? { action: 'delete' }
          : { action: 'save', name, projects: selected.map(r => r.project) }) })
      select(remove ? '' : result)
      close()
    } catch (e: any) { fail(e.message.replace(/^.*?Error: /, '')) }
    finally { wait(false) }
  }
  return <dialog className="groupEditor" ref={dialog} aria-label={title}
    onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <form className="form" onSubmit={e => { e.preventDefault(); void submit() }}>
      <div className="row"><h2 className="spacer">{title}</h2>
        <button type="button" title="关闭" disabled={busy} onClick={close}><X size={17}/></button>
      </div>
      {remove ? <p>移除「{name}」的分组。所有项目、工作区和会话都会保留。</p> : <>
        <label>项目组名称
          <input type="text" autoFocus maxLength={48} value={name} placeholder="例如，商城前后端"
            onChange={e => rename(e.target.value)} required />
        </label>
        <span className="hint">选择 2 至 6 个 Git 仓库，在侧栏中一起查看。</span>
        <div className="groupMembers">
          {rows.map((r, i) => <section key={r.project}>
            <div className="row">
              <label className="inline spacer" title={r.path}>
                <input type="checkbox" checked={r.picked} disabled={busy || (!r.picked && selected.length >= 6)}
                  onChange={e => change(i, { picked: e.target.checked })}/>
                <strong>{r.name}</strong>
              </label>
              <span className="groupRef" title={r.branch}><GitBranch size={12} /> {r.branch}</span>
            </div>
            <span className="hint">{r.path}</span>
          </section>)}
          {rows.length < 2 && <p>需要至少两个已打开的 Git 仓库。</p>}
        </div>
      </>}
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row">
        {group && !remove && <button type="button" disabled={busy} onClick={() => confirm(true)}>删除项目组</button>}
        <span className="spacer"/>
        <button type="button" disabled={busy} onClick={() => remove ? confirm(false) : close()}>取消</button>
        <button type="submit" className="primary" disabled={busy || (!remove && !valid)}>
          {remove ? '确认删除分组' : '保存项目组'}
        </button>
      </div>
    </form>
  </dialog>
}
