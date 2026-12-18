import { ui, locale } from './i18n'
import { useRef, useState } from 'react'
import { ArrowLeft, Import, X } from 'lucide-react'
import type { HistoryEntry, HistoryPreview, State, Task } from '../desktop/shared'
import './history-import.css'

export function HistoryImport({ state, open }: { state: State; open: (task: Task) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const projects = state.projects.filter(p => !p.removed)
  const [project, select] = useState(projects.find(p => p.id === localStorage.project)?.id ?? projects[0]?.id)
  const [agent, choose] = useState(state.agents[0]?.id)
  const [entries, list] = useState<HistoryEntry[]>()
  const [preview, show] = useState<HistoryPreview>()
  const [context, include] = useState(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [filter, search] = useState('')
  const selected = projects.find(p => p.id === project)
  function reset() {
    include(false)
    list(undefined)
    show(undefined)
    fail('')
    search('')
  }
  async function request(action: 'list' | 'preview' | 'copy', key?: string) {
    if (busy) return
    wait(true)
    fail('')
    try {
      const query = { action, project, agent, key, token: preview?.token, context }
      if (action === 'list') list(await window.relay.call<HistoryEntry[]>('history', query))
      else if (action === 'preview') {
        include(false)
        show(await window.relay.call<HistoryPreview>('history', query))
      } else {
        const id = await window.relay.call<string>('history', query)
        const task = (await window.relay.call<State>('state')).tasks.find(t => t.id === id)
        dialog.current?.close()
        if (task) open(task)
      }
    } catch (e: any) {
      fail(e.message.replace(/^.*?Error: /, ''))
    } finally { wait(false) }
  }
  if (!projects.length) return null
  const filtered = entries?.filter(e => e.title.toLowerCase().includes(filter.trim().toLowerCase()))
  return <>
    <button className="secondary" onClick={() => {
      if (!selected) select(projects[0].id)
      dialog.current?.showModal()
    }}><Import size={15}/>{ui('导入历史')}</button>
    <dialog className="historyImport" aria-label={ui('导入历史会话')} ref={dialog} onClose={reset}
      onCancel={e => { if (busy) e.preventDefault() }}>
      <div className="form">
        <div className="row">
          {preview && <button title={ui('返回历史列表')} disabled={busy} onClick={() => { show(undefined); fail('') }}><ArrowLeft size={17} /></button>}
          <h2 className="spacer">{preview?.title || ui('导入历史会话')}</h2>
          <button title={ui('关闭导入')} disabled={busy} onClick={() => dialog.current?.close()}><X size={17}/></button>
        </div>
        {!preview ? <>
          <div className="historySource">
            <label>{ui('本地项目')}<select value={project} disabled={busy} onChange={e => { select(e.target.value); reset() }}>
              {projects.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
            </select></label>
            <label>{ui('来源 Agent')}<select value={agent} disabled={busy} onChange={e => { choose(e.target.value); reset() }}>
              {state.agents.map(a => <option value={a.id} key={a.id}>{a.name}</option>)}
            </select></label>
            <button className="secondary" disabled={busy || !selected || !agent} onClick={() => request('list')}>
              {entries ? ui('重新读取') : ui('读取列表')}
            </button>
          </div>
          <div className="hint">{ui('通过所选适配器读取项目根目录的 ACP 历史。只查未归档会话，最多 100 条。选择一条预览，不会发送消息。')}</div>
          {!!entries?.length && <input type="search" placeholder={ui('筛选历史会话')} value={filter} onChange={e => search(e.target.value)}/>}
          {entries && <div className="historyRows">
            {!filtered?.length && <div className="hint">{entries.length ? ui('未找到匹配的会话') : ui('当前目录没有历史会话。')}</div>}
            {filtered?.map(item => <button key={item.key} disabled={busy || item.imported}
              onClick={() => request('preview', item.key)}>
              <span>{item.title}</span>
              <small>{item.imported ? ui('已导入') : item.updated ? new Date(item.updated).toLocaleDateString(locale()) : ui('预览')}</small>
            </button>)}
          </div>}
        </> : <>
          <div className="hint">{ui('将文本副本保存在本机。')}{preview.clipped && ui('较早内容已截断。')}{ui('不复制文件、图片、工具输出或原会话的授权。')}</div>
          <div className="historyRows">{preview.messages.map((message, i) =>
            <section key={i}><b>{message.role === 'user' ? ui('你') : 'Agent'}</b><pre>{message.text}</pre></section>)}</div>
          <label className="inline"><input type="checkbox" checked={context} onChange={e => include(e.target.checked)}/>
            {ui('首次发送时附上最近 12 条对话（最多 1.6 万字）')}</label>
          <div className="row">
            <span className="hint spacer">{selected?.base ? ui('首次发送时从 ') + (selected.workflow?.baseBranch || selected.base) + ui(' 创建工作区。') : ui('继续时使用原项目目录。')}</span>
            <button className="primary" disabled={busy} onClick={() => request('copy', preview.key)}>{ui('导入并查看')}</button>
          </div>
        </>}
        {busy && <div role="status">{ui('处理中…')}</div>}
        {error && <div className="error" role="alert">{error}</div>}
      </div>
    </dialog>
  </>
}
