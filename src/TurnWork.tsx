import { useEffect, useState, type ReactNode } from 'react'
import { ChevronRight, FileText, Files, MonitorCheck, CircleAlert, CircleDashed } from 'lucide-react'
import { editPath, toolAction, toolInfo } from './ToolGroup'
import { isWindows } from './platform'
import { browserReply } from '../desktop/browserCompletion'
import type { Message, Task, TurnTiming } from '../desktop/shared'

const boundary = (m: Message) => m.role === 'user' || m.turn || m.rewound
const notice = (m: Message) => m.role === 'system' && !m.compact

// The hidden prefix is stable as the stream grows. Cache indices only, so
// timing.finished and interrupted still come from the newest snapshot.
export function turnPrefix(messages: Message[], start: number) {
  let origin = -1, clock = -1
  for (let i = start - 1; i >= 0; i--) {
    const m = messages[i]
    if (origin < 0 && boundary(m)) origin = i
    if (m.turn) { clock = i; break }
    if (m.rewound) break
  }
  return { origin: Math.max(0, origin), clock }
}

// Keep absolute message indices even when the first visible page cuts through
// a turn. Only the last answer of a completed turn gets reply actions.
export function* conversationTurns({ messages, phase }: Task, start: number, prefix = turnPrefix(messages, start)) {
  let origin = messages[start] && boundary(messages[start]) ? start : prefix.origin
  let timing = messages[prefix.clock]?.turn
  while (origin < messages.length) {
    let end = Math.max(start, origin) + 1
    while (end < messages.length && !boundary(messages[end])) end++
    if (messages[origin].turn || messages[origin].rewound) timing = messages[origin].turn
    const continues = timing && messages[end]?.role === 'user' && !messages[end].turn
    const latest = end === messages.length
    const complete = timing ? timing.finished != null && !timing.interrupted
      : !latest || phase === 'review' || phase === 'done'
    let from = Math.max(start, origin)
    // Keep the request and leading system notices visible above the work.
    while (from < end && (messages[from].role === 'user' || notice(messages[from]))) from++
    let final = -1
    if (complete && !continues) {
      for (let i = end - 1; i >= from; i--) {
        if (messages[i].role === 'agent' && browserReply(messages[i]).text.trim()) { final = i; break }
      }
    }
    // A failure can arrive after the user has closed the running details.
    let workEnd = final < 0 ? end : final
    while (final < 0 && workEnd > from && notice(messages[workEnd - 1])) workEnd--
    const expanded = final < 0 && !(complete && continues)
    yield { origin, from, workEnd, end, timing: continues ? undefined : timing, final, latest, expanded }
    origin = end
  }
}

export function BrowserCompletions({ titles }: { titles: string[] }) {
  return titles.map((title, i) => <div key={i} className="browserCompletion">
    <MonitorCheck size={15} aria-label="电脑操作完成" /><span>{title}</span>
  </div>)
}

