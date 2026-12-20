import { useEffect, useState, type ReactNode } from 'react'
import { ChevronRight, MonitorCheck } from 'lucide-react'
import { browserReply } from '../desktop/browserCompletion'
import type { Message, Task, TurnTiming } from '../desktop/shared'

const boundary = (m: Message) => m.role === 'user' || m.turn || m.rewound
const notice = (m: Message) => m.role === 'system' && !m.compact

// Keep absolute message indices even when the first visible page cuts through
// a turn. Only the last answer of a completed turn gets reply actions.
export function* conversationTurns({ messages, phase }: Task, start: number) {
  let origin = start
  while (origin > 0 && !boundary(messages[origin])) origin--
  // An injected user message stays visible, but shares the current turn.
  // Queued follow-ups receive their own clock when the next prompt starts.
  let timing: TurnTiming | undefined
  for (let i = origin - 1; i >= 0 && !messages[i].rewound; i--) {
    if (messages[i].turn) { timing = messages[i].turn; break }
  }
  while (origin < messages.length) {
    let end = origin + 1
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
    {finished != null && !seconds ? '<1' : seconds % 60}秒</>
}

export function TurnWork({ timing, expanded, children }: {
  timing?: TurnTiming; expanded: boolean; children: ReactNode[]
}) {
  const elapsed = timing && (!timing.interrupted || timing.finished != null) && <Elapsed {...timing} />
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
