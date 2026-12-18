import { ui, uiLabel } from './i18n'
import { reviewNote } from './prompts'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Columns2, ListTree, MessageSquarePlus, RefreshCw, Search, X } from 'lucide-react'
import type { Task } from '../desktop/shared'
import type { ChangeList, FilePatch } from '../desktop/patchLines'
import { patchRows, type PatchLine } from '../desktop/patchLines'
import './changes.css'

const scopes: Record<string, string> = { task: '整个任务', target: '相对目标分支', working: '未提交', staged: '已暂存' }
const labels: Record<string, string> = { A: '新增', D: '已删除', M: '修改', T: '类型变化', '?': '未跟踪', U: '冲突' }
const errorText = (e: Error) => e.message.replace(/^.*?Error: /, '')

type Anchor = { path: string; scope: string; location: string; promptLocation: string; code: string }
function Side({ line, side, comment }: {
  line?: PatchLine
  side?: 'before' | 'after'
  comment: (location: string, code: string, promptLocation: string) => void
}) {
  if (!line) return <div className="patchSpacer" />
  const { before, after, text } = line
  const old = side === 'before' || after === undefined
  const location = (old ? ui('旧版第 ') + before : ui('新版第 ') + after) + ui(' 行')
  const sign = before == null ? '+' : after == null ? '−' : ' '
  return <div className={'codeLine ' + (before == null ? 'added' : after == null ? 'deleted' : '')}>
    <button type="button" aria-label={location + ui('添加意见')} onClick={() => comment(location, text, old ? 'old line ' + before : 'new line ' + after)} title={ui('添加行评论')}>
      {side !== 'after' && <span>{before}</span>}
      {side !== 'before' && <span>{after}</span>}
      <span>{sign}</span>
    </button>
    <code>{text || ' '}</code>
  </div>
}

function Patch({ value, split, comment }: {
  value: FilePatch
  split: boolean
  comment: (location: string, code: string, promptLocation: string) => void
}) {
  const rows = useMemo(() => patchRows(value.patch, split), [value.patch, split])
  return <div className="scroll patchView">
    {value.truncated && <div className="patchWarning">{ui('当前文件差异已截断，请在工作目录核对完整内容。')}</div>}
    {!rows.length && <div className="blank">{ui('没有文本差异，请刷新文件列表。')}</div>}
    {rows.map(({ meta, left, right }, index) => meta !== undefined ?
      <div className="patchInfo" key={index}>{meta}</div> : split ?
        <div className="patchSplit" key={index}>
          <Side line={left} side="before" comment={comment} />
          <Side line={right} side="after" comment={comment} />
        </div> : <Side key={index} line={left || right} comment={comment} />)}
  </div>
}