function Elapsed({ started, finished }: TurnTiming) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (finished != null) return
    let timer: number
    function tick() {
      const time = Date.now()
      setNow(time)
      timer = window.setTimeout(tick, 1000 - Math.max(0, time - started) % 1000)
    }
    tick()
    return () => clearTimeout(timer)
  }, [started, finished])
  const seconds = Math.max(0, Math.floor(((finished ?? now) - started) / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  return <>用时 {hours > 0 && hours + '小时 '}{minutes > 0 && minutes + '分钟 '}
    {(isWindows || finished != null) && !seconds ? '<1' : seconds % 60}秒</>
}

type Edit = NonNullable<Message['toolEdits']>[number]
type ChangedFile = { name: string; local?: string; stats?: Edit['stats'] }

export function turnActivity(task: Task, from: number, end: number, latest: boolean, live: boolean) {
  const files = new Map<string, ChangedFile>()
  let tools = 0, failed = 0, currentTool: Message | undefined
  for (let i = from; i < end; i++) {
    const message = task.messages[i]
    if (message.role !== 'tool') continue
    const { status } = toolInfo(message)
    tools++
    if (status === '失败') failed++
    if (live && (status === '执行中' || status === '准备中')) currentTool = message
    if (message.toolKind !== 'edit' || status !== '完成') continue
    for (const edit of message.toolEdits ?? []) {
      const { name, local, key } = editPath(edit.path, task.cwd)
      if (!name) continue
      // Keep the first spelling for display/open. Repeated edits are not a net diff.
      const previous = files.get(key)
      if (previous) delete previous.stats
      else files.set(key, { name, local, stats: edit.stats })
    }
  }
  const steps = latest ? (task.progress?.length ? task.progress : task.plans?.findLast(p => p.entries?.length)?.entries) : undefined
  const done = steps?.filter(s => s.status === 'completed').length ?? 0
  const current = live && (task.testRun?.status === 'running' ? '正在运行测试' :
    steps?.find(s => s.status === 'in_progress')?.content || (currentTool ? toolAction(currentTool) :
      task.messages[end - 1]?.role === 'agent' ? '正在回复' : '正在思考'))
  return { tools, failed, files, steps, done, current, live, waiting: latest && task.questions.length > 0 }
}

type Activity = ReturnType<typeof turnActivity>

export function TurnFiles({ files, open }: { files: Activity['files']; open: (path: string) => void }) {
  const rows = [...files.values()]
  return <details className="turnFiles">
    <summary><Files size={15}/>已修改 {files.size} 个文件<ChevronRight size={14}/></summary>
    {rows.map(({ name, local, stats }) => {
      const content = <><FileText size={14}/><span>{name}</span>
        {stats && <small><ins>+{stats.added}</ins><del>−{stats.removed}</del></small>}</>
      return local ? <button key={name} title={'打开 ' + name} onClick={() => open(local)}>{content}</button>
        : <div key={name} title={name}>{content}</div>
    })}
  </details>
}

function WorkLabel({ activity, elapsed }: { activity: Activity; elapsed: ReactNode }) {
  const { current, steps, done, live, tools, failed } = activity
  const label = current || (live ? '正在思考' : tools ? `${tools} 次操作` : '执行记录')
  return <>
    <ChevronRight size={14} />
    <span className="workLabel" role={live ? 'status' : undefined} title={label}>{label}</span>
    {live && !!steps?.length && <span className="workSteps">
      <progress max={steps.length} value={done} aria-label="已完成步骤" />{done}/{steps.length}
    </span>}
    {failed > 0 && <span className="workWarning" title="展开查看未成功的工具调用"><CircleAlert size={13}/>{failed} 次失败</span>}
    {elapsed && <span className="workDuration">{elapsed}</span>}
  </>
}

export function TurnWork({ timing, expanded, children, activity }: {
  timing?: TurnTiming; expanded: boolean; children: ReactNode[]; activity?: Activity
}) {
  const elapsed = timing && (!timing.interrupted || timing.finished != null) &&
    (!activity || activity.live || timing.finished != null) && <Elapsed {...timing} />
  if (activity) {
    const showTime = activity.live || (timing?.finished != null && timing.finished - timing.started >= 1000)
    if (!children.length) return activity.live ? <div className="turnTime thinking">
      <CircleDashed size={15}/><span role="status">{activity.current || '正在思考'}</span>
      {elapsed && <span className="workDuration">{elapsed}</span>}
    </div> : null
    // Reset a manually expanded live log once when its final answer arrives.
    return <details key={timing?.finished} className="turnWork" open={expanded && !activity.waiting}>
      <summary className={'turnTime' + (activity.live ? ' thinking' : '')}>
        <WorkLabel activity={activity} elapsed={showTime && elapsed}/>
      </summary>
      {children}
    </details>
  }
  if (!children.length) return elapsed && <div className="turnTime">{elapsed}</div>
  return <details className="turnWork" open={expanded}>
    <summary className="turnTime">{elapsed || '执行过程'}<ChevronRight size={15} /></summary>
    {children}
  </details>
}

const clock = new Intl.DateTimeFormat('zh-CN', { weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function CompletionTime({ at }: { at: number }) {
  const date = new Date(at)
  return <time dateTime={date.toISOString()} title={date.toLocaleString('zh-CN')}>{clock.format(date)}</time>
}
