import { ui, uiLabel, locale } from './i18n'
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { State, Task } from '../desktop/shared'
import type { UsageReport, UsageRow } from '../desktop/usageTypes'
import './usage.css'

const numeric = (value: number) => value.toLocaleString(locale())
const zero = () => ({ total: 0, input: 0, output: 0, reads: 0, writes: 0, calls: 0, reported: 0 })
type Totals = ReturnType<typeof zero>
function add(sum: Totals, row: UsageRow) {
  for (const key of Object.keys(sum) as (keyof Totals)[]) sum[key] += row[key]
  return sum
}
const count = (sum: Totals, value: number) => sum.reported ? numeric(value) : '—'
const groups = { agent: 'Agent', model: '模型', project: '项目', task: '会话' }

export function Usage({ state, open }: { state: State; open: (task: Task) => void }) {
  const [days, period] = useState(7)
  const [scope, filter] = useState('')
  const [group, groupBy] = useState<keyof typeof groups>('agent')
  const [data, update] = useState<UsageReport>()
  const [reload, refresh] = useState(0)
  const [error, fail] = useState(false)
  const [hover, setHover] = useState('')
  useEffect(() => {
    let active = true
    function load() {
      void window.relay.call<UsageReport>('usage', { days }).then(result => {
        if (active) { update(result); fail(false) }
      }, () => { if (active) fail(true) })
    }
    load()
    const timer = window.setInterval(() => { if (!document.hidden) load() }, 30000)
    return () => { active = false; window.clearInterval(timer) }
  }, [days, reload])
  const projects = new Map(state.projects.map(p => [p.id, p.name + (p.removed ? ui('（已移除）') : '')]))
  projects.set('chat', ui('独立聊天'))
  const agents = new Map(state.agents.map(a => [a.id, a.name]))
  const tasks = new Map(state.tasks.map(t => [t.id, t]))
  const total = zero()
  const daily = new Map(data?.dates.map(date => [date, zero()]))
  const grouped = new Map<string, { name: string; sum: Totals; task?: Task }>()
  for (const row of data?.rows ?? []) {
    const task = tasks.get(row.task)
    if (!task || (scope && task.project !== scope)) continue
    const id = group === 'project' ? task.project : group === 'model' ? JSON.stringify([row.agent, row.model]) : row[group]
    const agent = agents.get(row.agent) ?? row.agent
    const name = group === 'agent' ? agent : group === 'model' ? agent + ' · ' + (row.model || ui('默认模型')) :
      group === 'project' ? projects.get(id) ?? ui('已移除') : 'AG-' + task.seq + ' · ' + task.title
    if (!grouped.has(id)) grouped.set(id, { name, sum: zero(), task: group === 'task' ? task : undefined })
    add(grouped.get(id)!.sum, row)
    add(daily.get(row.day)!, row)
    add(total, row)
  }
  const peak = Math.max(1, ...[...daily.values()].map(sum => sum.total))
  const label = (date: string, sum: Totals) =>
    date + ' · ' + sum.calls + ui(' 次请求 · ') + count(sum, sum.total) + ' tokens'
  return <div className="page usagePage">
    <div className="row">
      <h1 className="spacer">{ui('用量统计')}</h1>
      <select value={scope} onChange={e => filter(e.target.value)} aria-label={ui('统计项目')}>
        <option value="">{ui('全部项目和聊天')}</option>
        {[...projects].map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select>
      <select value={days} onChange={e => { period(Number(e.target.value)); update(undefined) }} aria-label={ui('统计时间')}>
        {[1, 7, 30, 90].map(d => <option key={d} value={d}>{d === 1 ? ui('今天') : ui('近 ') + d + ui(' 天')}</option>)}
      </select>
      <button className="secondary" title={ui('刷新统计')} onClick={() => refresh(n => n + 1)}><RefreshCw /></button>
    </div>
    <p>{ui('按本机日期记录已完成的模型请求，包含侧聊和预览。仅统计适配器上报的数据，不估算费用。')}</p>
    {error && <p role="alert">{ui('用量读取失败，请重新刷新。')}</p>}
    {!data ? !error && <div className="blank">{ui('读取中…')}</div> : !total.calls ?
      <div className="blank">{ui('所选范围暂无请求记录。首次安装此版本后开始统计。')}</div> : <>
      <div className="usageMetrics">
        <div>{ui('总计 tokens')}<strong>{count(total, total.total)}</strong></div>
        <div>{ui('输入（含缓存）')}<strong>{count(total, total.input + total.reads + total.writes)}</strong></div>
        <div>{ui('输出')}<strong>{count(total, total.output)}</strong></div>
        <div>{ui('已上报 / 请求')}<strong>{total.reported} / {total.calls}</strong></div>
      </div>
      {total.calls > total.reported && <p>{total.calls - total.reported} {ui('次请求未上报用量，实际消耗可能更高。')}</p>}
      {!!total.reported && <div className="setup">
        <div className="row"><h3 className="spacer">{ui('每日用量')}</h3>
          <span>{hover || ui('缓存读取 ') + numeric(total.reads) + ui(' · 写入 ') + numeric(total.writes)}</span>
        </div>
        <div className="usageGraph">
          {[...daily].map(([date, sum]) => <div key={date} tabIndex={0} role="img" aria-label={label(date, sum)}
            onMouseEnter={() => setHover(label(date, sum))} onFocus={() => setHover(label(date, sum))}
            onMouseLeave={() => setHover('')} onBlur={() => setHover('')}>
            <i style={{ height: (100 * sum.total / peak) + '%' }} />
          </div>)}
        </div>
        <div className="row"><span className="spacer">{data.dates[0]}</span>{days > 1 && data.dates.at(-1)}</div>
      </div>}
      <div className="tabs">{(Object.keys(groups) as (keyof typeof groups)[]).map(key =>
        <button key={key} className={key === group ? 'active' : ''} onClick={() => groupBy(key)}>{uiLabel(groups[key])}</button>)}</div>
      <table><thead><tr><th>{uiLabel(groups[group])}</th><th>{ui('上报 / 请求')}</th><th>{ui('缓存读取')}</th><th>{ui('输出')}</th><th>{ui('总计')}</th></tr></thead>
        <tbody>{[...grouped].sort((a, b) => b[1].sum.total - a[1].sum.total).map(([id, { name, sum, task }]) =>
          <tr key={id}><td title={name}>{task && !task.archived && !task.folded ?
            <button onClick={() => open(task)}>{name}</button> : name}</td>
          <td>{sum.reported} / {sum.calls}</td><td>{count(sum, sum.reads)}</td>
          <td>{count(sum, sum.output)}</td><td>{count(sum, sum.total)}</td></tr>)}</tbody>
      </table>
    </>}
  </div>
}
