import { useEffect, useState } from 'react'
import { GitBranch, RefreshCw } from 'lucide-react'
import type { Project, Workflow } from '../desktop/shared'
import './workflow.css'

type Options = { workflow: Workflow; update: (change: Workflow) => void }
type Branch = { name: string; head: string; current: boolean }

export function BranchPicker({ project, workflow, update }: Options & { project: Project }) {
  const [branches, set] = useState<Branch[]>()
  const [refresh, reload] = useState(0)
  const [error, fail] = useState(false)
  const branch = workflow.baseBranch || project.base
  useEffect(() => {
    let active = true
    fail(false)
    set(undefined)
    void window.relay.call<Branch[]>('localBranches', { project: project.id }).then(
      result => { if (active) set(result) }, () => { if (active) fail(true) })
    return () => { active = false }
  }, [project.id, refresh])
  const selected = branches?.find(b => b.name === branch)
  return <div className="row startBranch">
    <GitBranch size={15} />
    <select aria-label="起始分支" value={branch} disabled={!branches} onChange={e =>
      update({ baseBranch: e.target.value === project.base ? '' : e.target.value })}>
      {!selected && <option value={branch}>{branch}</option>}
      {branches?.map(b => <option key={b.name} value={b.name}>
        {b.name}{b.current ? ' · 当前' : ''}{b.name === project.base ? ' · 初始' : ''}
      </option>)}
    </select>
    <button title="刷新本地分支" onClick={() => reload(n => n + 1)}><RefreshCw size={13} /></button>
    <span>{error ? '无法读取本地分支，请刷新' : !branches ? '读取本地分支…' : !selected ?
      '起始分支已不存在，请重新选择' : selected.head.slice(0, 8) + ' · 独立工作区，不含未提交改动'}</span>
  </div>
}
