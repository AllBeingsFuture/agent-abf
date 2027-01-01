import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { Message, Schedule, ScheduleLoop as Loop, ScheduleRun as Run, State, Task, Workflow } from './shared.js'
import { initialCodexMode } from './permissions.js'
import { loopContinue, loopPrompt, loopStalled, loopStop } from './prompts.js'
import { runScheduleCheck } from './scheduleCheck.js'
import { localZone, nextRun } from './scheduleTime.js'

type Scheduler = {
  state: State
  quitting: boolean
  save(): void
  command(op: string, data: object, desktop?: boolean, schedule?: Schedule): Promise<string>
  taskChannel?(task: Pick<Task, 'agent' | 'workflow'>): { id: string; validate?: () => Promise<void> } | undefined
  busy?: Set<string>
  jobs?: Set<string>
  hasLiveSession?(task: Task): boolean
}

const dispatching = new WeakSet<Schedule>()
const checks = new WeakMap<Schedule, AbortController>()

function loopSettings(loop: Loop): Loop {
  if (!loop || !Number.isInteger(loop.intervalMinutes) || loop.intervalMinutes < 0 || loop.intervalMinutes > 1440)
    throw Error('循环间隔应为 0 到 1440 之间的整数分钟。')
  if (loop.maxRuns !== undefined && (!Number.isInteger(loop.maxRuns) || loop.maxRuns < 1 || loop.maxRuns > 9999))
    throw Error('最多轮数应为 1 到 9999 之间的整数，留空则不限。')
  if (loop.stopWhen !== undefined && (typeof loop.stopWhen !== 'string' || loop.stopWhen.length > 1000))
    throw Error('停止条件最多可输入 1000 个字符。')
  if (loop.stallLimit !== undefined && (!Number.isInteger(loop.stallLimit) || loop.stallLimit < 1 || loop.stallLimit > 99))
    throw Error('连续无进展的轮数应为 1 到 99 之间的整数，留空则关闭。')
  if (loop.checkCommand !== undefined && (typeof loop.checkCommand !== 'string' || !loop.checkCommand.trim() ||
      loop.checkCommand.length > 2000 || /[\0\r\n\u2028\u2029]/.test(loop.checkCommand)))
    throw Error('验收命令应为非空的单行命令，最多可输入 2000 个字符。')
  const stopWhen = loop.stopWhen?.trim() || undefined
  if (stopWhen && loop.checkCommand) throw Error('请选择 Agent 判断或命令验收中的一种。')
  return { intervalMinutes: loop.intervalMinutes, maxRuns: loop.maxRuns, stopWhen,
    stallLimit: loop.stallLimit, checkCommand: loop.checkCommand?.trim() }
}

function validate(state: State, item: Schedule) {
  if (!state.projects.some(p => p.id === item.project && p.id !== 'sample' && !p.removed)) throw Error('请选择可用的本地项目。')
  if (!state.agents.some(a => a.id === item.agent)) throw Error('请选择可用的 Agent。')
  if (item.readOnly && item.auto && item.agent !== 'codex') throw Error('报告模式仅支持 Codex 多 Agent 自动编排。')
  const channel = item.channel || undefined
  if (channel === 'magpie') {
    if (item.agent !== 'codex' && item.agent !== 'claude') throw Error('仅 Codex 和 Claude 支持 Magpie 渠道。')
  } else if (channel && (item.agent !== 'codex' || !state.codexChannels?.some(c => c.id === channel))) {
    throw Error('此定时任务的渠道不可用，请编辑并重新选择。')
  }
  if (item.loop !== undefined) {
    item.loop = loopSettings(item.loop)
    if (item.readOnly && item.loop.checkCommand) throw Error('报告模式不能执行验收命令。')
    return channel
  }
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
  return channel
}

function pauseLoop(item: Schedule, reason: string) {
  item.enabled = false
  item.next = 0
  item.pauseReason = reason
}

