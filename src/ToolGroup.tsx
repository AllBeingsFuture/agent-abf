import { Check, ChevronRight, FileText, Pencil, Search, SquareTerminal, Wrench } from 'lucide-react'
import type { Message } from '../desktop/shared'
import { isWindows } from './platform'

// Existing transcripts encode ACP status in the final suffix, not in the title.
export function toolInfo(tool: Message) {
  const match = tool.text.match(/ · (完成|失败|准备中|执行中)$/)
  const title = match ? tool.text.slice(0, match.index) : tool.text
  const shell = tool.toolKind ? tool.toolKind === 'execute'
    : /^(rg|git|ls|sed|cat|curl|npm|node|python3?|find|head|tail|pwd|cd|echo|printf|bash|zsh|sh|grep|mkdir|diff)\b/.test(title)
  const edit = tool.toolKind === 'edit'
  const status = match?.[1]
  const kind = shell ? 'execute' : tool.toolKind
  return { title, shell, edit, status, kind }
}

export function toolAction(tool: Message) {
  const { title, kind } = toolInfo(tool)
  switch (kind) {
    case 'read': return '正在读取文件'
    case 'edit': return '正在编辑文件'
    case 'search': return '正在搜索'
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
  return files.map(file => ({ title, shell, edit, file, status, kind, output: tool.output }))
}
type Item = ReturnType<typeof toolRows>[number]

function toolIcon(item: Item) {
  if (item.edit) return Pencil
  if (!isWindows || item.shell) return SquareTerminal
  return item.kind === 'read' ? FileText : item.kind === 'search' ? Search : Wrench
}

function Tool({ item, single }: { item: Item; single?: boolean }) {
  const { title, shell, edit, file, status, output } = item
  const Icon = toolIcon(item)
  const label = status === '完成' ? (shell ? '已运行' : edit ? '已编辑' : isWindows ? '' : '已完成') : status
  const detail = file?.path ?? title
  const preview = edit && title === 'Editing files' ? '文件' : title
  return <details className={single ? 'toolGroup' : 'tool'}>
    <summary title={detail} className={isWindows && status === '失败' ? 'toolFailed' : undefined}>
      <Icon size={15} />
      <span className="toolTitle">
        {label && <span className={status === '失败' ? 'toolError' : undefined}>{label} </span>}
        {file ? <span className="toolFile">{file.path.split(/[\\/]/).pop()}</span> : preview}
        {file?.stats && ` +${file.stats.added} -${file.stats.removed}`}
      </span>
      {isWindows && <ChevronRight size={14} />}
    </summary>
    <div className="toolPanel">
      <div>{shell ? 'Shell' : '工具详情'}</div>
      <pre>{shell && '$ '}{detail}{output && <span>{'\n'}{output}</span>}</pre>
      {status && <div className={status === '失败' ? 'toolError' : ''}>
        {status === '完成' ? <><Check size={14} />成功</> : status}
      </div>}
    </div>
  </details>
}

const active = (item: Item) => item.status === '执行中' || item.status === '准备中'

function summary(items: Item[], cwd: string) {
  if (isWindows && items.every(item => item.kind === 'read')) return `读取文件 ${items.length} 次`
  if (isWindows && items.every(item => item.kind === 'search')) return `搜索 ${items.length} 次`
  const commands = items.filter(item => item.shell)
  const edits = items.filter(item => item.edit)
  if (commands.length + edits.length !== items.length) return items.length + ' 次工具调用'

  const parts = []
  if (edits.length) {
    const paths = new Set(edits.map(item => {
      if (!isWindows || !item.file) return item.file?.path
      return editPath(item.file.path, cwd).key
    }))
    if (!paths.has(undefined) && (!isWindows || edits.every(item => item.status === '完成'))) parts.push(`编辑了 ${paths.size} 个文件`)
    else parts.push(`${edits.length} 次编辑`)
  }
  if (commands.length) {
    const prefix = commands.some(active) ? '正在执行 ' : commands.some(c => c.status === '未完成') ? '' : '执行了 '
    parts.push(prefix + commands.length + ' 条命令')
  }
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

  const failed = items.filter(item => item.status === '失败').length
  const Icon = isWindows ? (items.every(item => item.kind === items[0].kind) ? toolIcon(items[0]) : Wrench)
    : items.some(item => item.edit) ? Pencil : SquareTerminal
  return <details className="toolGroup">
    <summary>
      <Icon size={15} />
      <span className="toolTitle">{summary(items, cwd)}</span>
      {failed > 0 && <span className="toolError">{failed} 次失败</span>}
      <ChevronRight size={14} />
    </summary>
    <div className="toolList">
      {items.map((item, index) => <Tool key={index} item={item} />)}
    </div>
  </details>
}
