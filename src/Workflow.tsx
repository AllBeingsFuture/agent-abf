import { ui, uiLabel, locale } from './i18n'
import { drafts } from './prompts'
import { useEffect, useState } from 'react'
import { GitBranch, RefreshCw, ShieldCheck } from 'lucide-react'
import type { Agent, Project, Task, Workflow } from '../desktop/shared'
import { phases } from '../desktop/shared'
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
    <select aria-label={ui('起始分支')} value={branch} disabled={!branches} onChange={e =>
      update({ baseBranch: e.target.value === project.base ? '' : e.target.value })}>
      {!selected && <option value={branch}>{branch}</option>}
      {branches?.map(b => <option key={b.name} value={b.name}>
        {b.name}{b.current ? ui(' · 当前') : ''}{b.name === project.base ? ui(' · 初始') : ''}
      </option>)}
    </select>
    <button title={ui('刷新本地分支')} onClick={() => reload(n => n + 1)}><RefreshCw size={13} /></button>
    <span>{error ? ui('无法读取本地分支，请刷新') : !branches ? ui('读取本地分支…') : !selected ?
      ui('起始分支已不存在，请重新选择') : selected.head.slice(0, 8) + ui(' · 独立工作区，不含未提交改动')}</span>
  </div>
}

const roles = [
  { key: 'rules', name: '通用', model: undefined, hint: '所有角色共享，例如使用中文汇报验证结果' },
  { key: 'plannerRules', name: '规划', model: 'plannerModel', hint: '例如先检查现有实现，再按模块分工' },
  { key: 'workerRules', name: '执行', model: 'model', hint: '例如新增功能时补充集成测试' },
  { key: 'reviewerRules', name: '审查', model: 'reviewerModel', hint: '例如优先检查兼容性和数据丢失风险' },
] as const

export function RoleDefaults({ workflow, update, git }: Options & { git: boolean }) {
  const [index, select] = useState(0)
  const { key, name, model, hint } = roles[index]
  return <div className="roleDefaults">
    <div className="row roleNames">
      {roles.map((role, i) => <button key={role.key} aria-pressed={index === i} onClick={() => select(i)}>
        {ui(role.name)}{(workflow[role.key] || (role.model && workflow[role.model])) && <i />}
      </button>)}
    </div>
    <label>{ui(name)}{ui('规则（可选）')}
      <textarea maxLength={12000} placeholder={ui(hint)} value={workflow[key] ?? ''}
        onChange={e => update({ [key]: e.target.value })} />
    </label>
    {model && <label>{ui(name)}{ui('模型 ID（可选）')}
      <input type="text" maxLength={512} placeholder={ui('使用该角色的默认模型')} value={workflow[model] ?? ''}
        onChange={e => update({ [model]: e.target.value })}/>
    </label>}
    <span className="hint">{ui('每个角色只接收通用和自己的规则。竞技评审使用规划 Agent 和审查规则。')}</span>
    {git && <label>{ui('工作区初始化命令（可选）')}
      <input type="text" placeholder={ui('例如 npm ci')} maxLength={1024} value={workflow.setupCommand ?? ''}
        onChange={e => update({ setupCommand: e.target.value })}/>
      <span className="hint">{ui('每个执行者首次启动前在独立目录运行，限 5 分钟。会以本机账户执行项目代码，仅用于可信分支。不要填写密钥。')}</span>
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
      running: ui('正在初始化工作区'), failed: ui('初始化失败'), passed: ui('工作区已初始化'), cancelled: ui('初始化已中止'),
    }[run.status]}</strong>
    {run.output && <details open={editable}><summary>{ui('初始化输出')}</summary><pre>{run.output}</pre></details>}
    {editable && <>
      <label>{ui('初始化命令')}<input type="text" maxLength={1024} value={command} onChange={e => edit(e.target.value)} /></label>
      {changed && <button disabled={pending} className="secondary" onClick={save}>
        {command.trim() ? ui('保存命令') : ui('跳过初始化')}
      </button>}
      <span>{ui('点「继续任务」重试保存的命令。可清空后跳过初始化。')}</span>
    </>}
  </div>
}

export function ReviewPanel({ task, agents, reviews, busy, action, open, insert }: {
  task: Task; agents: Agent[]; reviews: Task[]; busy: boolean; action: Action
  open: (task: Task) => void; insert: (text: string) => void
}) {
  const workflow = task.workflow
  const [enabled, enable] = useState(!!workflow?.autoReview)
  const [reviewer, choose] = useState(workflow?.reviewer ?? '')
  const [maxFixes, limit] = useState(workflow?.maxFixes ?? 1)
  const changed = enabled !== !!workflow?.autoReview || reviewer !== (workflow?.reviewer ?? '') ||
    maxFixes !== (workflow?.maxFixes ?? 1)
  return <div className="sessionReviews form">
    <label className="inline"><input type="checkbox" checked={enabled} disabled={busy}
      onChange={e => enable(e.target.checked)} />{ui('本会话自动审查')}</label>
    <label>{ui('审查者')}
      <select value={reviewer} disabled={busy} onChange={e => choose(e.target.value)}>
        <option value="">{ui('跟随执行者')}</option>
        {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
    </label>
    <label>{ui('每轮自动修复上限')}
      <select value={maxFixes} disabled={busy} onChange={e => limit(Number(e.target.value))}>
        {[0, 1, 2, 3].map(n => <option key={n} value={n}>{n ? n + ui(' 次') : ui('只报告')}</option>)}
      </select>
    </label>
    <span className="hint">{ui('审查从下一轮执行结束后生效。修复次数与测试和 PR 反馈共享，可能消耗模型额度。')}</span>
    {changed ? <button className="primary" disabled={busy}
      onClick={() => action('reviewSettings', { enabled, reviewer, maxFixes })}>{ui('仅保存到此会话')}</button> :
      <button disabled={busy} className="secondary" onClick={() => action('review', { agent: reviewer || task.agent })}>
        <ShieldCheck size={15}/>{ui('立即审查')}
      </button>}
    <h3>{ui('审查记录 ·')} {reviews.length}</h3>
    {!reviews.length && <span className="hint">{ui('手动与自动审查的结果会出现在这里。')}</span>}
    {reviews.map(r => {
      const result = r.reviewResult
      const reply = result ? result.issues.join('\n') : r.messages.findLast(m => m.role === 'agent')?.text
      const state = result ? result.issues.length ? result.issues.length + ui(' 条意见') : ui('未发现问题') : uiLabel(phases[r.phase])
      return <section className="reviewEntry" key={r.id}>
        <div className="row"><strong>{r.autoReviewRun ? ui('自动') : ui('手动')} · {agents.find(a => a.id === r.agent)?.name}</strong>
          <span>{state}</span></div>
        <small>AG-{r.seq} · {new Date(r.updated).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' })}</small>
        {(r.error || reply) && <pre>{(r.error || reply)?.slice(0, 8000)}</pre>}
        <div className="row">
          <button disabled={r.archived || r.folded} onClick={() => open(r)}>{r.archived || r.folded ? ui('已归档') : ui('查看会话')}</button>
          {reply && r.phase === 'done' && <button onClick={() => insert(drafts.findings + reply.slice(0, 8000))}>{ui('加入草稿')}</button>}
        </div>
      </section>
    })}
  </div>
}