export function Changes({ task, append, chat }: { task: Task; append: (value: string) => void; chat: () => void }) {
  const source = task.github?.baseSha
  const [scope, setScope] = useState(source ? 'source' : task.forkOf?.head && task.base ? 'target' : 'task')
  const [selected, select] = useState('')
  const [list, setList] = useState<ChangeList>()
  const [loaded, setPatch] = useState<{ path: string; scope: string; value: FilePatch }>()
  const [query, search] = useState('')
  const [error, fail] = useState('')
  const [version, refresh] = useState(0)
  const [tree, showTree] = useState(true)
  const [split, showSplit] = useState(localStorage.patchMode === 'split')
  const [anchor, setAnchor] = useState<Anchor>()
  const [note, edit] = useState('')
  const [inserted, record] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const { id, phase } = task
  useEffect(() => {
    let closed = false
    fail('')
    setList(undefined)
    setPatch(undefined)
    void window.relay.call<ChangeList>('changes', { id, scope }).then(result => {
      if (!closed) setList(result)
    }, e => { if (!closed) fail(errorText(e)) })
    return () => { closed = true }
  }, [id, phase, scope, version])
  const files = list?.files.filter(f => f.path.toLowerCase().includes(query.toLowerCase())) ?? []
  const file = files.find(f => f.path === selected) ?? files[0]
  const path = file?.path
  const patch = loaded && loaded.path === path && loaded.scope === scope ? loaded.value : undefined
  useEffect(() => {
    if (!path) return
    let closed = false
    setPatch(undefined)
    fail('')
    void window.relay.call<FilePatch>('changes', { id, scope, path }).then(result => {
      if (!closed) setPatch({ path, scope, value: result })
    }, e => { if (!closed) fail(errorText(e)) })
    return () => { closed = true }
  }, [list, path, id, scope])

  function comment(location: string, code: string, promptLocation = '') {
    if (!path) return
    setAnchor({ path, location, promptLocation, code, scope: scope.slice(0, 8) })
    edit('')
    dialog.current?.showModal()
  }
  function insert() {
    if (!anchor || !note.trim()) return
    const { scope, promptLocation, path, code } = anchor
    append(reviewNote(scope, path, promptLocation, code, note.trim()))
    record(n => n + 1)
    dialog.current?.close()
  }
  return <div className="changesView">
    <div className="changeTools">
      <button aria-pressed={tree} title={ui('文件列表')} onClick={() => showTree(!tree)}><ListTree size={16} /></button>
      <select aria-label={ui('差异范围')} value={scope} onChange={e => { setScope(e.target.value); search('') }}>
        {source && <option value="source">{ui('PR 原始改动')}</option>}
        {Object.entries(scopes).map(([id, label]) => id === 'target' && (!task.base || task.github?.sha || task.legacyImport?.sha) ? null :
          <option key={id} value={id}>{id === 'target' ? uiLabel(label) + ' · ' + task.base : uiLabel(label)}</option>)}
        {!list && !scopes[scope] && <option value={scope}>{scope.slice(0, 8)}</option>}
        {!!list?.commits.length && <optgroup label={ui('最近提交')}>
          {list.commits.map(c => <option key={c.hash} value={c.hash}>{c.hash.slice(0, 8)} · {c.title}</option>)}
        </optgroup>}
      </select>
      <span>{list && list.files.length + (list.partial ? '+' : '') + ui(' 个文件')}</span>
      <div className="spacer" />
      <button aria-pressed={split} onClick={() => {
        localStorage.patchMode = split ? 'unified' : 'split'
        showSplit(!split)
      }}><Columns2 size={15} />{ui('并排')}</button>
      <button onClick={() => refresh(v => v + 1)} title={ui('刷新文件改动')}><RefreshCw size={15} />{ui('刷新')}</button>
    </div>
    <div className="changeBody">
      {tree && <div className="changeTree">
        <label className="row"><Search size={14} /><input type="search" placeholder={ui('筛选文件')} aria-label={ui('筛选文件')}
          value={query} onChange={e => search(e.target.value)} /></label>
        {list?.partial && <div className="patchWarning">{ui('仅列出前 1000 个文件')}</div>}
        {files.map(f => <button key={f.path} onClick={() => select(f.path)} aria-pressed={path === f.path}
          title={(uiLabel(labels[f.status] ?? f.status)) + ' · ' + f.path}>
          <b>{f.status}</b><span>{f.path}</span>
          {f.binary ? <small>{ui('二进制')}</small> : f.added != null && <small>+{f.added} <span>−{f.removed}</span></small>}
        </button>)}
      </div>}
      <div className="patchPanel">
        {path && <div className="row patchTitle">
          <span className="spacer" title={path}>{path}</span>
          <button onClick={() => comment('', '')} title={ui('添加文件意见')}><MessageSquarePlus size={15} />{ui('文件意见')}</button>
        </div>}
        {error ? <div className="patchWarning" role="alert">{error}</div> :
          !list || (path && !patch) ? <div className="blank">{ui('读取中…')}</div> :
          !path || !patch ? <div className="blank">{query ? ui('没有匹配的文件') : ui('没有文件改动')}</div> :
          <Patch key={path} value={patch} split={split} comment={comment} />}
      </div>
    </div>
    <div className="row patchFooter"><span className="spacer">
      {inserted ? inserted + ui(' 条意见已加入草稿，尚未发送') : scope === 'target'
        ? ui('从与 ') + task.base + ui(' 的共同提交开始，含未提交改动。') : ui('点击行号添加意见，可在对话中一起发送。')}
    </span><button onClick={chat}>{ui('返回对话')}</button></div>
    <dialog ref={dialog} aria-label={ui('添加审查意见')} className="changeComment">
      <form className="form" onSubmit={e => { e.preventDefault(); insert() }}>
        <div className="row"><h3 className="spacer">{ui('添加审查意见')}</h3>
          <button type="button" title={ui('取消评论')} onClick={() => dialog.current?.close()}><X size={16} /></button>
        </div>
        <div>{anchor?.path} · {anchor && (scopes[anchor.scope] ?? anchor.scope)} {anchor?.location}</div>
        {anchor?.code && <pre>{anchor.code.slice(0, 300)}</pre>}
        <textarea autoFocus aria-label={ui('审查意见')} placeholder={ui('需要调整什么？')} value={note}
          onChange={e => edit(e.target.value)} maxLength={4000} />
        <button className="primary" disabled={!note.trim()}>{ui('加入对话草稿')}</button>
      </form>
    </dialog>
  </div>
}
