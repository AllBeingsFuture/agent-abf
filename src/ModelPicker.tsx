import { useRef, useState, useLayoutEffect } from 'react'
import { Check, ChevronRight, Infinity as InfinityIcon, LoaderCircle } from 'lucide-react'
import type { Choice, Task, SessionControl } from '../desktop/shared'
import './model-picker.css'

const levels = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent', 'off'])
function levelName({ id, name }: Choice) {
  const level = id.toLowerCase()
  if (levels.has(level)) return level
  const label = name.toLowerCase()
  return levels.has(label) ? label : name
}

type Props = {
  task: Pick<Task, 'agent' | 'models' | 'model' | 'controls' | 'session' | 'contextUsage'>
  disabled: boolean
  pending: boolean
  change: (op: string, data: object) => Promise<unknown>
  focusComposer: () => void
}

export function ModelPicker({ task, disabled, pending, change, focusComposer }: Props) {
  const panel = useRef<HTMLDivElement>(null)
  const [list, showList] = useState(false)
  const [preview, setPreview] = useState<string>()
  const models = task.models ?? []
  const [saving, setSaving] = useState<{ key: string; value: string }>()
  const efforts = task.controls?.filter(c => c.kind === 'reasoning')
    .map(c => saving?.key === c.key ? { ...c, value: saving.value } : c) ?? []
  const missing = task.agent === 'codex' && task.session && task.controls == null
  const showModels = list || !efforts.length
  function focusPanel() {
    const root = panel.current
    if (!root?.matches(':popover-open')) return
    const active = root.querySelector<HTMLElement>('.modelList [aria-pressed=true], .effortDial input:enabled')
      ?? root.querySelector('button:enabled')
    active?.focus({ preventScroll: true })
    active?.scrollIntoView({ block: 'nearest' })
  }
  useLayoutEffect(focusPanel, [showModels, pending])
  if (!models.length && !efforts.length) return null
  const model = models.find(m => m.id === task.model)?.name ?? task.model
  const effort = efforts.map(c =>
    levelName(c.options.find(o => o.id === c.value) ?? { id: c.value, name: c.value })
  ).join(' · ')
  const label = [model, effort].filter(Boolean).join(' · ') || '选择模型'

  async function setEffort(control: SessionControl, value: string) {
    if (disabled || pending || control.value === value) return
    const data = { key: control.key, value }
    setSaving(data)
    try {
      await change('config', data)
    } finally {
      setSaving(undefined)
    }
  }

  function chooseModel(modelId: string) {
    panel.current?.hidePopover()
    focusComposer()
    if (modelId !== task.model && !disabled && !pending) void change('model', { model: modelId })
  }

  const ctx = task.contextUsage
  const usage = ctx && ctx.size > 0 ? Math.min(1, ctx.used / ctx.size) : undefined
  return <>
    <span className="modelUsage" title={usage == null ? '等待 Agent 上报上下文用量' : '上下文已用 ' + Math.round(usage * 100) + '%'}>
      {pending ? <LoaderCircle size={14} className="modelSpinner" /> :
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" strokeWidth="2.5" aria-hidden="true">
          <circle cx="8" cy="8" r="6" stroke="currentColor" opacity=".3" />
          <circle cx="8" cy="8" r="6" stroke="currentColor" pathLength="1"
            strokeDasharray={`${usage ?? 0} 1`} transform="rotate(-90 8 8)" />
        </svg>}
    </span>
    <button className="modelTrigger" popoverTarget="modelSettings"
      title={disabled ? '当前任务处理中，结束后可切换' : label}
      aria-label={'模型设置 · ' + label} disabled={disabled || pending} aria-busy={pending}>
      <span>{model || (models.length ? '选择模型' : '思考强度')}</span>
      {effort && <small>{effort}</small>}
    </button>
    <div id="modelSettings" ref={panel} popover="auto" aria-label="模型设置" role="group"
      onToggle={e => {
        setPreview(undefined)
        if (e.newState !== 'open') return showList(false)
        if (missing) void change('loadControls', {})
        focusPanel()
      }}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          if (list && efforts.length) {
            e.preventDefault()
            showList(false)
          }
          return
        }
        if (!showModels || e.target instanceof HTMLInputElement) return
        const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.modelList button:enabled'))
        const i = buttons.findIndex(b => b === e.target)
        const n = buttons.length
        if (!n) return
        const keys: Record<string, number> = { ArrowDown: i + 1, ArrowUp: i + n - 1, Home: 0, End: n - 1 }
        if (Object.hasOwn(keys, e.key)) {
          e.preventDefault()
          buttons[keys[e.key] % n].focus()
        }
      }}>
      {showModels ? <>
        {list && efforts.length > 0
          ? <button className="modelBack" onClick={() => showList(false)}>‹ 返回</button>
          : <strong>{pending && missing ? '正在读取模型设置…' : '模型'}</strong>}
        <div className="modelList">
          {models.map(m => <button key={m.id} aria-pressed={m.id === task.model}
            disabled={disabled || pending} onClick={() => chooseModel(m.id)}>
            <span>{m.name}{m.description && <small title={m.description}>{m.description}</small>}</span>
            {m.id === task.model && <Check size={16} />}
          </button>)}
        </div>
      </> : <div className="effortPanel">
        <output>{preview ?? effort}</output>
        {!!models.length && <button className="modelName" disabled={disabled || pending}
          onClick={() => showList(true)}><span>{model || '选择模型'}</span><ChevronRight size={14} /></button>}
        {efforts.map(c => <EffortDial key={c.key + c.value} control={c} disabled={disabled || pending}
          preview={setPreview} commit={value => void setEffort(c, value)} />)}
      </div>}
    </div>
  </>
}

