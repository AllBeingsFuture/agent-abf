import type { Phase, State, Task, Workflow } from './shared.js'
import { initialCodexMode } from './permissions.js'
import { localZone, nextRun } from './scheduleTime.js'

type Run = { at: number; task?: string; note?: string; manual?: boolean; continued?: boolean; phase?: Phase }
export type Schedule = {
  id: string
  title: string
  project: string
  agent: string
  // Empty selects the agent default. Older Codex schedules can retain a pinned custom channel.
  channel?: string
  text: string
  time: string
  day: number // -1 daily, -2 weekdays, -3 chosen days, 0-6 day of week in the selected time zone
  weekdays?: number[]
  enabled: boolean
  next: number
  zone: string
  fixedZone?: boolean
  continueLast?: boolean
  readOnly?: boolean
  history: Run[]
  lastTask?: string
}

type Scheduler = {
  state: State
  quitting: boolean
  save(): void
  command(op: string, data: object, desktop?: boolean): Promise<string>
  taskChannel?(task: Pick<Task, 'agent' | 'workflow'>): { id: string; validate?: () => Promise<void> } | undefined
  busy?: Set<string>
  jobs?: Set<string>
  hasLiveSession?(task: Task): boolean
}

const dispatching = new WeakSet<Schedule>()

function validate(state: State, item: Schedule) {
  if (!state.projects.some(p => p.id === item.project && p.id !== 'sample' && !p.removed)) throw Error('请选择可用的本地项目。')
  if (!state.agents.some(a => a.id === item.agent)) throw Error('请选择可用的 Agent。')
  if (!Number.isInteger(item.day) || item.day < -3 || item.day > 6 ||
      typeof item.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.time)) {
    throw Error('请选择有效的重复周期和时间。')
  }
  if (item.day === -3 && (!Array.isArray(item.weekdays) || !item.weekdays.length || item.weekdays.length > 7 ||
      new Set(item.weekdays).size !== item.weekdays.length ||
      item.weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)))
    throw Error('请至少选择一个有效的星期。')
  try {
    if (typeof item.zone !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_+\-/]{0,100}$/.test(item.zone)) throw Error()
    new Intl.DateTimeFormat('en-US', { timeZone: item.zone })
  } catch { throw Error('请选择有效的时区。') }
  if (item.channel == null || item.channel === '') return
  if (item.channel === 'magpie') {
    if (item.agent !== 'codex' && item.agent !== 'claude') throw Error('仅 Codex 和 Claude 支持 Magpie 渠道。')
  } else if (item.agent !== 'codex' || !state.codexChannels?.some(c => c.id === item.channel)) {
    throw Error('此定时任务的渠道不可用，请编辑并重新选择。')
  }
  return item.channel
}

export function editSchedule(state: State, d: Partial<Schedule> & { action: string }, now = Date.now()) {
  const schedules = state.schedules ??= []
  const existing = schedules.find(s => s.id === d.id)
  if (!existing && (d.id || d.action !== 'save')) throw Error('找不到此定时任务。')
  if (existing && dispatching.has(existing)) throw Error('正在分派任务，请稍后重试。')
  if (existing && d.action === 'delete') {
    schedules.splice(schedules.indexOf(existing), 1)
    return existing.id
  }
  if (existing && d.action === 'toggle') {
    if (!existing.enabled) validate(state, existing)
    existing.enabled = !existing.enabled
    if (!existing.fixedZone) existing.zone = localZone()
    existing.next = existing.enabled ? nextRun(existing, now) : 0
    return existing.id
  }
  if (d.action !== 'save' || !d.title?.trim() || !d.text?.trim()) throw Error('请填写名称和指令。')
  const retained = existing && existing.project === d.project && existing.agent === d.agent ? existing.channel ?? '' : ''
  const channel = d.channel === undefined ? retained : d.channel
  if (channel !== '' && channel !== 'magpie' && channel !== retained) throw Error('请选择有效的定时任务渠道。')
  const item: Schedule = {
    id: existing?.id ?? crypto.randomUUID(),
    title: d.title.trim().slice(0, 100),
    text: d.text.trim(),
    agent: d.agent ?? '',
    channel,
    project: d.project ?? '',
    day: d.day ?? -1,
    weekdays: d.day === -3 && Array.isArray(d.weekdays) ? [...d.weekdays] : undefined,
    time: d.time ?? '',
    enabled: existing?.enabled ?? true,
    next: 0,
    fixedZone: d.fixedZone === true,
    zone: d.fixedZone === true ? d.zone ?? '' : localZone(),
    continueLast: d.continueLast === true,
    readOnly: d.readOnly === true,
    history: existing?.history ?? [],
    lastTask: existing?.lastTask,
  }
  validate(state, item)
  if (item.enabled) item.next = nextRun(item, now)
  if (existing) Object.assign(existing, item)
  else schedules.unshift(item)
  return item.id
}

