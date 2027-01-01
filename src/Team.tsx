import { isWindows, metaGap } from './platform'
import { disconnectedMagpie } from './Channels'
import { phases, taskChannelId, type State, type Task } from '../desktop/shared'
import './team.css'

const reportStatus = { queued: '待转交', sent: '已转交', cancelled: '已取消' }
const ended = (t: Task) => ['done', 'review', 'paused', 'failed'].includes(t.phase) &&
  !t.teamInbox?.some(m => !m.passive)

export function Team({ t, state }: { t: Task; state: State }) {
  const lead = t
  if (t.parent || !t.teamLog) return null
  const group = state.tasks.filter(c => (c.teamRoot ?? c.parent) === lead.id && !c.archived).reverse()
  if (!group.length) return null
  const offline = group.some(c => taskChannelId(c) === 'magpie') && !state.codexChannels?.some(c => c.id === 'magpie')
  const log = lead.teamLog || []
  const finished = group.filter(ended).length
  const reports = lead.teamReports?.concat(group.flatMap(c => c.teamReports ?? []))
  const reportRows = reports && group.map(c => {
    const history = reports.filter(r => r.from === c.seq)
    // A follow-up can sit in the inbox before the member leaves review.
    const interrupted = c.phase === 'paused' || c.teamStatus === 'interrupted'
    const current = ended(c) && !interrupted ? history.pop() : undefined
    const status = current ? reportStatus[current.status] : interrupted ? '已中断，未提供报告'
      : ended(c) ? '未提供报告' : '等待报告'
    return { member: c, current, history, status }
  })
  const delivered = reportRows?.filter(row => row.current?.status === 'sent').length
  return <details className="teamPanel">
    <summary>协作团队{metaGap}{finished}/{group.length} 已结束　{reportRows && `本轮报告已转交 ${delivered}/${group.length}　`}{log.length} 条消息</summary>
    {lead.auto && lead.branch && <div>{group.every(c => c.sharedWorkspace)
      ? '子任务与主助手共用工作区和分支 ' + lead.branch
      : '部分子任务使用独立分支，请在对应工作区查看结果。'}</div>}
    {group.map(c => <div className="teamMember" key={c.id}>
      <small title={c.agentPath}>AG-{c.seq}</small><strong title={isWindows ? c.title : undefined}>{c.title}</strong>
      <span className="channelName">{state.agents.find(a => a.id === c.agent)?.name ?? c.agent}
        {taskChannelId(c) && metaGap + (state.codexChannels?.find(v => v.id === taskChannelId(c))?.name ??
          (taskChannelId(c) === 'magpie' ? disconnectedMagpie.name : '渠道已删除'))}</span>
      <span data-phase={isWindows ? c.phase : undefined}>{c.teamStatus === 'closed' ? '已关闭' : c.teamStatus === 'interrupted' ? '已中断' : phases[c.phase]}</span>
    </div>)}
    {offline && <small>{disconnectedMagpie.hint}</small>}
    {reportRows && <details><summary>子任务报告</summary>
      <small>按每位成员的最新一轮统计。“已转交”表示已发送给派工助手，不代表已读。</small>
      {reportRows.map(({ member: c, current, history, status }) => <div className="teamEntry" key={c.id}>
        <small>AG-{c.seq}{metaGap}{c.title}　本轮：{status}</small>
        {current && <div>{current.text}</div>}
        {!!history.length && <details>
          <summary>历史报告{metaGap}{history.length} 份</summary>
          {history.map((r, i) => <div key={i}>
            <small>#{i + 1}{metaGap}{reportStatus[r.status]}</small>
            <div>{r.text}</div>
          </div>)}
        </details>}
      </div>)}
    </details>}
    {!!log.length && <details><summary>协作消息{metaGap}{log.length}</summary>
      {log.map(m => <div className="teamEntry" key={m.key}>
        <small>AG-{m.from} → AG-{m.to}　{new Date(m.time).toLocaleTimeString()}　{({queued:'排队中',sent:'已转交',cancelled:'已取消'})[m.status]}</small>
        <div>{m.text}</div>
      </div>)}
    </details>}
  </details>
}
