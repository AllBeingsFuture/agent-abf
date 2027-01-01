import { useState } from 'react'
import {
  Archive, Check, ChevronRight, ClipboardCheck, Copy, Download, FileDiff, FileInput, FileText, FolderOpen,
  FolderPlus, GitBranch, Globe, Hammer, History, Package, Pencil, Search, SquareTerminal, TestTube,
  Trash2, Users, Wrench, type LucideIcon,
} from 'lucide-react'
import type { Message } from '../desktop/shared'
import { commandActions, inputActions, mcpAction, type ToolAction } from '../desktop/toolActions'
import { isWindows } from './platform'

const actions: Record<ToolAction, [string, LucideIcon]> = {
  read: ['读取文件', FileText], list: ['查看目录', FolderOpen], search: ['搜索内容', Search],
  edit: ['编辑文件', Pencil], write: ['写入文件', Pencil], text: ['处理文本', FileText],
  mkdir: ['创建目录', FolderPlus], copy: ['复制文件', Copy], move: ['移动文件', FileInput], delete: ['删除文件', Trash2],
  curl: ['发起网络请求', Globe], request: ['发起网络请求', Globe],
  download: ['下载文件', Download], fetch: ['获取内容', Globe],
  version: ['查看版本', SquareTerminal], help: ['查看帮助', SquareTerminal],
  git: ['执行 Git 命令', GitBranch], status: ['查看 Git 状态', GitBranch],
  log: ['查看提交记录', History], diff: ['对比改动', FileDiff],
  check: ['检查类型', ClipboardCheck], lint: ['检查代码', ClipboardCheck], test: ['运行测试', TestTube],
  build: ['构建项目', Hammer], install: ['安装依赖', Package], script: ['执行脚本', SquareTerminal],
  context: ['访问上下文归档', Archive], contextRead: ['读取上下文', Archive], contextSearch: ['搜索上下文', Search],
  checkpoint: ['处理检查点', Archive], batch: ['批量执行命令', SquareTerminal],
  agents: ['查看团队成员', Users], team: ['调用团队工具', Users], mcp: ['调用 MCP 工具', Wrench],
  run: ['运行命令', SquareTerminal], think: ['思考', Wrench],
}

// Existing transcripts encode ACP status in the final suffix, not in the title.
export function toolInfo(tool: Message) {
  const match = tool.text.match(/ · (完成|失败|准备中|执行中)$/)
  const title = match ? tool.text.slice(0, match.index) : tool.text
  // Older transcripts tagged MCP calls as execute or other.
  const mcp = tool.toolKind === 'mcp' ? mcpAction(title) ?? 'mcp'
    : (!tool.toolKind || tool.toolKind === 'execute' || tool.toolKind === 'other') && mcpAction(title)
  const legacy = !mcp && !tool.toolKind ? commandActions(title) : undefined
  const kind = mcp ? 'mcp' : tool.toolKind ?? (legacy?.length ? 'execute' : undefined)
  return { title, status: match?.[1], kind, shell: kind === 'execute', edit: kind === 'edit', mcp, legacy }
}

function describeTool(tool: Message) {
  const { mcp, legacy, ...info } = toolInfo(tool)
  const { title, kind, shell } = info
  let ids: ToolAction[] = []
  if (mcp) ids = inputActions(title, tool.toolArgs) ?? [mcp]
  else if (shell) ids = legacy ?? commandActions(title)
  else if (kind === 'read' && title.startsWith('List files')) ids = ['list']
  else if (kind && Object.hasOwn(actions, kind)) ids = [kind as ToolAction]
  if (shell && ids[0] === 'run') ids = []
  const description = ids.map(id => actions[id][0] + (mcp && id === 'curl' ? '（curl）' : '')).join('、')
  const icon = ids.length ? actions[ids[0]][1] : shell ? SquareTerminal : Wrench
  return { ...info, description, icon }
}

function argumentPreview(args: Message['toolArgs']) {
  if (!args) return ''
  const text = args.intent || args.command || args.commands || args.code || args.queries || args.query ||
    args.pattern || args.file || args.path || args.file_path || args.url || args.action || args.source
  return text ? ' · ' + text.trim().split('\n', 1)[0] : ''
}

export function toolAction(tool: Message) {
  const { title, description, shell, kind } = describeTool(tool)
  if (kind === 'mcp') return '正在' + description + ' · ' + title + argumentPreview(tool.toolArgs)
  return description ? '正在' + description : shell ? '正在运行命令' : title || '正在调用工具'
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
  const info = describeTool(tool)
  const { edit, status: reported } = info
  const status = ended && (reported === '执行中' || reported === '准备中') ? '未完成' : reported
  const files = edit && tool.toolEdits?.length && (status === '完成' || isWindows) ? tool.toolEdits : [undefined]
  return files.map(file => ({ ...info, file, status, tool }))
}
type Item = ReturnType<typeof toolRows>[number]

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
  const Icon = item.icon
  const label = status === '完成' ? (shell ? '已运行' : edit ? '已编辑' : mcp ? '已调用' : isWindows ? '' : '已完成') : status
  const detail = file?.path ?? title
  const preview = edit && title === 'Editing files' ? '文件' : title + argumentPreview(toolArgs)
  const error = failed && output && errorPreview(output)
  return <details className={single ? 'toolGroup' : 'tool'} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary title={file ? detail : preview} className={failed ? 'toolFailed' : undefined}>
      <Icon size={15} />
      <span className="toolDescription">
        <span className="toolTitle">
          {item.description && !edit && <span className="toolAction">{item.description} · </span>}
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
  const common = items.every(item => item.description === items[0].description) ? items[0].description : ''
  if (isWindows && common && items.every(item => item.kind === 'read')) return common + ' ' + items.length + ' 次'
  if (isWindows && items.every(item => item.kind === 'search')) return `搜索 ${items.length} 次`
  const commands = items.filter(item => item.shell)
  const edits = items.filter(item => item.edit)
  const others = items.length - commands.length - edits.length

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
    const running = commands.filter(c => c.status === '执行中').length
    const pending = commands.filter(c => c.status === '准备中').length
    const progress = [running && running + ' 条执行中', pending && pending + ' 条准备中'].filter(Boolean)
    const prefix = progress.length || commands.some(c => c.status === '未完成') ? '' : '执行了 '
    parts.push(prefix + commands.length + ' 条命令' + (progress.length ? '（' + progress.join('，') + '）' : ''))
  }
  if (others) parts.push(others + ' 次工具调用')
  if (common && !edits.length) return common + ' · ' + parts.join('，')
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
  const Icon = items.every(item => item.icon === items[0].icon) ? items[0].icon
    : items.some(item => item.edit) ? Pencil : items.every(item => item.shell) ? SquareTerminal : Wrench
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