function canContinue(engine: Scheduler, previous: Task, item: Schedule, workflow: Workflow) {
  const live = engine.hasLiveSession?.(previous)
  const mode = previous.controls?.find(c => c.kind === 'mode')?.value
  return item.continueLast && previous.scheduleId === item.id && previous.project === item.project &&
    previous.agent === item.agent && previous.role === 'worker' && !!previous.cwd && !!previous.session &&
    (live || previous.supportsResume === true) &&
    !previous.archived && !previous.folded && !previous.parent && !previous.forkContext && !previous.github &&
    ['done', 'review'].includes(previous.phase) &&
    previous.workflow?.channel === workflow.channel && previous.workflow?.claudeChannel === workflow.claudeChannel &&
    previous.workflow?.codexMode === workflow.codexMode &&
    (item.agent === 'codex' ? (mode || initialCodexMode(previous)) === workflow.codexMode
      : (mode ?? '') === (previous.scheduleMode ?? ''))
}

// The public channel list can lag a disconnect. Recheck the live gateway before
// creating a task or sending a prompt to a previously scheduled session.
async function magpieReady(engine: Scheduler, task: Pick<Task, 'agent' | 'workflow'>) {
  if (!engine.state.codexChannels?.some(c => c.id === 'magpie')) return false
  if (!engine.taskChannel) return true
  try {
    const gateway = engine.taskChannel(task)
    if (gateway?.id !== 'magpie') return false
    await gateway.validate?.()
    return engine.taskChannel(task) === gateway
  } catch { return false }
}

function recordRun(item: Schedule, run: Run) {
  item.history.unshift(run)
  item.history.length = Math.min(item.history.length, 20)
}

async function dispatch(engine: Scheduler, item: Schedule, now: number, manual: boolean) {
  if (engine.quitting || dispatching.has(item)) throw Error('正在分派任务，请稍后重试。')
  const previous = engine.state.tasks.find(t => t.id === item.lastTask)
  const busy = () => previous && !previous.archived && (
    !['done', 'review', 'failed', 'paused'].includes(previous.phase) || !!previous.teamInbox?.length ||
    engine.busy?.has(previous.id) || engine.jobs?.has(previous.id))
  if (manual && busy()) throw Error('上次任务尚未结束，请稍后重试。')
  const run: Run = { at: manual ? now : item.next, manual }
  function skip(note: string) {
    run.note = note
    if (manual) throw Error(note)
  }
  if (!manual) item.next = nextRun(item, now)
  recordRun(item, run)
  dispatching.add(item)
  try {
    if (busy()) run.note = '上次任务尚未结束，已跳过'
    else {
      run.note = '正在创建任务'
      engine.save()
      const channel = validate(engine.state, item)
      const workflow: Workflow = {
        executor: item.agent, codexMode: item.readOnly ? 'read-only' : 'workspace-write',
        channel: item.agent === 'codex' ? channel : undefined,
        claudeChannel: item.agent === 'claude' && channel === 'magpie' ? channel : undefined,
      }
      if (channel === 'magpie') {
        const ready = await magpieReady(engine, { agent: item.agent, workflow })
        if (!ready) return skip('Magpie 网关未连接，已跳过本次执行。请在「设置 → Magpie」中连接。')
        if (engine.quitting) return skip('abf 正在退出，已跳过本次执行。')
        if (busy()) return skip('上次任务尚未结束，已跳过')
        validate(engine.state, item)
      }
      if (previous && canContinue(engine, previous, item, workflow)) {
        const last = item.history.find(r => r.task === previous.id)
        if (last) last.phase = previous.phase
        await engine.command('send', { id: previous.id, text: item.text })
        run.task = previous.id
        run.continued = true
      } else {
        run.task = await engine.command('create', {
          title: item.title, project: item.project, agent: item.agent, text: item.text, workflow,
        }, true)
        const task = engine.state.tasks.find(t => t.id === run.task)
        if (task) task.scheduleId = item.id
      }
      item.lastTask = run.task
      delete run.note
    }
  } catch (error) {
    run.note = error instanceof Error ? error.message : '无法创建任务'
    if (manual) throw error
    item.enabled = false
    item.next = 0
  } finally {
    dispatching.delete(item)
    if (!engine.quitting) engine.save()
  }
  return run.task
}

export async function runSchedule(engine: Scheduler, id: string, now = Date.now()) {
  const item = engine.state.schedules?.find(s => s.id === id)
  if (!item) throw Error('找不到此定时任务。')
  return dispatch(engine, item, now, true)
}

export async function tickSchedules(engine: Scheduler, now = Date.now()) {
  if (engine.quitting || !engine.state.schedules?.length) return
  const zone = localZone()
  for (const item of [...engine.state.schedules]) {
    if (engine.quitting) return
    if (!item.enabled || !engine.state.schedules.includes(item) || dispatching.has(item)) continue
    if (!item.fixedZone && zone !== item.zone) {
      item.zone = zone
      item.next = nextRun(item, now)
      engine.save()
      continue
    }
    if (now < item.next) continue
    if (now - item.next >= 60_000) {
      recordRun(item, { at: item.next, note: '错过执行时间，已跳过' })
      // Skip stale runs while keeping an occurrence in the current minute eligible.
      item.next = nextRun(item, now - 60_000)
      if (now < item.next) {
        engine.save()
        continue
      }
    }
    await dispatch(engine, item, now, false)
  }
}
