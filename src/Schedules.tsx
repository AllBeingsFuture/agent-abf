import { isWindows, metaGap } from './platform'
import { drafts, reportPrompt } from './prompts'
import { useState } from 'react'
import { CalendarClock, Plus, GitPullRequest, CircleDot, FileText, Play, Repeat2 } from 'lucide-react'
import { phases, type Schedule, type State, type Task } from '../desktop/shared'
import { localZone, nextRun } from '../desktop/scheduleTime'
import { disconnectedMagpie } from './Channels'
import './schedules.css'

type Props = {
  state: State
  call: (op: string, data: object) => Promise<unknown>
  open?: (task: Task) => void
}
type Draft = Pick<Schedule, 'project' | 'agent' | 'channel' | 'day' | 'weekdays' | 'time' | 'title' | 'text' |
  'fixedZone' | 'zone' | 'continueLast' | 'readOnly' | 'auto'> & {
  id?: string; looping: boolean; interval: string; limit: string; stallLimit: string
  stopWhen: string; useCommand: boolean; checkCommand: string
}

const allowsAuto = (agent: string, readOnly?: boolean) => !readOnly || agent === 'codex'

function settings({ looping, interval, limit, stallLimit, stopWhen, useCommand, checkCommand, ...fields }: Draft) {
  const command = useCommand && !fields.readOnly
  return {
    ...fields, continueLast: fields.continueLast ?? looping,
    auto: !!fields.auto && allowsAuto(fields.agent, fields.readOnly),
    loop: looping ? {
      intervalMinutes: Number(interval), maxRuns: limit ? Number(limit) : undefined,
      stallLimit: stallLimit ? Number(stallLimit) : undefined,
      stopWhen: command ? undefined : stopWhen.trim() || undefined,
      checkCommand: command ? checkCommand.trim() || undefined : undefined,
    } : undefined,
  }
}

const days = ['工作日', '每天', '每周日', '每周一', '每周二', '每周三', '每周四', '每周五', '每周六']
const week = [1, 2, 3, 4, 5, 6, 0]
const frequency = (item: Schedule) => item.day === -3 ?
  '每周' + week.filter(n => item.weekdays?.includes(n)).map(n => '日一二三四五六'[n]).join('、') : days[item.day + 2]
const when = (at: number, seconds = false) => new Date(at).toLocaleString('zh-CN', {dateStyle: 'short', timeStyle: seconds ? 'medium' : 'short'})
const zones = [...new Set(['UTC', localZone(), ...Intl.supportedValuesOf('timeZone')])]
const templates = [
  { title: '待我审查的 PR', day: -2, time: '09:00', icon: GitPullRequest,
    goal: drafts.reviewQueue },
  { title: '每日 Issue 分类', day: -1, time: '09:15', icon: CircleDot,
    goal: drafts.triage },
  { title: '每周发布说明', day: 5, time: '16:00', icon: FileText,
    goal: drafts.release },
]
function upcoming(draft: Draft) {
  if (draft.looping) return '启用后尽快开始，每 15 秒检查一次。间隔从上轮结束时算起，填 0 表示连续执行。失败、停止或归档时暂停循环。'
  if (!draft.time) return '请选择时间'
  if (draft.day === -3 && !draft.weekdays?.length) return '请至少选择一天'
  const next = nextRun({ ...draft, zone: draft.fixedZone ? draft.zone : localZone() }, Date.now())
  return '下次预计 ' + when(next) + (isWindows ? '（本地时间）' : '（Mac 本地时间）') + '。错过时间或上轮尚未结束时跳过本次。'
}

function isActive(task?: Task) {
  return !!task && !task.archived && (!['done', 'review', 'failed', 'paused'].includes(task.phase) ||
    !!task.teamInbox?.some(m => !m.passive) || !!task.outbox?.length)
}

