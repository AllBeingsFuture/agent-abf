import { useState } from 'react'
import { Check, ChevronRight, FileText, Pencil, Search, SquareTerminal, Wrench } from 'lucide-react'
import type { Message } from '../desktop/shared'
import { isWindows } from './platform'

// Existing transcripts encode ACP status in the final suffix, not in the title.
export function toolInfo(tool: Message) {
  const match = tool.text.match(/ · (完成|失败|准备中|执行中)$/)
  const title = match ? tool.text.slice(0, match.index) : tool.text
  // Older Codex records labelled MCP calls as shell commands.
  const mcp = tool.toolKind === 'mcp' || (tool.toolKind === 'execute' && /^[\w.-]+: [\w.-]+$/.test(title))
  const shell = tool.toolKind ? tool.toolKind === 'execute' && !mcp
    : /^(rg|git|ls|sed|cat|curl|npm|node|python3?|find|head|tail|pwd|cd|echo|printf|bash|zsh|sh|grep|mkdir|diff)\b/.test(title)
  const edit = tool.toolKind === 'edit'
  const status = match?.[1]
  const kind = mcp ? 'mcp' : shell ? 'execute' : tool.toolKind
  return { title, shell, edit, status, kind }
}

function argumentPreview(args: Message['toolArgs']) {
  if (!args) return ''
  const text = args.intent || args.command || args.commands || args.code || args.queries || args.query ||
    args.pattern || args.file || args.path || args.file_path || args.url || args.action || args.source
  return text ? ' · ' + text.trim().split('\n', 1)[0] : ''
}

export function toolAction(tool: Message) {
  const { title, kind } = toolInfo(tool)
  switch (kind) {
    case 'read': return '正在读取文件'
    case 'edit': return '正在编辑文件'
    case 'search': return '正在搜索'
    case 'mcp': return '正在调用 ' + title + argumentPreview(tool.toolArgs)
    case 'execute': return '正在运行命令'
    case 'fetch': return '正在获取内容'
    case 'think': return '正在思考'
    case 'delete': return '正在删除文件'
    case 'move': return '正在移动文件'
    default: return title || '正在调用工具'
  }
}

// Use the same file identity for the log and the list below a reply. Paths
// outside the workspace can be displayed, but cannot open the local editor.
export function editPath(input: string, cwd: string) {
  const path = input.replaceAll('\\', '/').replace(/^(\.\/)+/, '')
  const root = cwd.replaceAll('\\', '/').replace(/\/+$/, '') + '/'
  const local = path.slice(0, root.length).toLowerCase() === root.toLowerCase() ? path.slice(root.length) : path
  const safe = cwd && local.split('/').every(part => part && !/^(\.|\.\.|\.git)$/i.test(part) && !/[:\0]/.test(part))
  const name = safe ? local : path
  return { name, local: safe ? local : undefined, key: isWindows ? name.toLowerCase() : name }
}

function toolRows(tool: Message, ended: boolean) {
  const { title, shell, edit, status: reported, kind } = toolInfo(tool)
  const status = ended && (reported === '执行中' || reported === '准备中') ? '未完成' : reported
  const files = edit && tool.toolEdits?.length && (status === '完成' || isWindows) ? tool.toolEdits : [undefined]
  return files.map(file => ({ title, shell, edit, file, status, kind, tool }))
}
type Item = ReturnType<typeof toolRows>[number]

function toolIcon(item: Item) {
  if (item.edit) return Pencil
  if (item.shell) return SquareTerminal
  return item.kind === 'read' ? FileText : item.kind === 'search' ? Search : Wrench
}

const argumentLabels: Record<string, string> = {
  language: '语言', intent: '用途', file: '文件', file_path: '文件', path: '路径', pattern: '匹配模式',
  query: '查询', queries: '查询', url: '网址', action: '操作', source: '来源', command: '命令', commands: '命令', code: '代码',
}

function errorPreview(output: string) {
  const lines = output.trim().split('\n')
  return lines.find(line => /(?:error|failed|exception|not found|denied|超时|失败|错误|异常)/i.test(line)) ?? lines.at(-1)
}