function planNext(item: Schedule, now: number) {
  item.next = 0
  if (item.loop?.maxRuns && (item.loopRuns ?? 0) >= item.loop.maxRuns && item.loopFinishedAt !== undefined && !item.pauseReason)
    pauseLoop(item, '已达到轮数上限')
  if (!item.enabled) return
  if (!item.loop) item.next = nextRun(item, now)
  else if (!item.loopRuns) item.next = now
  else if (item.loopFinishedAt !== undefined) item.next = item.loopFinishedAt + item.loop.intervalMinutes * 60_000
}

function resetProgress(item: Schedule) {
  delete item.stalled
  delete item.lastResult
}

export function editSchedule(state: State, d: Partial<Schedule> & { action: string }, now = Date.now()) {
  const schedules = state.schedules ??= []
  const existing = schedules.find(s => s.id === d.id)
  if (!existing && (d.id || d.action !== 'save')) throw Error('找不到此定时任务。')
  if (existing && dispatching.has(existing)) throw Error('正在分派任务，请稍后重试。')
  if (existing && d.action === 'delete') {
    checks.get(existing)?.abort()
    schedules.splice(schedules.indexOf(existing), 1)
    return existing.id
  }
  if (existing && d.action === 'toggle') {
    if (d.enabled === existing.enabled) return existing.id
    if (!existing.enabled) validate(state, existing)
    existing.enabled = !existing.enabled
    if (existing.loop && existing.enabled && existing.pauseReason) {
      existing.loopRuns = 0
      resetProgress(existing)
      delete existing.loopFinishedAt
      delete existing.pauseReason
    }
    if (!existing.fixedZone) existing.zone = localZone()
    planNext(existing, now)
    return existing.id
  }
  if (d.action !== 'save' || !d.title?.trim() || !d.text?.trim()) throw Error('请填写名称和指令。')
  // An edit must never attach a new command to work already in flight.
  if (existing?.loop && existing.loopRuns && existing.history[0]?.round && !existing.pauseReason && existing.loopFinishedAt === undefined)
    throw Error('请等当前循环任务结束或停止本轮后再编辑。')
  const retained = existing && existing.project === d.project && existing.agent === d.agent ? existing.channel ?? '' : ''
  const channel = d.channel === undefined ? retained : d.channel
  if (channel !== '' && channel !== 'magpie' && channel !== retained) throw Error('请选择有效的定时任务渠道。')
  const item: Schedule = {
    id: existing?.id ?? crypto.randomUUID(),
    title: d.title.trim().slice(0, 100),
    text: d.text.trim(),
    agent: d.agent ?? '',
    auto: d.auto === true,
    channel,
    project: d.project ?? '',
    day: d.day ?? -1,
    weekdays: d.day === -3 && Array.isArray(d.weekdays) ? [...d.weekdays] : undefined,
    time: d.time ?? (d.loop ? '09:00' : ''),
    loop: d.loop,
    loopRuns: d.loop ? existing?.loopRuns ?? 0 : undefined,
    loopFinishedAt: d.loop ? existing?.loopFinishedAt : undefined,
    pauseReason: d.loop ? existing?.pauseReason : undefined,
    enabled: existing?.enabled ?? true,
    next: 0,
    fixedZone: d.fixedZone === true,
    zone: d.fixedZone === true ? d.zone ?? '' : localZone(),
    continueLast: d.continueLast === true || (d.continueLast === undefined && !!d.loop),
    readOnly: d.readOnly === true,
    history: existing?.history ?? [],
    lastTask: existing?.lastTask,
  }
  validate(state, item)
  planNext(item, now)
  if (existing) {
    if (!item.loop?.stallLimit || existing.loop?.stallLimit !== item.loop.stallLimit ||
        existing.loop.checkCommand !== item.loop.checkCommand || existing.loop.stopWhen !== item.loop.stopWhen ||
        existing.text !== item.text || existing.project !== item.project || existing.agent !== item.agent ||
        existing.channel !== item.channel || !!existing.auto !== item.auto || existing.readOnly !== item.readOnly) resetProgress(existing)
    Object.assign(existing, item)
  } else schedules.unshift(item)
  return item.id
}

