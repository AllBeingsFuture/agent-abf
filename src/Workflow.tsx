import { useEffect, useState } from 'react'
import { GitBranch, RefreshCw } from 'lucide-react'
import type { Project, Task, Workflow } from '../desktop/shared'
import { isWindows, metaGap } from './platform'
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
        {b.name}{b.current ? metaGap + '当前' : ''}{b.name === project.base && (!isWindows || !b.current) ? metaGap + '初始' : ''}
      </option>)}
    </select>
    <button title="刷新本地分支" onClick={() => reload(n => n + 1)}><RefreshCw size={13} /></button>
    <span>{error ? '无法读取本地分支，请刷新' : !branches ? '读取本地分支…' : !selected ?
      '起始分支已不存在，请重新选择' : selected.head.slice(0, 8) + metaGap + (isWindows ? '不含未提交改动' : '独立工作区，不含未提交改动')}</span>
  </div>
}

const roles = [
  { key: 'rules', name: '通用', model: undefined, hint: '所有角色共享，例如使用中文汇报验证结果' },
  { key: 'plannerRules', name: '规划', model: 'plannerModel', hint: '例如先检查现有实现，再按模块分工' },
  { key: 'workerRules', name: '执行', model: 'model', hint: '例如新增功能时补充集成测试' },
] as const

export function RoleDefaults({ workflow, update, git }: Options & { git: boolean }) {
  const [index, select] = useState(0)
  const { key, name, model, hint } = roles[index]
  return <div className="roleDefaults">
    <div className="row roleNames">
      {roles.map((role, i) => <button key={role.key} aria-pressed={index === i} onClick={() => select(i)}>
        {role.name}{(workflow[role.key] || (role.model && workflow[role.model])) && <i />}
      </button>)}
    </div>
    <label>{name}规则（可选）
      <textarea maxLength={12000} placeholder={hint} value={workflow[key] ?? ''}
        onChange={e => update({ [key]: e.target.value })} />
    </label>
    {model && <label>{name}模型 ID（可选）
      <input type="text" maxLength={512} placeholder="使用该角色的默认模型" value={workflow[model] ?? ''}
        onChange={e => update({ [model]: e.target.value })}/>
    </label>}
    <span className="hint">自动编排的主助手使用规划模型，同时遵循规划和执行规则。</span>
    {git && <label>工作区初始化命令（可选）
      <input type="text" placeholder="例如 npm ci" maxLength={1024} value={workflow.setupCommand ?? ''}
        onChange={e => update({ setupCommand: e.target.value })}/>
      <span className="hint">每个执行者首次启动前在独立目录运行，限 5 分钟。会以本机账户执行项目代码，仅用于可信分支。不要填写密钥。</span>
    </label>}
  </div>
}

type Action = (op: string, data: object) => Promise<unknown>

export function SetupStatus({ task, action }: { task: Task; action: Action }) {
  const run = task.setupRun
  const [command, edit] = useState(task.workflow?.setupCommand ?? '')
  const [pending, wait] = useState(false)
  if (!run) return null
  const editable = ['failed', 'paused'].includes(task.phase) && ['failed', 'cancelled'].includes(run.status)
  const changed = command.trim() !== task.workflow?.setupCommand
  async function save() {
    wait(true)
    try { await action('setupSettings', { setupCommand: command.trim() }) }
    finally { wait(false) }
  }
  return <div className="automationStatus form">
    <strong className={run.status}>{{
      running: '正在初始化工作区', failed: '初始化失败', passed: '工作区已初始化', cancelled: '初始化已中止',
    }[run.status]}</strong>
    {run.output && <details open={editable}><summary>初始化输出</summary><pre>{run.output}</pre></details>}
    {editable && <>
      <label>初始化命令<input type="text" maxLength={1024} value={command} onChange={e => edit(e.target.value)} /></label>
      {changed && <button disabled={pending} className="secondary" onClick={save}>
        {command.trim() ? '保存命令' : '跳过初始化'}
      </button>}
      <span>发送新指令时会重试保存的命令。可清空后跳过初始化。</span>
    </>}
  </div>
}
