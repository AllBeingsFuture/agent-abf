import type { Task, Workflow } from '../desktop/shared'
import './automation.css'

const sources = [
  ['autoCI', 'CI 失败'],
  ['autoFeedback', 'PR 审查意见'],
  ['autoConflict', 'PR 合并冲突'],
] as const

export function AutomationSettings({ workflow, update, git }: {
  workflow: Workflow
  update: (value: Workflow) => void
  git: boolean
}) {
  const selected = sources.filter(([key]) => workflow[key])
  const enabled = workflow.testCommand?.trim() || selected.length > 0
  return (
    <details className="taskDefaults automationOptions">
      <summary>本地测试{git && '与 PR 自动修复'}{enabled && ' · 已配置'}</summary>
      <label>执行者每轮完成后运行
        <input type="text" placeholder="留空跳过，例如 npm test" maxLength={1024}
          value={workflow.testCommand ?? ''} onChange={e => update({ testCommand: e.target.value })} />
      </label>
      {git && <div className="row wrap">
        <span>自动交回执行者</span>
        {sources.map(([key, label]) => <label key={key} className="inline">
          <input type="checkbox" checked={!!workflow[key]}
            onChange={e => update({ [key]: e.target.checked })} />{label}
        </label>)}
      </div>}
      {git && workflow.autoCI && <label className="inline">
        <input type="checkbox" checked={!!workflow.autoCILogs}
          onChange={e => update({ autoCILogs: e.target.checked })}/>
        附上首个匹配提交的失败作业日志（末尾 3,000 字符，可能含敏感信息）
      </label>}
      {git && selected.length > 0 && <label className="inline">PR 自动修复
        <select value={workflow.maxFixes ?? 1} onChange={e => update({ maxFixes: Number(e.target.value) })}>
          {[0, 1, 2, 3].map(n => <option key={n} value={n}>{n} 次</option>)}
        </select>
      </label>}
      <div className="hint">
        本地测试在工作目录以当前账户运行，限一条可信命令，5 分钟超时。失败时只记录结果。
        {git && 'PR 反馈共用修复上限，0 次只报告。自动修复不会提交、合并或推送。'}
      </div>
    </details>
  )
}

export function AutomationStatus({ t }: { t: Task }) {
  if (t.role !== 'worker' || !t.workflow) return null
  const run = t.testRun
  const selected = sources.filter(([key]) => t.workflow?.[key]).map(([, label]) => label)
  if (!t.workflow.testCommand && !selected.length) return null
  const badge = run && { running: '测试中', passed: '测试通过', failed: '测试失败', cancelled: '测试已停止' }[run.status]
  return (
    <div className="automationStatus">
      <div className="row">
        <strong className={run?.status}>{badge || '自动检查'}</strong>
        {!!selected.length && <span>PR 修复尝试 {t.fixCount ?? 0}/{t.workflow.maxFixes ?? 1} 轮</span>}
      </div>
      {t.workflow.testCommand && <code>{t.workflow.testCommand}</code>}
      {run?.output && <details><summary>查看测试输出</summary><pre>{run.output}</pre></details>}
      {!!selected.length && <div>自动处理 {selected.join('、')}</div>}
      {t.pr?.feedback && <details><summary>查看 PR 反馈</summary><pre>{t.pr.feedback}</pre></details>}
    </div>
  )
}
