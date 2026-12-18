import type { State } from './shared.js'

type Run = { at: number; task?: string; note?: string }
export type Schedule = {
  id: string
  title: string
  project: string
  agent: string
  text: string
  time: string
  day: number // -1 daily, -2 weekdays, 0-6 local day of week
  enabled: boolean
  next: number
  zone: string
  history: Run[]
  lastTask?: string
}

type Scheduler = {
  state: State
  quitting: boolean
  save(): void
  command(op: string, data: object): Promise<string>
}

function nextRun({ day, time }: Schedule, now: number) {
  const [hour, minute] = time.split(':').map(Number)
  const date = new Date(now)
  date.setHours(hour, minute, 0, 0)
  while (date.getTime() <= now || (day === -2 ? [0, 6].includes(date.getDay()) : day >= 0 && date.getDay() !== day)) {
    date.setDate(date.getDate() + 1)
    date.setHours(hour, minute, 0, 0)
  }
  return date.getTime()
}
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

function validate(state: State, item: Schedule) {
  if (!state.projects.some(p => p.id === item.project && p.id !== 'sample')) throw Error('请选择本地项目。')
  if (!state.agents.some(a => a.id === item.agent)) throw Error('请选择可用的 Agent。')
  if (!Number.isInteger(item.day) || item.day < -2 || item.day > 6 ||
      typeof item.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.time)) {
    throw Error('请选择有效的重复周期和时间。')
  }
}

export function editSchedule(state: State, d: Partial<Schedule> & { action: string }, now = Date.now()) {
  const schedules = state.schedules ??= []
  const existing = schedules.find(s => s.id === d.id)
  if (!existing && (d.id || d.action !== 'save')) throw Error('找不到此定时任务。')
  if (existing && d.action === 'delete') {
    schedules.splice(schedules.indexOf(existing), 1)
    return existing.id
  }
  if (existing && d.action === 'toggle') {
    if (!existing.enabled) validate(state, existing)
    existing.enabled = !existing.enabled
    existing.zone = localZone()
    existing.next = existing.enabled ? nextRun(existing, now) : 0
    return existing.id
  }
  if (d.action !== 'save' || !d.title?.trim() || !d.text?.trim()) throw Error('请填写名称和指令。')
  const item: Schedule = {
    id: existing?.id ?? crypto.randomUUID(),
    title: d.title.trim().slice(0, 100),
    text: d.text.trim(),
    agent: d.agent ?? '',
    project: d.project ?? '',
    day: d.day ?? -1,
    time: d.time ?? '',
    enabled: existing?.enabled ?? true,
    next: 0,
    zone: localZone(),
    history: existing?.history ?? [],
    lastTask: existing?.lastTask,
  }
  validate(state, item)
  if (item.enabled) item.next = nextRun(item, now)
  if (existing) Object.assign(existing, item)
  else schedules.unshift(item)
  return item.id
}

function recordRun(item: Schedule, run: Run) {
  item.history.unshift(run)
  item.history.length = Math.min(item.history.length, 20)
}

export async function tickSchedules(engine: Scheduler, now = Date.now()) {
  if (engine.quitting || !engine.state.schedules?.length) return
  const zone = localZone()
  for (const item of [...engine.state.schedules]) {
    if (engine.quitting) return
    if (!item.enabled || !engine.state.schedules.includes(item)) continue
    if (zone !== item.zone) {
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
    // Advance before dispatch so overlapping ticks and restarts cannot duplicate a run.
    const run: Run = { at: item.next }
    item.next = nextRun(item, now)
    recordRun(item, run)
    const previous = engine.state.tasks.find(t => t.id === item.lastTask)
    if (previous && !['done', 'review', 'failed'].includes(previous.phase)) {
      run.note = '上次任务尚未结束，已跳过'
    } else {
      run.note = '正在创建任务'
      engine.save()
      try {
        validate(engine.state, item)
        run.task = await engine.command('create', {
          title: item.title, project: item.project, agent: item.agent, text: item.text,
          workflow: { executor: item.agent, codexMode: 'workspace-write' },
        })
        item.lastTask = run.task
        delete run.note
      } catch (error) {
        run.note = error instanceof Error ? error.message : '无法创建任务'
        item.enabled = false
        item.next = 0
      }
    }
    if (!engine.quitting) engine.save()
  }
}
