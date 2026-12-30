import { isWindows } from './platform'
import { useState } from 'react'
import { Archive, Pause, Play } from 'lucide-react'
import { compactBudget, type LiveCompactSettings, type LiveCompactStatus } from '../desktop/shared'

type Call = (op: string, data: unknown) => Promise<unknown>

export function LiveCompactPreferences({ settings, call }: { settings?: LiveCompactSettings; call: Call }) {
  const { enabled, preset } = settings ?? { enabled: false, preset: 'latest' }
  const help = <>
    <p>Claude Code 在命令执行后压缩较长的 Bash 文本输出，支持各权限模式。Claude 已另存为文件的输出沿用原来的文件路径。</p>
    <p>Codex 仅在完全访问模式下压缩长命令输出。两者均可按需回读归档原文。</p>
    <p>MCP 工具结果仅备份供回读，原文仍进入上下文，不计为节省。</p>
    <p>归档用于减缓新输出的增长，不会缩减已有对话。检查点只保存摘要。</p>
    <p>{isWindows ? '可在会话菜单暂停工具输出压缩，已有内容仍可回读' : '会话下方显示归档次数和估算节省量。可单独暂停归档，仍可读取已有内容。'}</p>
  </>
  return <>
    <div className="settingRow">
      <div>
        <h3>启用 Live Compact</h3>
        <p>开启后，信任并加载 abf 内置的钩子和 MCP 回读工具。设置在新建或重新连接的 Codex 和 Claude Code 会话中生效。</p>
      </div>
      <input type="checkbox" role="switch" aria-label="启用 Live Compact" checked={enabled}
        onChange={e => call('liveCompact', { enabled: e.target.checked, preset })} />
    </div>
    <div className="settingRow">
      <div><h3>默认压缩策略</h3>{!isWindows && <p>标准策略精简成功命令的输出，保留首尾和关键诊断。频繁回读时会提高归档门槛。</p>}</div>
      <select aria-label="默认压缩策略" disabled={!enabled} value={preset}
        onChange={e => call('liveCompact', { enabled, preset: e.target.value })}>
        <option value="latest">标准</option>
        <option value="paper-v1">论文版 v1</option>
        <option value="experimental">实验版</option>
      </select>
    </div>
    <div className="settingRow">
      {isWindows ? <details className="cliHelp">
        <summary>归档与回读</summary>{help}
      </details> : <div><h3>归档与回读</h3>{help}</div>}
    </div>
    <div className="settingRow">
      <div>
        <h3>本地存储</h3>
        <p>所有会话共享 {compactBudget / 1024 ** 3} GiB 磁盘空间。写入超出上限时，优先清理最久未使用的文件。</p>
        <p>工具原文、会话副本和检查点可能包含敏感信息，保存在 Codex 主目录的 live-compact 下。归档会话时保留，永久删除会话时一并清理。关闭模块不会删除已有文件。</p>
      </div>
    </div>
  </>
}

const format = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
export const savingsHint = '仅按归档原文与预览的字节差估算，每 4 字节约 1 tok。未扣除回读，不代表上下文或账单的实际降幅。'

export function compactSavings(status: Exclude<LiveCompactStatus, { unavailable: string }>) {
  const raw = status.rawBytes ?? 0, inline = status.inlineBytes ?? raw
  return raw > 0 ? Math.floor(Math.max(0, 1 - inline / raw) * 100) + '%' : undefined
}

export function LiveCompactUsage({ status, id, call }: { status: LiveCompactStatus; id: string; call: Call }) {
  const [busy, setBusy] = useState(false)
  if ('unavailable' in status) return <span title={status.unavailable}><Archive size={13} />Live Compact · 未就绪</span>
  const label = status.frozen ? '恢复本会话的归档' : '暂停本会话的归档'
  const tooltip = [
    '回读 ' + status.recalls + ' 次，检查点 ' + status.checkpoints + ' 个，原生压缩 ' + status.compactions + ' 次',
    ...(status.rawBytes ? ['已归档输出 ' + format.format(status.rawBytes) + ' B → 发送 ' + format.format(status.inlineBytes ?? status.rawBytes) + ' B，减少 ' + compactSavings(status)] : []),
    savingsHint,
    'MCP 结果仅备份，不减少输入。检查点不缩减历史。',
    label,
  ].join('\n')
  return <button className="compactUsage" title={tooltip} disabled={busy} aria-label={label} onClick={async () => {
    setBusy(true)
    try { await call('freezeCompact', { id, frozen: !status.frozen }) }
    finally { setBusy(false) }
  }}>
    <Archive size={13} />{status.frozen ? '归档已暂停' : status.archived ? '输出归档 ' + status.archived : '等待长输出'}
    {status.estimatedTokens > 0 ? ' · 累计约省 ' + format.format(status.estimatedTokens) + ' tok' :
      status.archived > 0 && ' · 尚未减少输入'}
    {status.frozen ? <Play size={12} /> : <Pause size={12} />}
  </button>
}
