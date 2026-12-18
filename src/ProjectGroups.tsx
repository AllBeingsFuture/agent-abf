import { useEffect, useRef, useState } from 'react'
import { GitBranch, X } from 'lucide-react'
import type { Agent, Project, ProjectGroup } from '../desktop/shared'
import './project-groups.css'

export function GroupDialog({ action, group, projects, scope, agents, select, close }: {
  action: 'new' | 'edit' | 'dispatch'
  group?: ProjectGroup
  projects: Project[]
  scope?: string
  agents: Agent[]
  select: (id: string) => void
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [request] = useState(() => crypto.randomUUID())
  const [name, rename] = useState(group?.name ?? '')
  const [remove, confirm] = useState(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [text, describe] = useState('')
  const [mode, grant] = useState('read-only')
  const dispatch = action === 'dispatch'
  const [rows, update] = useState(() => projects.filter(p =>
    p.base && (!dispatch || group?.projects.includes(p.id))).map(p => ({
      project: p.id, name: p.name, path: p.path, branch: p.workflow?.baseBranch || p.base,
      agent: p.workflow?.executor || 'codex', extra: '', picked: group ? group.projects.includes(p.id) : scope === p.id,
    })))
  const selected = rows.filter(r => r.picked)
  const valid = selected.length >= 2 && selected.length <= 6 && (dispatch ? text.trim() : name.trim())
  const usesCodex = selected.some(row => row.agent === 'codex')
  const title = dispatch ? '跨仓库分派 · ' + name : group ? '编辑项目组' : '新建项目组'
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
        : dispatch ? { action, request, text, mode,
          members: selected.map(({ project, branch, agent, extra }) => ({ project, branch, agent, extra })) }
          : { action: 'save', name, projects: selected.map(r => r.project) }) })
      select(remove ? '' : dispatch ? group!.id : result)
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
        {dispatch ? <label>共同需求
          <textarea autoFocus maxLength={24000} rows={3} value={text} placeholder="每个仓库的执行者都会收到这段需求"
            onChange={e => describe(e.target.value)} required />
        </label> : <label>项目组名称
          <input type="text" autoFocus maxLength={48} value={name} placeholder="例如，商城前后端"
            onChange={e => rename(e.target.value)} required />
        </label>}
        <span className="hint">{dispatch ? '分别指定执行者和补充要求，补充内容仅发给对应执行者。' :
          '从已打开的 Git 项目中选择 2 至 6 个仓库，一起查看进度或分派任务。'}</span>
        <div className="groupMembers">
          {rows.map((r, i) => <section key={r.project}>
            <div className="row">
              <label className="inline spacer" title={r.path}>
                <input type="checkbox" checked={r.picked} disabled={busy || (!r.picked && selected.length >= 6)}
                  onChange={e => change(i, { picked: e.target.checked })}/>
                <strong>{r.name}</strong>
              </label>
              <span className="groupRef" title={r.branch}><GitBranch size={12} /> {r.branch}</span>
              {dispatch && <select value={r.agent} aria-label={r.name + ' 执行者'} disabled={busy || !r.picked}
                onChange={e => change(i, { agent: e.target.value })}>
                {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>}
            </div>
            {dispatch && r.picked ? <input type="text" aria-label={r.name + ' 补充要求'} maxLength={4000}
              value={r.extra} placeholder="仅此仓库的补充要求（可选）" onChange={e => change(i, { extra: e.target.value })}/>
              : !dispatch && <span className="hint">{r.path}</span>}
          </section>)}
          {rows.length < 2 && <p>需要至少两个已打开的 Git 仓库。</p>}
        </div>
        {dispatch && <>
          {usesCodex && <label className="inline">Codex 执行权限
            <select value={mode} disabled={busy} onChange={e => grant(e.target.value)}>
              <option value="read-only">只读</option><option value="workspace-write">工作区访问</option>
            </select>
          </label>}
          <span className="hint">每个仓库从本地分支单独启动，沿用各自的规则和已启用的记忆，跳过初始化、自动测试和修复。其他 Agent 的权限由适配器控制。并行调用会消耗各自的额度。</span>
        </>}
      </>}
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row">
        {group && !dispatch && !remove && <button type="button" disabled={busy} onClick={() => confirm(true)}>删除项目组</button>}
        <span className="spacer"/>
        <button type="button" disabled={busy} onClick={() => remove ? confirm(false) : close()}>取消</button>
        <button type="submit" className="primary" disabled={busy || (!remove && !valid)}>
          {remove ? '确认删除分组' : dispatch ? '启动 ' + selected.length + ' 个任务' : '保存项目组'}
        </button>
      </div>
    </form>
  </dialog>
}