function Tool({ item, single }: { item: Item; single?: boolean }) {
  const [open, setOpen] = useState(false)
  const { title, shell, edit, file, status, kind, tool } = item
  const { toolArgs, toolCwd, toolProgress, output, exitCode } = tool
  const mcp = kind === 'mcp'
  const failed = status === '失败'
  const Icon = toolIcon(item)
  const label = status === '完成' ? (shell ? '已运行' : edit ? '已编辑' : mcp ? '已调用' : isWindows ? '' : '已完成') : status
  const detail = file?.path ?? title
  const preview = edit && title === 'Editing files' ? '文件' : title + argumentPreview(toolArgs)
  const error = failed && output && errorPreview(output)
  return <details className={single ? 'toolGroup' : 'tool'} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary title={file ? detail : preview} className={failed ? 'toolFailed' : undefined}>
      <Icon size={15} />
      <span className="toolDescription">
        <span className="toolTitle">
          {label && <span className={failed ? 'toolError' : undefined}>{label}{failed && exitCode != null && '（退出码 ' + exitCode + '）'} </span>}
          {file ? <span className="toolFile">{file.path.split(/[\\/]/).pop()}</span> : preview}
          {file?.stats && ' +' + file.stats.added + ' -' + file.stats.removed}
        </span>
        {error && <span className="toolError toolTitle" title={error}>{error}</span>}
      </span>
      <ChevronRight size={14} />
    </summary>
    {open && <div className="toolPanel">
      {mcp ? <div className="toolHeader">MCP 工具 <code>{detail}</code>{toolArgs?.language}</div> : <>
        <div>{shell ? 'Shell' : '工具详情'}</div>
        <pre>{shell && '$ '}{detail}</pre>
      </>}
      {toolCwd && <div className="toolCwd">工作目录　{toolCwd}</div>}
      {toolArgs && Object.entries(toolArgs).map(([key, value]) => !(mcp && key === 'language') && <div className="toolField" key={key}>
        {argumentLabels[key] || key}<pre>{value}</pre>
      </div>)}
      {active(item) && toolProgress && <div className="toolField">进度<pre>{toolProgress}</pre></div>}
      {output && <div className="toolField">{failed ? '失败输出' : '输出'}<pre>{output}</pre></div>}
      {!output && (failed || ((shell || mcp) && status === '完成')) &&
        <div className="toolField">{mcp && !toolArgs ? '未记录调用参数和文本输出' : '未记录文本输出'}</div>}
      {status && <div className="toolResult">
        {exitCode != null && <span>退出码 {exitCode}</span>}
        <span className={failed ? 'toolError' : undefined}>
          {status === '完成' ? <><Check size={14} />成功</> : status}
        </span>
      </div>}
    </div>}
  </details>
}

const active = (item: Item) => item.status === '执行中' || item.status === '准备中'

function summary(items: Item[], cwd: string) {
  if (isWindows && items.every(item => item.kind === 'read')) return `读取文件 ${items.length} 次`
  if (isWindows && items.every(item => item.kind === 'search')) return `搜索 ${items.length} 次`
  const commands = items.filter(item => item.shell)
  const edits = items.filter(item => item.edit)
  const other = items.length - commands.length - edits.length

  const parts = []
  if (edits.length) {
    const paths = new Set(edits.map(item => {
      if (!isWindows || !item.file) return item.file?.path
      return editPath(item.file.path, cwd).key
    }))
    if (!paths.has(undefined) && (!isWindows || edits.every(item => item.status === '完成'))) parts.push(`编辑了 ${paths.size} 个文件`)
    else parts.push(new Set(edits.map(item => item.tool)).size + ' 次编辑')
  }
  if (commands.length) {
    const prefix = commands.some(active) ? '正在执行 ' : commands.some(c => c.status === '未完成') ? '' : '执行了 '
    parts.push(prefix + commands.length + ' 条命令')
  }
  if (other) parts.push(other + ' 次工具调用')
  return parts.join('，')
}

type GroupProps = { tools: Message[]; cwd: string; ended: boolean }

export function ToolGroup({ tools, cwd, ended }: GroupProps) {
  if (isWindows) {
    // Keep adjacent commands together without burying failed calls in a mixed group.
    const groups: { start: number; tools: Message[] }[] = []
    let previous: string | undefined
    tools.forEach((tool, start) => {
      const { kind, status } = toolInfo(tool)
      const category = status === '失败' ? undefined : kind ?? 'other'
      if (!category || category !== previous) groups.push({ start, tools: [] })
      groups[groups.length - 1].tools.push(tool)
      previous = category
    })
    return groups.map(group => <Group key={group.start} tools={group.tools} cwd={cwd} ended={ended} />)
  }
  return <Group tools={tools} cwd={cwd} ended={ended} />
}

function Group({ tools, cwd, ended }: GroupProps) {
  const items = tools.flatMap(tool => toolRows(tool, ended))
  if (items.length === 1) return <Tool item={items[0]} single />

  // A single edit call can expand into several file rows.
  const failed = tools.filter(tool => toolInfo(tool).status === '失败').length
  const current = items.findLast(active)
  const Icon = isWindows ? (items.every(item => item.kind === items[0].kind) ? toolIcon(items[0]) : Wrench)
    : items.some(item => item.edit) ? Pencil : SquareTerminal
  return <details className="toolGroup">
    <summary>
      <Icon size={15} />
      <span className="toolTitle">{summary(items, cwd)}
        {current && <span className="toolCurrent"> · {current.title}{argumentPreview(current.tool.toolArgs)}</span>}
      </span>
      {failed > 0 && <span className="toolError">{failed} 次失败</span>}
      <ChevronRight size={14} />
    </summary>
    <div className="toolList">
      {items.map((item, index) => <Tool key={index} item={item} />)}
    </div>
  </details>
}