function canContinue(engine: Scheduler, previous: Task, item: Schedule, workflow: Workflow) {
  if (item.auto && engine.state.tasks.some(child => (child.teamRoot ?? child.parent) === previous.id && !child.archived &&
      (child.agent !== item.agent || child.workflow?.channel !== workflow.workerChannel ||
       child.workflow?.claudeChannel !== workflow.claudeChannel ||
       (child.workflow?.workerChannel != null && child.workflow.workerChannel !== workflow.workerChannel)))) return false
  const live = engine.hasLiveSession?.(previous)
  const mode = previous.controls?.find(c => c.kind === 'mode')?.value
  return item.continueLast && previous.scheduleId === item.id && previous.project === item.project &&
    previous.agent === item.agent && previous.role === 'worker' && !!previous.cwd && !!previous.session &&
    !!previous.auto === !!item.auto && (item.auto ? previous.agentPath === '/root' &&
      previous.workflow?.workerChannel === workflow.workerChannel && previous.workflow?.executor === item.agent : !previous.agentPath) &&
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

// Offline attempts have no task or round. A reserved but unbound round must
// still count, so a crash between save and create never replays that round.
function latestAttempt(item: Schedule, from = 0) {
  return item.history.find((r, i) => i >= from && (r.round || r.task))
}

// Bind before the engine saves and starts the turn.
export function bindScheduledTask(item: Schedule, task: Task) {
  const run = item.history[0]
  run.task = item.lastTask = task.id
  task.scheduleId = item.id
  delete run.note
}

function currentRound(state: State, task: Task) {
  if (!task.scheduleId || task.parent) return
  const item = state.schedules?.find(s => s.id === task.scheduleId && s.lastTask === task.id)
  const run = item?.history[0]
  if (item?.loop && !item.pauseReason && item.loopFinishedAt === undefined &&
      run?.task === task.id && run.round && run.round === item.loopRuns) return { item, run, loop: item.loop }
}

// Include the decision instructions in the team's final synthesis, even if it
// has to reopen the session. Never add them to ordinary manual follow-ups.
export function scheduledPrompt(state: State, task: Task, text: string) {
  const current = currentRound(state, task)
  if (!current) return text
  const { item, loop } = current
  if (!loop.stopWhen && !loop.stallLimit && !loop.checkCommand) return text
  const previousExit = loop.checkCommand && (item.loopRuns ?? 0) > 1 ? latestAttempt(item, 1)?.exitCode : undefined
  return loopPrompt(text, loop.stopWhen, !!loop.stallLimit, previousExit)
}

function checkDirectory(engine: Scheduler & { dir: string }, item: Schedule, task: Task) {
  const project = engine.state.projects.find(p => p.id === item.project && !p.removed)
  if (!project || task.project !== project.id || !task.cwd || task.archived || task.phase !== 'running' ||
      item.readOnly || task.workflow?.codexMode !== 'workspace-write' ||
      task.controls?.some(c => c.kind === 'mode' && ['read-only', 'read', 'plan'].includes(c.value))) return
  try {
    const expected = project.base ? join(realpathSync(engine.dir), 'trees', project.id, task.id) : project.path
    if (realpathSync(task.cwd) === expected) return expected
  } catch { /* The task directory disappeared before verification. */ }
}

// Keep the task running and interruptible until its own check finishes. Only
// the configured command is run. Agent replies and tool output are never input.
export async function checkScheduledTask(engine: Scheduler & { dir: string }, task: Task) {
  const current = currentRound(engine.state, task)
  if (!current?.loop.checkCommand || engine.quitting) return
  const { item, run } = current
  const cwd = checkDirectory(engine, item, task)
  if (!cwd) {
    run.note = '无法确认验收目录或权限'
    return
  }
  const controller = new AbortController()
  checks.set(item, controller)
  run.checking = true
  try {
    engine.save()
    const { code, error } = await runScheduleCheck(current.loop.checkCommand, cwd, controller.signal)
    if (controller.signal.aborted || engine.quitting || currentRound(engine.state, task)?.run !== run) return
    if (code === null) run.note = error ?? '验收命令异常中断'
    else {
      run.exitCode = code
      run.note = code === 0 ? '验收通过' : code === 126 || code === 127 ? '无法执行验收命令，退出码 ' + code : '验收未通过，退出码 ' + code
    }
  } finally {
    delete run.checking
    checks.delete(item)
  }
}

function evaluateResult(item: Schedule, loop: Loop, run: Run, reply?: Message) {
  const lines = reply?.role === 'agent' ? reply.text.trimEnd().split('\n') : []
  const last = () => lines.at(-1)?.trim()
  const signal = loop.stopWhen && last()
  if (signal === loopStop || signal === loopContinue) lines.pop()
  const stalled = loop.stallLimit && last() === loopStalled
  if (stalled) lines.pop()
  const body = lines.join('\n').trimEnd()
  if (reply?.role === 'agent' && (signal === loopStop || signal === loopContinue || stalled)) reply.text = body

  if (loop.checkCommand) {
    if (run.exitCode === undefined || [0, 126, 127].includes(run.exitCode))
      pauseLoop(item, run.note ?? '未取得验收结果，请检查上轮任务')
  } else if (loop.stopWhen) {
    if (signal === loopStop) pauseLoop(item, 'Agent 已确认满足停止条件')
    else if (signal !== loopContinue || lines.some(line => line.trim() === loopStop))
      pauseLoop(item, 'Agent 未确认是否继续，请检查上轮结果')
  }
  if (loop.stallLimit && !item.pauseReason) {
    // Store only a fingerprint. Ignore case and formatting changes between replies.
    const normalized = body.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
    const result = createHash('sha256').update(normalized).digest('hex')
    item.stalled = stalled || !normalized || result === item.lastResult ? (item.stalled ?? 0) + 1 : 0
    item.lastResult = result
    if (item.stalled >= loop.stallLimit) pauseLoop(item, '连续 ' + item.stalled + ' 轮无进展，已暂停')
  }
}

function settleLoop(item: Schedule, task: Task, now: number, reply?: Message) {
  const run = latestAttempt(item)
  if (!item.loop || item.pauseReason || run?.task !== task.id) return false
  const counted = !!run.round && run.round === item.loopRuns
  if (!counted && !item.enabled) return false
  if (task.archived || task.folded || task.phase === 'failed' || task.phase === 'paused') {
    checks.get(item)?.abort()
    if (run.checking) {
      delete run.checking
      run.note = '验收已中断'
    }
    run.phase ??= task.phase
    pauseLoop(item, task.archived || task.folded ? '上次会话已归档' : task.phase === 'failed' ? '上轮执行失败' : '上轮已停止或中断')
    return true
  }
  if (!counted || item.loopFinishedAt !== undefined || (task.phase !== 'review' && task.phase !== 'done')) return false
  run.phase = task.phase
  item.loopFinishedAt = now
  evaluateResult(item, item.loop, run, reply)
  planNext(item, now)
  return true
}

export function finishScheduledTask(state: State, task: Task, reply?: Message) {
  if (!task.scheduleId) return false
  const item = state.schedules?.find(s => s.id === task.scheduleId && s.lastTask === task.id)
  return !!item && settleLoop(item, task, Date.now(), reply) && item.enabled
}

function isBusy(engine: Scheduler, task: Task) {
  const busy = (t: Task) => !t.archived && (!['done', 'review', 'failed', 'paused'].includes(t.phase) ||
    !!t.teamInbox?.some(m => !m.passive) || !!t.outbox?.length || engine.busy?.has(t.id) || engine.jobs?.has(t.id))
  // A direct follow-up can wake an existing member between scheduled rounds.
  return busy(task) || (task.auto && engine.state.tasks.some(t => (t.teamRoot ?? t.parent) === task.id && busy(t)))
}

async function dispatch(engine: Scheduler, item: Schedule, now: number, manual: boolean) {
  if (engine.quitting || dispatching.has(item)) throw Error('正在分派任务，请稍后重试。')
  const previous = engine.state.tasks.find(t => t.id === item.lastTask)
  const busy = () => previous && isBusy(engine, previous)
  if (manual && busy()) throw Error('上次任务尚未结束，请稍后重试。')
  const run: Run = { at: manual || item.loop ? now : item.next, manual }
  if (!manual && !item.loop) item.next = nextRun(item, now)
  function skip(note: string) {
    run.note = note
    if (item.loop) {
      if (!manual) item.next = now + 60_000
      // Preserve the last real round and its check result during a long outage.
      const last = item.history[0]
      if (last?.note === note && !last.task && !last.round) item.history.shift()
    }
    recordRun(item, run)
    if (manual) throw Error(note)
  }
  dispatching.add(item)
  try {
    if (busy()) return skip('上次任务尚未结束，已跳过')
    else {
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
      if (item.auto && item.agent === 'codex') workflow.workerChannel = channel
      if (item.loop && item.enabled) {
        run.round = item.loopRuns = (item.loopRuns ?? 0) + 1
        delete item.loopFinishedAt
        item.next = 0
      }
      recordRun(item, run)
      run.note = '正在创建任务'
      engine.save()
      if (previous && canContinue(engine, previous, item, workflow)) {
        const last = item.history.find(r => r.task === previous.id)
        if (last) last.phase ??= previous.phase
        run.continued = true
        await engine.command('send', { id: previous.id, text: item.text }, false, item)
        run.task = previous.id
      } else {
        run.task = await engine.command('create', {
          title: item.title, project: item.project, agent: item.agent, auto: item.auto, text: item.text, workflow,
        }, false, item)
        const task = engine.state.tasks.find(t => t.id === run.task)
        if (task) task.scheduleId = item.id
      }
      item.lastTask = run.task
      delete run.note
    }
  } catch (error) {
    run.note = error instanceof Error ? error.message : '无法创建任务'
    if (item.history[0] !== run) recordRun(item, run)
    if (run.round) pauseLoop(item, run.note)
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
  if (item.loop && item.enabled && item.loopRuns && !item.next) throw Error('上次任务尚未结束，请稍后重试。')
  return dispatch(engine, item, now, true)
}

async function tickLoop(engine: Scheduler, item: Schedule, now: number) {
  const task = engine.state.tasks.find(t => t.id === item.lastTask)
  if (task && isBusy(engine, task)) return
  if (item.loopRuns) {
    // A crash between reserving a round and binding its task must not replay it.
    if (!task || task.scheduleId !== item.id || latestAttempt(item)?.task !== task.id) {
      pauseLoop(item, '未找到上轮任务，请检查执行记录')
      engine.save()
      return
    }
    if (settleLoop(item, task, now)) engine.save()
  }
  if (item.enabled && (!item.loopRuns || item.loopFinishedAt !== undefined) && now >= item.next)
    await dispatch(engine, item, now, false)
}

export async function tickSchedules(engine: Scheduler, now = Date.now()) {
  if (engine.quitting || !engine.state.schedules?.length) return
  const zone = localZone()
  for (const item of [...engine.state.schedules]) {
    if (engine.quitting) return
    if (!item.enabled || !engine.state.schedules.includes(item) || dispatching.has(item)) continue
    if (item.loop) {
      await tickLoop(engine, item, now)
      continue
    }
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