function loopStatus(item: Schedule, active: boolean, last?: Task) {
  if (active && last) {
    const status = item.history[0]?.checking ? '正在验收' : phases[last.phase]
    return item.enabled ? status : '循环已暂停，本轮' + status
  }
  if (!item.enabled) return item.pauseReason ?? '循环已暂停'
  if (!item.next || item.next <= Date.now()) return '即将开始'
  return '下一轮 ' + when(item.next, true)
}

export function Schedules({ state, call, open }: Props) {
  const projects = state.projects.filter(p => p.id !== 'sample' && !p.removed)
  const [draft, setDraft] = useState<Draft>()
  const [deleting, setDeleting] = useState('')
  const [run, setRun] = useState('')
  const [busy, setBusy] = useState(false)
  const schedules = state.schedules ?? []
  const current = projects.find(p => p.id === draft?.project)
  const continueLast = draft?.continueLast ?? draft?.looping
  const editing = draft?.id && schedules.find(item => item.id === draft.id)
  const editingActive = !!(editing && editing.loop && isActive(state.tasks.find(task => task.id === editing.lastTask)))
  const autoDisabled = !!draft && !allowsAuto(draft.agent, draft.readOnly)
  const commandError = draft?.looping && draft.useCommand && (
    !draft.checkCommand.trim() ? '请填写验收命令。' :
    draft.checkCommand.includes('\0') ? '验收命令包含无效字符。' :
    /[\r\n\u2028\u2029]/.test(draft.checkCommand) ? '验收命令只能写一行。' :
    draft.checkCommand.length > 2000 ? '验收命令最多 2000 个字符。' : '')
  const cannotSave = !draft || editingActive || busy || !draft.title.trim() || !draft.text.trim() || !!commandError ||
    (!draft.looping && draft.day === -3 && !draft.weekdays?.length)
  const pinned = editing && editing.agent === 'codex' && editing.agent === draft?.agent &&
    editing.project === draft.project && editing.channel !== 'magpie' && editing.channel
  const magpie = state.codexChannels?.find(c => c.id === 'magpie')
  const channelName = (id: string) => state.codexChannels?.find(c => c.id === id)?.name ??
    (id === 'magpie' ? disconnectedMagpie.name : '渠道已删除，请重选')
  function start(item?: Schedule, template?: typeof templates[number]) {
    const selected = projects.find(p => p.id === localStorage.project) ?? projects[0]
    setDeleting('')
    setRun('')
    setDraft({
      id: item?.id, title: item?.title ?? template?.title ?? '', text: item?.text ?? (template ? reportPrompt(template.goal) : ''),
      project: item?.project ?? selected.id,
      agent: item ? state.agents.find(a => a.id === item.agent)?.id ?? '' : state.agents[0]?.id,
      channel: item?.channel ?? '',
      time: item?.time ?? template?.time ?? '09:00', day: item?.day ?? template?.day ?? -1,
      weekdays: item?.weekdays ?? [1, 3, 5],
      zone: item?.zone ?? localZone(), fixedZone: item?.fixedZone ?? false,
      looping: !!item?.loop, interval: String(item?.loop?.intervalMinutes ?? 0),
      limit: String(item?.loop?.maxRuns ?? ''), stopWhen: item?.loop?.stopWhen ?? '',
      stallLimit: String(item?.loop?.stallLimit ?? (item ? '' : 3)),
      useCommand: !!item?.loop?.checkCommand && !item.readOnly, checkCommand: item?.loop?.checkCommand ?? '',
      auto: !!item?.auto,
      continueLast: item?.continueLast, readOnly: item?.readOnly ?? !!template,
    })
    document.querySelector('.schedules')?.scrollTo(0, 0)
  }
  async function change(action: string, data: object) {
    if (busy) return
    setBusy(true)
    try {
      if (await call('schedule', {action, ...data}) !== null) {
        setDeleting('')
        setRun('')
        setDraft(undefined)
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="page schedules">
      <div className="row">
        <h1>自动化</h1>
        <span className="spacer" />
        {!draft && <button className="primary" disabled={busy || !projects.length} onClick={() => start()}>
          <Plus size={16} />新建自动化
        </button>}
      </div>
      <p>可定时执行，也可在上一轮结束后循环执行。请保持 abf 运行和电脑唤醒。</p>
      {!draft && projects.length > 0 && <div className="scheduleStarters">
        {templates.map(t => <button key={t.title} disabled={busy} onClick={() => start(undefined, t)}>
          <t.icon size={16} /><strong>{t.title}</strong><span>{days[t.day + 2]} {t.time} · 使用模板</span>
        </button>)}
      </div>}
      {draft && <form className="setup form" onSubmit={e => {
        e.preventDefault()
        if (!cannotSave) void change('save', settings(draft))
      }}>
        <div className="modes" role="group" aria-label="执行方式">
          <button type="button" className={!draft.looping ? 'sel' : ''} aria-pressed={!draft.looping} onClick={() => setDraft({ ...draft, looping: false })}>
            <CalendarClock size={15} />定时执行
          </button>
          <button type="button" className={draft.looping ? 'sel' : ''} aria-pressed={draft.looping} onClick={() => setDraft({ ...draft, looping: true })}>
            <Repeat2 size={15} />循环执行
          </button>
        </div>
        <label>名称
          <input required autoFocus maxLength={100} placeholder={draft.looping ? '例如，逐轮修复测试' : '例如，每日项目检查'} value={draft.title}
            onChange={e => setDraft({...draft, title: e.target.value})} />
        </label>
        <div className="scheduleFields">
          <label>项目
            <select required value={draft.project} onChange={e => setDraft({ ...draft, project: e.target.value, channel: '', checkCommand: '' })}>
              {!current && <option value="">请选择项目</option>}
              {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>执行 Agent
            <select required value={draft.agent} onChange={e => setDraft({ ...draft, agent: e.target.value, channel: '',
              auto: draft.auto && allowsAuto(e.target.value, draft.readOnly) })}>
              {!draft.agent && <option value="">请重新选择 Agent</option>}
              {state.agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          {draft.looping ? <>
            <label>间隔（分钟）
              <input type="number" required min={0} max={1440} value={draft.interval}
                onChange={e => setDraft({ ...draft, interval: e.target.value })} />
            </label>
            <label>最多轮数
              <input type="number" min={1} max={9999} placeholder="不限" value={draft.limit}
                onChange={e => setDraft({ ...draft, limit: e.target.value })} />
            </label>
          </> : <>
            <label>重复
              <select value={draft.day} onChange={e => setDraft({...draft, day: Number(e.target.value)})}>
                {days.map((label, i) => <option key={label} value={i-2}>{label}</option>)}
                <option value={-3}>自选星期</option>
              </select>
            </label>
            <label>时间
              <input type="time" required value={draft.time} onChange={e => setDraft({...draft, time: e.target.value})} />
            </label>
          </>}
        </div>
        {(draft.agent === 'codex' || draft.agent === 'claude') && <label>执行渠道
          <select value={draft.channel} onChange={e => setDraft({ ...draft, channel: e.target.value })}>
            <option value="">{draft.agent === 'codex' ? 'Codex' : 'Claude'} 默认配置</option>
            <option value="magpie">{magpie?.name ?? disconnectedMagpie.name}</option>
            {pinned && <option value={pinned}>{channelName(pinned)}</option>}
          </select>
        </label>}
        {draft.channel === 'magpie' && <span className="hint" role="status">
          {!magpie && disconnectedMagpie.hint}网关未连接时会跳过本次执行，不会切换到其他渠道。
          {draft.agent === 'claude' && 'Claude 使用隔离配置，不会自动加载 CLAUDE.md 或额外的 MCP 服务。'}
        </span>}
        {!draft.looping && draft.day === -3 && <div role="group" aria-label="选择执行日期" className="scheduleWeek">
          {week.map(n => {
            const picked = draft.weekdays?.includes(n) ?? false
            return <button key={n} type="button" aria-pressed={picked} onClick={() => setDraft({ ...draft,
              weekdays: picked ? draft.weekdays?.filter(d => d !== n) : [...draft.weekdays ?? [], n] })}>
              周{'日一二三四五六'[n]}
            </button>
          })}
        </div>}
        <div className="scheduleOptions">
          {draft.looping ? <label>连续无进展暂停（轮）
            <input type="number" min={1} max={99} step={1} placeholder="1–99，留空关闭" value={draft.stallLimit}
              onChange={e => setDraft({ ...draft, stallLimit: e.target.value })} />
          </label> : <label>时区
            <select aria-label="时区" value={draft.fixedZone ? draft.zone : ''} onChange={e =>
              setDraft({ ...draft, zone: e.target.value || localZone(), fixedZone: !!e.target.value })}>
              <option value="">{isWindows ? '跟随系统' : '跟随 Mac'}{metaGap}{localZone()}</option>
              {[...new Set([...zones, draft.zone])].map(zone => <option key={zone}>{zone}</option>)}
            </select>
          </label>}
          <label>每次执行
            <select aria-label="每次执行" value={continueLast ? 'continue' : 'new'} onChange={e =>
              setDraft({ ...draft, continueLast: e.target.value === 'continue' })}>
              <option value="new">新建独立会话</option>
              <option value="continue">沿用上次会话</option>
            </select>
          </label>
        </div>
        <div className="hint">
          {draft.looping && <div>Agent 明确报告无进展、没有有效回复或结果重复，均计为无进展。留空可关闭自动暂停。</div>}
          {upcoming(draft)}{continueLast && '会话不可用或配置不兼容时会新建。'}
        </div>
        {draft.looping && <>
          <div className="scheduleOptions scheduleStop">
            <label>停止条件
              <select value={draft.useCommand ? 'command' : 'agent'}
                onChange={e => setDraft({ ...draft, useCommand: e.target.value === 'command' })}>
                <option value="agent">Agent 判断</option>
                <option value="command" disabled={draft.readOnly}>命令验收</option>
              </select>
            </label>
            {draft.useCommand ? <label>验收命令（必填）
              <textarea required rows={1} spellCheck={false} value={draft.checkCommand} placeholder="仅限一行，最多 2000 个字符"
                aria-describedby="scheduleCommandHint" aria-invalid={!!commandError}
                onChange={e => setDraft({ ...draft, checkCommand: e.target.value })} />
            </label> : <label>判断标准（选填）
              <input maxLength={1000} value={draft.stopWhen} placeholder="例如，所有测试均已通过"
                onChange={e => setDraft({ ...draft, stopWhen: e.target.value })} />
            </label>}
          </div>
          {draft.useCommand ? <div id="scheduleCommandHint" className="hint scheduleCommandHint">
            <strong>只填可信命令，不要填写密钥。</strong>命令会在本机明文保存，每轮结束后在任务目录以本机权限执行。Agent 可能修改项目脚本。
            <div>无法启动或执行超过 10 分钟时暂停。正常执行时，退出码为 0 则停止循环，非零则下一轮重试。</div>
            {commandError && draft.checkCommand && <div role="alert">{commandError}</div>}
          </div> : (draft.readOnly || draft.stopWhen.trim()) && <div className="hint">
            {draft.readOnly && '报告模式不支持命令验收。'}{draft.stopWhen.trim() && '若 Agent 无法判断是否继续，循环会暂停。'}
          </div>}
        </>}
        <label>执行指令
          <textarea required value={draft.text} onChange={e => setDraft({...draft, text: e.target.value})} />
        </label>
        <div className="row scheduleFlags">
          <label className="inline"><input type="checkbox" role="switch" checked={!!draft.readOnly}
            onChange={e => setDraft({ ...draft, readOnly: e.target.checked,
              useCommand: draft.useCommand && !e.target.checked, auto: draft.auto && allowsAuto(draft.agent, e.target.checked) })}/>
            报告模式 · 只读分析
          </label>
          <label className="inline"><input type="checkbox" role="switch" disabled={autoDisabled}
            checked={!!draft.auto && !autoDisabled} aria-describedby="scheduleAutoHint"
            onChange={e => setDraft({ ...draft, auto: e.target.checked })}/>
            多 Agent 自动编排
          </label>
        </div>
        <div className="hint">
          <div id="scheduleAutoHint">{autoDisabled ? '报告模式下仅 Codex 支持多 Agent 自动编排。' :
            '自动编排时，主助手和成员均使用所选 Agent，按需并行，可能增加额度消耗。'}</div>
          {draft.readOnly && (draft.agent === 'codex' ? 'Codex 使用只读模式。' : '优先使用只读或规划模式，实际权限由适配器控制。')}
          {draft.looping && !draft.limit ? '未设轮数上限，循环会持续消耗额度。' : '任务会自动调用所选 Agent，可能消耗额度。'}
          {current && !current.base && '此项目没有 Git 隔离，Agent 可直接修改本地文件。'}
          {editingActive && <div role="alert">本轮正在执行，结束后才能保存修改。</div>}
        </div>
        <div className="row">
          <span className="spacer" />
          <button type="button" className="secondary" disabled={busy} onClick={() => setDraft(undefined)}>取消</button>
          <button className="primary" disabled={cannotSave}>{draft.id ? '保存修改' : draft.looping ? '创建并循环' : '创建并启用'}</button>
        </div>
      </form>}
      {!draft && !schedules.length && <div className="setup">
        <div className="row"><CalendarClock size={18} /><strong>还没有自动化任务</strong></div>
        <p>{projects.length ? '可以定期生成周报，或循环检查和修复问题，直到所有测试通过。' : '请先在侧栏打开一个本地项目。'}</p>
      </div>}
      {schedules.map(item => {
        const last = state.tasks.find(t => t.id === item.lastTask)
        const agent = state.agents.find(a => a.id === item.agent)
        const active = isActive(last)
        const loop = item.loop
        const runningLoop = !!loop && active
        const hasCheck = runningLoop && !!loop.checkCommand && !!item.history[0]?.round
        return (
        <section className="setup" key={item.id}>
          <div className="row scheduleHeader">
            <strong className="scheduleTitle">{item.title}</strong>
            {!draft && <>
              {runningLoop ?
                <button className="secondary" disabled={busy} onClick={() => change('stop', { id: item.id })}>
                  {item.enabled ? '停止并暂停' : '停止本轮'}
                </button> : <button className="secondary" disabled={busy || active || !agent} onClick={() => { setRun(item.id); setDeleting('') }}>
                  <Play size={13}/>{active ? '等待上次结束' : '立即运行'}
                </button>}
              <button className="secondary" disabled={busy || (!item.enabled && !agent)}
                title={loop && item.enabled ? '暂停后不再开启下一轮，本轮会继续执行' : undefined}
                onClick={() => change('toggle', {id:item.id, enabled: !item.enabled})}>
                {loop ? item.enabled ? '暂停循环' : item.pauseReason ? '重新开始' : '启用循环' : item.enabled ? '暂停' : '启用'}
              </button>
              <button className="secondary" disabled={busy || runningLoop} title={runningLoop ? '本轮结束后可编辑' : undefined}
                onClick={() => start(item)}>编辑</button>
              <button disabled={busy} onClick={() => { setDeleting(item.id); setRun('') }}>删除</button>
            </>}
          </div>
          <p>{state.projects.find(p => p.id === item.project)?.name ?? '项目不可用'}{metaGap}{agent?.name ?? '请编辑自动化并重新选择 Agent'}
            {item.channel && metaGap + channelName(item.channel)}{metaGap}
            {loop ? (loop.intervalMinutes ? '每轮间隔 ' + loop.intervalMinutes + ' 分钟' : '连续执行') :
              frequency(item) + ' ' + item.time + ' ' + (item.fixedZone ? item.zone : '本地时间')}
            {item.auto && metaGap + '多 Agent 自动编排'}{item.continueLast && metaGap + '沿用会话'}{item.readOnly && metaGap + '报告模式'}
            {!loop && metaGap + (item.enabled ? '本地下次 ' + when(item.next) : '已暂停')}
          </p>
          {loop && <div className="scheduleProgress">
            <div className="row">
              <span className="inline"><Repeat2 size={14} />循环执行{metaGap}
                {loop.maxRuns ? (item.loopRuns ?? 0) + ' / ' + loop.maxRuns + ' 轮' : '已启动 ' + (item.loopRuns ?? 0) + ' 轮' + metaGap + '不限轮数'}
              </span>
              {loop.stallLimit && (item.stalled ?? 0) < loop.stallLimit && <span>连续无进展 {item.stalled ?? 0} / {loop.stallLimit} 轮</span>}
              <span>{loopStatus(item, active, last)}</span>
              {last && !last.archived && open && <button onClick={() => open(last)}>查看 AG-{last.seq}</button>}
            </div>
            {loop.checkCommand ? <div className="hint">停止条件{metaGap}命令验收通过{metaGap}<code>{loop.checkCommand}</code></div> :
              loop.stopWhen && <div className="hint">停止条件{metaGap}Agent 判断{metaGap}{loop.stopWhen}</div>}
            {hasCheck && <div className="hint">{item.enabled ? '暂停循环仍会完成本轮验收。' : '本轮会继续完成验收。'}</div>}
          </div>}
          {run === item.id && !active && <div className="row scheduleConfirm">
            <span className="spacer">{loop && item.enabled ? '提前执行下一轮，会计入循环轮数并消耗额度。' :
              loop?.checkCommand ? '仅运行一次，不执行命令验收，可能消耗额度。' : '仅运行一次，可能消耗额度，保留原有设置。'}</span>
            <button disabled={busy} onClick={() => setRun('')}>取消</button>
            <button className="primary" disabled={busy} onClick={() => change('run', {id:item.id})}>确认运行</button>
          </div>}
          {deleting === item.id && <div className="row scheduleConfirm">
            <span className="spacer">删除自动化及执行记录？已创建的会话会保留。
              {active && !item.history[0]?.checking && '当前任务会继续执行。'}{hasCheck && '本轮待执行或正在进行的验收会取消。'}
            </span>
            <button className="secondary" disabled={busy} onClick={() => setDeleting('')}>取消</button>
            <button className="secondary" disabled={busy} onClick={() => change('delete', {id:item.id})}>确认删除</button>
          </div>}
          {!!item.history.length && <details>
            <summary>执行记录{metaGap}{item.history.length}</summary>
            {item.history.map((run, index) => {
              const task = state.tasks.find(t => t.id === run.task)
              const status = run.checking ? '正在验收' : run.exitCode !== undefined ? run.note : task && phases[run.phase ?? task.phase]
              return <div key={run.at + '-' + index} className="row muted">
                {when(run.at, !!run.round)} {run.round && '第 ' + run.round + ' 轮'} {run.manual && '手动'} {run.continued && '续接'}
                {task ? <button disabled={!open || !!task.archived} onClick={() => open?.(task)}>AG-{task.seq}{metaGap}{status}</button> : !run.note && '会话已删除'}
                {run.note && (!task || run.note !== status) && <span>{run.note}</span>}
              </div>
            })}
          </details>}
        </section>
      )})}
    </div>
  )
}
