import { Check, ChevronRight, Pencil, SquareTerminal } from 'lucide-react'
import type { Message } from '../desktop/shared'

function toolRows(tool: Message) {
  const match = tool.text.match(/ · (完成|失败|准备中|执行中)$/)
  const title = match ? tool.text.slice(0, match.index) : tool.text
  const shell = tool.toolKind ? tool.toolKind === 'execute'
    : /^(rg|git|ls|sed|cat|curl|npm|node|python3?|find|head|tail|pwd|cd|echo|printf|bash|zsh|sh|grep|mkdir|diff)\b/.test(title)
  const edit = tool.toolKind === 'edit'
  const status = match?.[1]
  const files = edit && tool.toolEdits?.length && status === '完成' ? tool.toolEdits : [undefined]
  return files.map(file => ({ title, shell, edit, file, status, output: tool.output }))
}
type Item = ReturnType<typeof toolRows>[number]

function Tool({ item, single }: { item: Item; single?: boolean }) {
  const { title, shell, edit, file, status, output } = item
  const Icon = edit ? Pencil : SquareTerminal
  const label = status === '完成' ? (shell ? '已运行' : edit ? '已编辑' : '已完成') : status
  const detail = file?.path ?? title
  const preview = edit && title === 'Editing files' ? '文件' : title
  return <details className={single ? 'toolGroup' : 'tool'}>
    <summary title={detail}>
      <Icon size={15} />
      <span className="toolTitle">
        {label && <span className={status === '失败' ? 'toolError' : undefined}>{label} </span>}
        {file ? <span className="toolFile">{file.path.split('/').pop()}</span> : preview}
        {file?.stats && ` +${file.stats.added} -${file.stats.removed}`}
      </span>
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

function summary(items: Item[]) {
  const commands = items.filter(item => item.shell)
  const edits = items.filter(item => item.edit)
  if (commands.length + edits.length !== items.length) return items.length + ' 次工具调用'

  const parts = []
  if (edits.length) {
    const paths = new Set(edits.map(item => item.file?.path))
    if (!paths.has(undefined)) parts.push(`编辑了 ${paths.size} 个文件`)
    else parts.push(`${edits.length} 次编辑`)
  }
  if (commands.length) parts.push((commands.some(active) ? '正在执行 ' : '执行了 ') + commands.length + ' 条命令')
  return parts.join('，')
}

export function ToolGroup({ tools }: { tools: Message[] }) {
  const items = tools.flatMap(toolRows)
  if (items.length === 1) return <Tool item={items[0]} single />

  const failed = items.filter(item => item.status === '失败').length
  const Icon = items.some(item => item.edit) ? Pencil : SquareTerminal
  return <details className="toolGroup">
    <summary>
      <Icon size={15} />
      <span className="toolTitle">{summary(items)}</span>
      {failed > 0 && <span className="toolError">{failed} 次失败</span>}
      <ChevronRight size={14} />
    </summary>
    <div className="toolList">
      {items.map((item, index) => <Tool key={index} item={item} />)}
    </div>
  </details>
}
