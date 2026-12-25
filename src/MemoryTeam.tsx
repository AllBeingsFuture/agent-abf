import { isWindows, metaGap } from './platform'
import { useEffect, useState } from 'react'
import { Copy, Radio, RefreshCw } from 'lucide-react'
import type { TeamEvent, TeamState } from '../desktop/memoryTypes'
import type { MemoryEntry } from '../desktop/shared'
import { drafts } from './prompts'
import type { ModuleProps } from './MemoryGraph'

function revealSnapshot(el: HTMLDivElement | null) {
  el?.scrollIntoView({ block: 'nearest' })
}

const kinds = { message: '消息', task: '任务', ack: '回执', patch: '补丁', artifact: '附件', memory: '记忆快照' }
const blank = {
  kind: 'message' as TeamEvent['kind'],
  recipient: '',
  topic: '',
  thread: '',
  status: '',
  branch: '',
  base: '',
  done: '',
  body: '',
  name: '',
  artifact: '',
}
const eventId = (e: TeamEvent) => e.origin + ':' + e.seq

export function MemoryTeam({
  call,
  wing,
  enabled,
  source,
  clear,
  onTask,
}: ModuleProps & {
  onTask: (project: string, text: string) => void
  enabled: boolean
  source?: MemoryEntry
  clear: () => void
}) {
  const [team, update] = useState<TeamState>()
  const [code, invite] = useState('')
  const [label, rename] = useState('协作空间')
  const [author, identify] = useState('')
  const [draft, edit] = useState(blank)
  const [filter, show] = useState({ kind: '', query: '', offset: 0, thread: '' })
  const [busy, wait] = useState(false)
  const [notice, report] = useState('')
  const [rev, refresh] = useState(0)
  useEffect(() => {
    let live = true
    async function poll() {
      const result = await call('memPalace', { action: 'team', wing, op: 'status', ...filter })
      if (live && result) update(result)
    }
    void poll()
    const timer = setInterval(poll, 2500)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [call, wing, filter, rev, enabled])
  const id = team?.id || ''
  const current = team?.rooms.find(r => r.id === id)
  const online = team && team.mode !== 'offline'
  const file = draft.kind === 'artifact' || draft.kind === 'patch'
  const task = draft.kind === 'task'
  const ack = draft.kind === 'ack'
  const who = author.trim() || team?.origin.slice(0, 8)
  async function run(op: string, extra = {}) {
    wait(true)
    report('')
    try {
      const result = await call('memPalace', { action: 'team', wing, op, id, label, ...extra })
      if (result) {
        if (op === 'append') {
          edit(blank)
          report('已写入协作记录')
        }
        if (op === 'join') invite('')
        if (!['sync', 'allow'].includes(op)) show({ kind: '', query: '', offset: 0, thread: '' })
        refresh(n => n + 1)
      }
      return result
    } finally {
      wait(false)
    }
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      report('已复制')
    } catch {
      report('无法复制，请手动选择文本。')
    }
  }
  function field(k: keyof typeof blank, title: string, required = false) {
    return (
      <label>
        {title}
        <input
          value={draft[k]}
          required={required}
          maxLength={k === 'done' ? 2000 : 120}
          onChange={e => edit({ ...draft, [k]: e.target.value })}
        />
      </label>
    )
  }
  if (!enabled)
    return (
      <div className="memoryModule">
        <p>请先开启本地记忆。协作连接已停止。</p>
      </div>
    )
  return (
    <div className="memoryModule">
      <div className="memoryBar">
        <h3>{current?.label || '分布式协作'}</h3>
        <span>
          {team?.mode === 'host' ? '正在主持' : team?.mode === 'guest' ? '已加入' : '离线'}
          {online && metaGap + team.peers + ' 台设备直连'}
          {team?.last ? metaGap + '最近同步 ' + new Date(team.last).toLocaleTimeString() : ''}
        </span>
        {team?.mode === 'guest' && !team.invites.length && (
          <button className="secondary" disabled={busy} onClick={() => run('relay')}>
            邀请更多设备
          </button>
        )}
        {team?.mode === 'guest' && (
          <button className="secondary" disabled={busy} onClick={() => run('sync')}>
            <RefreshCw />
            同步
          </button>
        )}
        {online && (
          <button className="secondary" disabled={busy} onClick={() => run('stop')}>
            断开连接
          </button>
        )}
      </div>
      {team?.error && <p>{team.error}</p>}
      <p>
        同一网络或 VPN
        内使用。空间内所有成员都能读取完整记录，包括指定收件人的消息、补丁和手动发布的记忆。离线记录会在重连后同步。
      </p>
      {online && !id && <p>其他范围的协作正在运行。切换到该范围查看，或先断开。</p>}
      {!online && (
        <div className="form mpFilter">
          {team?.rooms.length ? (
            <div className="memoryBar">
              <span>本机空间</span>
              <select aria-label="打开协作空间" value={id} onChange={e => run('select', { id: e.target.value })}>
                <option value="" disabled>
                  选择空间
                </option>
                {team.rooms.map(r => (
                  <option key={r.id} value={r.id}>
                    {r.label}{metaGap}{r.id.slice(0, 6)}
                  </option>
                ))}
              </select>
              {current && (
                <button className="primary" disabled={busy} onClick={() => run('host')}>
                  <Radio />
                  主持当前空间
                </button>
              )}
            </div>
          ) : null}
          <div className="memoryBar">
            <input
              aria-label="空间名称"
              placeholder="新空间名称"
              value={label}
              maxLength={80}
              onChange={e => rename(e.target.value)}
            />
            <button className="secondary" disabled={busy || !label.trim()} onClick={() => run('select', { id: '' })}>
              新建离线空间
            </button>
            <button className="primary" disabled={busy || !label.trim()} onClick={() => run('host', { id: '' })}>
              <Radio />
              新建并主持
            </button>
          </div>
          <div className="memoryBar">
            <input
              aria-label="协作邀请码"
              type="password"
              placeholder="粘贴可信设备的邀请码"
              value={code}
              onChange={e => invite(e.target.value)}
            />
            <button className="secondary" disabled={busy || !code.trim()} onClick={() => run('join', { code })}>
              加入并同步
            </button>
          </div>
        </div>
      )}
      {!!team?.invites.length && (
        <div className="mpInvite">
          <p>只发给信任的成员。选择可达地址，断开后邀请码失效。</p>
          {team.invites.map(value => (
            <div className="memoryBar" key={value}>
              <span>{value.split('.').slice(1, 5).join('.')}</span>
              <button className="secondary" onClick={() => copy(value)}>
                <Copy />
                复制邀请码
              </button>
            </div>
          ))}
        </div>
      )}
      <div role="status">{notice}</div>
      {current && team && (
        <>
          <label className="inline">
            <input
              type="checkbox"
              checked={!!current.recall}
              onChange={e => run('allow', { enable: e.target.checked })}
            />
            允许本范围的模型引用成员发布的记忆快照（含离线时）
          </label>
          <div className="memoryBar form mpEnd">
            <span>我的署名</span>
            <input
              value={author}
              aria-label="我的署名"
              maxLength={80}
              placeholder={team.origin.slice(0, 8)}
              onChange={e => identify(e.target.value)}
            />
          </div>
          {source && (
            <div className="mpInvite" ref={isWindows ? revealSnapshot : undefined}>
              <p>发布到「{current.label}」后，其他成员会保留此版本。编辑或删除本机原文无法撤回已发内容。</p>
              <p className="mpSnippet">{source.content}</p>
              <div className="memoryBar">
                <button disabled={busy} onClick={clear}>
                  取消
                </button>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await run('append', {
                        event: { kind: 'memory', author: who, memory: source.id },
                        version: source.updated,
                      })
                    )
                      clear()
                  }}
                >
                  确认发布快照
                </button>
              </div>
            </div>
          )}
          <form
            hidden={isWindows && !!source}
            className="form"
            onSubmit={e => {
              e.preventDefault()
              void run('append', { event: { ...draft, author: who } })
            }}
          >
            <div className="memoryBar">
              <select
                aria-label="发送类型"
                value={draft.kind}
                onChange={e => edit({ ...blank, kind: e.target.value as TeamEvent['kind'] })}
              >
                {Object.entries(kinds)
                  .filter(([k]) => k !== 'memory' && (k !== 'ack' || ack))
                  .map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
              </select>
              {ack && <span>确认 {draft.thread.slice(0, 8)} 的记录</span>}
              {!ack && (
                <input
                  placeholder="主题"
                  value={draft.topic}
                  maxLength={120}
                  onChange={e => edit({ ...draft, topic: e.target.value })}
                />
              )}
              <input
                placeholder={task ? '接收人（必填）' : '接收人（可选）'}
                required={task}
                value={draft.recipient}
                maxLength={80}
                onChange={e => edit({ ...draft, recipient: e.target.value })}
              />
            </div>
            {ack && field('status', '回执状态', true)}
            {(task || draft.kind === 'patch') && (
              <div className="mpGrid">
                {field('branch', '分支')}
                {field('base', '基准提交')}
              </div>
            )}
            {task && field('done', '验收条件', true)}
            {file && (
              <>
                {field('name', '名称')}
                <textarea
                  aria-label="附件原文"
                  maxLength={250000}
                  required
                  value={draft.artifact}
                  placeholder="粘贴原文或补丁，接收方可复制。不会自动执行。"
                  onChange={e => edit({ ...draft, artifact: e.target.value })}
                />
              </>
            )}
            <textarea
              aria-label="协作内容"
              required={!ack && !file}
              value={draft.body}
              maxLength={32000}
              placeholder={task ? '任务目标' : '协作内容'}
              onChange={e => edit({ ...draft, body: e.target.value })}
            />
            <div className="memoryBar">
              <span>仅同步本空间的记录和主动发布的快照。</span>
              {draft.thread && (
                <button type="button" onClick={() => edit(blank)}>
                  取消回复
                </button>
              )}
              <button className="primary" disabled={busy}>
                {online ? '发布' : '离线记录'}
              </button>
            </div>
          </form>
          <div className="memoryBar form mpEnd">
            <select
              aria-label="筛选事件"
              value={filter.kind}
              onChange={e => show({ ...filter, kind: e.target.value, offset: 0 })}
            >
              <option value="">全部记录</option>
              {Object.entries(kinds).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            <input
              placeholder="搜索内容、主题、成员或状态"
              value={filter.query}
              onChange={e => show({ ...filter, query: e.target.value, offset: 0 })}
            />
            {filter.thread && <button onClick={() => show({ ...filter, thread: '', offset: 0 })}>退出主题</button>}
            <span>{team.total} 条</span>
          </div>
          {team.events.map(e => (
            <article key={eventId(e)}>
              <div className="memoryBar">
                <b>
                  {kinds[e.kind]}{metaGap}{e.author}
                  {e.recipient && ' → ' + e.recipient}
                </b>
                <span>
                  {e.status} {e.topic}{metaGap}{new Date(e.time).toLocaleString()}
                </span>
                <button onClick={() => show({ kind: '', query: '', thread: e.thread || eventId(e), offset: 0 })}>
                  相关记录
                </button>
                <button
                  onClick={() =>
                    edit({
                      ...blank,
                      kind: 'ack',
                      thread: e.thread || eventId(e),
                      status: '已收到',
                      recipient: e.author,
                    })
                  }
                >
                  回执
                </button>
              </div>
              <p className="mpSnippet">{e.body}</p>
              {e.done && <p>验收条件{metaGap}{e.done}</p>}
              {e.kind === 'task' && (
                <button
                  className="secondary"
                  onClick={() =>
                    onTask(
                      wing === 'chat' || wing === 'global' ? '' : wing,
                      drafts.collaboration({ goal: e.body, acceptance: e.done, branch: e.branch, base: e.base }),
                    )
                  }
                >
                  转为本地任务草稿
                </button>
              )}
              {(e.branch || e.base) && (
                <p>
                  {e.branch}{metaGap}{e.base}
                </p>
              )}
              {e.artifact && (
                <details>
                  <summary>{e.name || '查看原文'}</summary>
                  <pre className="mpSnippet">{e.artifact}</pre>
                  <button onClick={() => copy(e.artifact)}>复制原文</button>
                </details>
              )}
            </article>
          ))}
          {(filter.offset > 0 || team.total > 20) && (
            <div className="memoryBar">
              <button disabled={!filter.offset} onClick={() => show({ ...filter, offset: filter.offset - 20 })}>
                上一页
              </button>
              <span>
                {1 + filter.offset / 20} / {Math.ceil(team.total / 20)}
              </span>
              <button
                disabled={filter.offset + 20 >= team.total}
                onClick={() => show({ ...filter, offset: filter.offset + 20 })}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