function EffortDial({ control, disabled, preview, commit }: {
  control: SessionControl
  disabled: boolean
  preview: (name?: string) => void
  commit: (id: string) => void
}) {
  const persistent = control.options.find(o => levelName(o) === 'persistent')
  const stops = persistent ? [...control.options.filter(o => o !== persistent), persistent] : control.options
  const index = stops.findIndex(o => o.id === control.value)
  const [draft, setDraft] = useState<number>()
  const dragging = useRef(false)
  const position = draft ?? Math.max(0, index)
  const selected = stops[position]
  const infinite = !!persistent && selected === persistent
  const fraction = position / Math.max(1, stops.length - 1)
  function reset() {
    dragging.current = false
    setDraft(undefined)
    preview()
  }
  return <div className="effortDial">
    {selected && <div className="effortTrack">
      <div className="effortFill" style={{width: `calc(${fraction * 100}% + ${12 - fraction * 24}px)`}} />
      <div className="effortDots">{stops.map(o => <i key={o.id} />)}</div>
      <input aria-label="思考强度" type="range" step={1} min={0} max={stops.length - 1}
        value={position} disabled={disabled || stops.length < 2}
        aria-valuetext={levelName(selected)}
        title={selected.description || levelName(selected)}
        onPointerDown={e => {
          dragging.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onChange={e => {
          const next = e.currentTarget.valueAsNumber
          setDraft(next)
          preview(levelName(stops[next]))
        }}
        onPointerUp={e => {
          if (dragging.current) commit(stops[e.currentTarget.valueAsNumber].id)
          reset()
        }}
        onPointerCancel={reset}
        onKeyDown={e => {
          const last = stops.length - 1
          const keys: Record<string, number> = {
            ArrowLeft: position - 1, ArrowDown: position - 1, ArrowRight: position + 1, ArrowUp: position + 1,
            Home: 0, End: last, PageUp: last, PageDown: 0,
          }
          if (!Object.hasOwn(keys, e.key)) return
          e.preventDefault()
          const next = Math.max(0, Math.min(last, Math.round(keys[e.key])))
          setDraft(next)
          preview(levelName(stops[next]))
        }}
        onKeyUp={e => {
          if (draft != null && /^(Arrow|Home|End|Page)/.test(e.key)) {
            commit(selected.id)
            reset()
          }
        }}
        onBlur={reset} />
    </div>}
    <button aria-label="persistent" className="persistent"
      title={persistent ? 'persistent' : 'persistent（当前模型未提供持续思考）'}
      aria-pressed={infinite} disabled={disabled || !persistent || stops.length < 2}
      onClick={() => {
        if (persistent) commit(infinite ? (stops.find(o => o.id === 'medium') ?? stops[0]).id : persistent.id)
      }}>
      <InfinityIcon size={16} strokeWidth={1.7} />
    </button>
  </div>
}
