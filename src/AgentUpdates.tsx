import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Circle, CircleCheck, CircleDot } from 'lucide-react'
import type { Task } from '../desktop/shared'
import { isWindows } from './platform'
import './agent-updates.css'

function Steps({ steps, active }: { steps: Task['progress']; active?: boolean }) {
  if (!steps?.length) return null
  const done = steps.filter(s => s.status === 'completed').length
  const current = !isWindows && steps.find(s => s.status === 'in_progress')
  return <details className="agentPlan" open={active}>
    <summary>
      执行计划{isWindows ? <small>{done}/{steps.length}</small> : ` · ${done}/${steps.length}`}
      {current && <span title={current.content}>{current.content}</span>}
    </summary>
    <progress max={steps.length} value={done} aria-label="已完成步骤" />
    <ol>{steps.map((step, i) => {
      // A stopped agent can leave its last step marked in progress.
      const status = isWindows && !active && step.status === 'in_progress' ? 'pending' : step.status
      const Icon = status === 'completed' ? CircleCheck : status === 'in_progress' ? CircleDot : Circle
      return <li key={i} className={status} title={step.priority === 'high' ? '高优先级' : undefined}>
        <Icon size={14} />{step.content}
      </li>
    })}</ol>
  </details>
}

export function AgentProgress({ task, expandCurrent }: {
  task: Pick<Task, 'progress' | 'plans'>; expandCurrent?: boolean
}) {
  const current = expandCurrent && !task.progress?.length && task.plans?.findLast(p => p.entries?.length)
  return <>
    <Steps steps={task.progress} active={expandCurrent}/>
    {task.plans?.map(p => p.text ? <details key={p.id} className="agentPlan">
      <summary>执行计划</summary><div className="planText">{p.text}</div>
    </details> : <Steps key={p.id} steps={p.entries} active={p === current}/>)}
  </>
}

export function AgentHints({ task, insert }: {
  task: Pick<Task, 'agentNotices' | 'suggestions'>; insert?: (text: string) => void
}) {
  return <>
    {task.agentNotices?.map((n, i) => <aside key={i} className={'agentHint ' + n.severity}>
      <b>{n.title}</b>{n.description && <div>{n.description}</div>}
    </aside>)}
    {insert && !!task.suggestions?.length && <div className="agentHints">
      {!isWindows && <small>Agent 建议 · 点选加入草稿</small>}
      {task.suggestions.map((text, i) => <button key={i} title={isWindows ? `添加到草稿：${text}` : text} onClick={() => insert(text)}>{text}</button>)}
    </div>}
  </>
}

// A suggestion inserts text. It cannot send a message, run a shell command
// or bypass the usual ACP confirmation flow.
export function useCommandMenu(task: Pick<Task, 'commands'>, text: string, insert: (text: string) => void) {
  const [selected, choose] = useState(0)
  const [dismissed, dismiss] = useState(false)
  const [focused, focus] = useState(false)
  const popup = useRef<HTMLDivElement>(null)
  useEffect(() => { choose(0); dismiss(false) }, [text])
  const query = /^\/[^\s/]*$/.test(text) ? text.slice(1).toLowerCase() : undefined
  const commands = !focused || dismissed || query == null ? [] : (task.commands ?? [])
    .filter(c => c.name.toLowerCase().startsWith(query)).slice(0, 20)
  const index = Math.min(selected, commands.length - 1)
  useEffect(() => {
    popup.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [index])
  function key(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (index < 0 || event.nativeEvent.isComposing || event.shiftKey ||
        !['ArrowUp', 'ArrowDown', 'Escape', 'Tab', 'Enter'].includes(event.key)) return false
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') dismiss(true)
    else if (event.key === 'Tab' || event.key === 'Enter') insert('/' + commands[index].name + ' ')
    else choose((index + commands.length + (event.key === 'ArrowUp' ? -1 : 1)) % commands.length)
    return true
  }
  const menu = index < 0 ? null : <div className="agentCommands" ref={popup} role="listbox" aria-label="Agent 指令">
    {commands.map((c, i) => <button key={c.name} type="button" role="option" tabIndex={-1}
      id={'agent-command-' + i} aria-selected={i === index}
      onMouseDown={e => e.preventDefault()} onClick={() => insert('/' + c.name + ' ')}>
      <b>/{c.name}</b><span>{c.description}</span>{c.hint && <small>{c.hint}</small>}
    </button>)}
  </div>
  return { key, menu, focus, index }
}
