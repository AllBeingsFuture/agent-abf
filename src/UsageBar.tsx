import { Activity, Database } from 'lucide-react'
import type { Task } from '../desktop/shared'
import { isWindows } from './platform'
import { LiveCompactUsage, compactSavings } from './LiveCompact'

const tokenCount = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

export function UsageBar({ t, call }: { t: Task; call: (op: string, data: unknown) => Promise<unknown> }) {
  const ctx = t.contextUsage
  const { cacheHit, tokensPerSecond } = t.turnUsage ?? {}
  const fraction = ctx && ctx.size > 0 ? ctx.used / ctx.size : undefined
  const percent = (value?: number) => value == null ? '—' : Math.round(value * 100) + '%'
  const amount = ctx ? `${tokenCount.format(ctx.used)} / ${ctx.size ? tokenCount.format(ctx.size) : '—'} tok` : '— / — tok'
  const ring = <svg width={isWindows ? 14 : 13} height={isWindows ? 14 : 13} viewBox="0 0 16 16" fill="none"
    stroke="currentColor" strokeWidth={isWindows ? 2.2 : 2.5} aria-hidden="true">
    <circle cx="8" cy="8" r="6" opacity={isWindows ? .22 : .3} />
    <circle cx="8" cy="8" r="6" pathLength="1" strokeDasharray={`${Math.min(1, fraction ?? 0)} 1`} transform="rotate(-90 8 8)" />
  </svg>
  if (!isWindows) return <div className="row wrap usageBar" role="group" aria-label="会话用量">
    <span title="本轮平均输出速度，含工具执行和等待时间">
      <Activity size={13} /> {tokensPerSecond?.toFixed(1) ?? '—'} tok/s
    </span>
    <span title={ctx ? `上下文已用 ${ctx.used} / ${ctx.size || '—'} tokens` : '等待 Agent 上报上下文用量'}>
      <Database size={13} />{amount}
    </span>
    <span title="本轮从缓存读取的输入 token 占全部输入的比例">缓存命中 {percent(cacheHit)}</span>
    <span title="上下文窗口使用率">
      {ring}
      上下文 {percent(fraction)}
    </span>
    {t.liveCompact && <LiveCompactUsage key={t.id} status={t.liveCompact} id={t.id} call={call} />}
  </div>

  const status = t.liveCompact
  const compact = status && 'archived' in status ? status : undefined
  const notice = status && 'unavailable' in status ? '压缩不可用' : compact?.frozen ? '压缩已暂停' : undefined
  const saved = compact && compact.estimatedTokens > 0 ? tokenCount.format(compact.estimatedTokens) + ' tok' : undefined
  if (!ctx && cacheHit == null && tokensPerSecond == null && !status) return null
  const speed = tokensPerSecond != null ? tokensPerSecond.toFixed(1) + ' tok/s' : undefined
  return <>
    <div className="row usageBar" role="group" aria-label="会话用量">
      <button className="usageTrigger" aria-label="查看会话用量" aria-description={fraction != null ? '上下文已用 ' + percent(fraction) : undefined} popoverTarget="usageDetails" title="会话用量">
        {speed && <span>{speed}</span>}
        {cacheHit != null && <span>缓存命中 {percent(cacheHit)}</span>}
        {saved && <span>累计约省 {saved}</span>}
        {notice && <span>{notice}</span>}
        {fraction != null ? <span className="usageRing" title={'上下文已用 ' + amount}>
          {ring}{percent(fraction)}
        </span> : <span className="usageFallback">用量</span>}
      </button>
    </div>
    <div id="usageDetails" role="group" aria-label="用量详情" popover="auto">
      {(ctx || speed || cacheHit != null) && <strong>会话用量</strong>}
      <dl>
        {ctx && <><dt>上下文</dt><dd>{amount}</dd></>}
        {speed && <><dt title="含工具执行和等待时间">本轮平均速度</dt><dd>{speed}</dd></>}
        {cacheHit != null && <><dt>缓存命中</dt><dd>{percent(cacheHit)}</dd></>}
      </dl>
      {compact && <><strong>工具输出压缩</strong><dl>
        {compact.frozen && <><dt>状态</dt><dd>已暂停</dd></>}
        {saved && <><dt title="按原文与预览的字节差估算累计减少的输入量，实际上下文占用和费用以模型为准">累计预计节省</dt><dd>{saved}</dd></>}
        <dt>已归档</dt><dd>{compact.archived} 次</dd>
        {compactSavings(compact) && <><dt>归档输出缩减</dt><dd>{compactSavings(compact)}</dd></>}
        <dt>回读</dt><dd>{compact.recalls} 次</dd>
        <dt>检查点</dt><dd>{compact.checkpoints} 个</dd>
        <dt>原生压缩</dt><dd>{compact.compactions} 次</dd>
      </dl><p>MCP 结果仅备份，不减少输入。检查点不缩减历史。</p></>}
      {status && 'unavailable' in status && <p>{status.unavailable}</p>}
    </div>
  </>
}
