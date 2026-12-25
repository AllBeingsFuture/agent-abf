import { metaGap } from './platform'
import { useState } from 'react'
import { ArrowUpRight, GitPullRequest, Search } from 'lucide-react'
import type { Project, Task } from '../desktop/shared'
import { phases } from '../desktop/shared'
import './tracked-pulls.css'

const filters = {
  open: '开放中', issue: '需要处理', ready: '远端可合并', closed: '已关闭', merged: '已合并', all: '全部状态',
}
const checks = { failed: 'CI 失败', passed: 'CI 通过', pending: 'CI 等待中', none: '暂无检查' }
const reviews: Record<string, string> = { APPROVED: '已批准', CHANGES_REQUESTED: '要求修改', REVIEW_REQUIRED: '待审查' }

export function TrackedPulls({ tasks, projects, open }: {
  tasks: Task[]
  projects: Project[]
  open: (task: Task) => void
}) {
  const [query, search] = useState('')
  const [filter, select] = useState('open')
  const names = new Map(projects.map(p => [p.id, p.name]))
  const tracked = tasks.filter(t => t.pr && !t.archived && !t.folded && names.has(t.project))
  const links = new Map<string, Task[]>()
  for (const task of tracked) {
    const key = task.pr!.url.toLowerCase()
    if (!links.has(key)) links.set(key, [])
    links.get(key)!.push(task)
  }
  const rows = [...links.values()].map(list => {
    list.sort((a, b) => (b.pr?.checkedAt || 0) - (a.pr?.checkedAt || 0))
    const pr = list[0].pr!
    const issue = pr.state === 'OPEN' && (pr.ci === 'failed' || pr.mergeable === 'CONFLICTING' ||
      pr.mergeStateStatus === 'DIRTY' || pr.review === 'CHANGES_REQUESTED' || !!pr.feedback)
    const ready = !issue && pr.state === 'OPEN' && pr.isDraft === false && !!pr.headRefOid &&
      pr.review === 'APPROVED' && pr.ci === 'passed' && pr.mergeable === 'MERGEABLE' &&
      pr.mergeStateStatus === 'CLEAN' && !!pr.checkedAt && Date.now() - pr.checkedAt < 300000
    const repo = pr.url.split('/').slice(3, 5).join('/')
    const searchable = [repo, '#' + pr.number, ...list.flatMap(t =>
      [t.title, t.branch, 'AG-' + t.seq, names.get(t.project)])].join(' ').toLowerCase()
    return { pr, repo, list, issue, ready, searchable }
  }).filter(({ pr, issue, ready, searchable }) =>
    (filter === 'all' || filter === pr.state.toLowerCase() || (filter === 'issue' && issue) ||
     (filter === 'ready' && ready)) && searchable.includes(query.toLowerCase().trim()))
    .sort((a, b) => Number(b.issue) - Number(a.issue) || Number(b.ready) - Number(a.ready) ||
      (b.pr.checkedAt ?? 0) - (a.pr.checkedAt ?? 0))
  return <div className="trackedPulls">
    <div className="row ghBar">
      <select aria-label="筛选关联 PR" value={filter} onChange={e => select(e.target.value)}>
        {Object.entries(filters).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
      <label className="search"><Search size={14} /><input type="search" placeholder="项目、仓库、分支或编号"
        value={query} onChange={e => search(e.target.value)} /></label>
      <span>{rows.length} 条</span>
    </div>
    <div className="hint">汇总所有项目的任务已关联的 PR，显示上次同步结果。打开任务可核对最新检查与审查意见。</div>
    {rows.map(({ pr, repo, list, issue, ready }) => {
      const stale = !pr.checkedAt || Date.now() - pr.checkedAt >= 300000
      const title = pr.state === 'MERGED' ? '已合并' : pr.state === 'CLOSED' ? '已关闭' :
        issue ? '需要处理' : ready ? '远端可合并' : pr.isDraft ? '草稿' : '开放中'
      return <div className="trackedPull" key={pr.url}>
        <div className="row">
          <GitPullRequest size={15} />
          <strong title={pr.url}>{repo} #{pr.number}</strong>
          <span className={'tag c' + (issue ? 0 : ready || pr.state === 'MERGED' ? 3 : 2)}>{title}</span>
          <div className="spacer" />
          <small>{stale && '可能过期' + metaGap}{pr.checkedAt ? new Date(pr.checkedAt).toLocaleString('zh-CN') : '尚未同步'}</small>
          <button title="在 GitHub 打开此 PR" onClick={() => void window.relay.call('pr', { id: list[0].id })}>
            <ArrowUpRight size={15} />
          </button>
        </div>
        <div className="row hint">
          <span className={'gh-' + pr.ci}>{checks[pr.ci ?? 'none']}</span>
          <span>{reviews[pr.review] ?? pr.review}</span>
          {pr.feedback && <span>有待处理意见</span>}
          {(pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') && <span className="gh-failed">合并冲突</span>}
        </div>
        {list.map(t => <button key={t.id} title={t.title} className="trackedTask" onClick={() => open(t)}>
          <span>{names.get(t.project)}{metaGap}AG-{t.seq}{metaGap}{t.title}</span>
          <small>{t.prTracking ? '仅跟踪状态' : phases[t.phase]}</small>
        </button>)}
      </div>
    })}
    {!rows.length && <div className="blank">{tracked.length ? '没有符合筛选条件的关联 PR' : '还没有任务关联 PR'}</div>}
  </div>
}
