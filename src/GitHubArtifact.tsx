import { ui, locale } from './i18n'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MessageSquarePlus, Search } from 'lucide-react'
import type { GitHubList } from '../desktop/githubTypes'
import './github-artifact.css'

type Props = { project: string; file: string; text: string; dirty: boolean; disabled: boolean }
const message = (error: unknown) => error instanceof Error ? error.message.replace(/^.*Error: /, '') : ui('GitHub 操作失败。')

export function GitHubArtifact(props: Props) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="secondary" disabled={props.disabled} onClick={() => setOpen(true)}>
      <MessageSquarePlus />{ui('发到 Issue')}
    </button>
    {open && createPortal(<Review {...props} close={() => setOpen(false)} />, document.body)}
  </>
}

function Review({ project, file, text, dirty, close }: Props & { close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null)
  const [repo, setRepo] = useState('')
  const [query, setQuery] = useState('')
  const [list, setList] = useState<GitHubList>()
  const [number, select] = useState(0)
  const [body, edit] = useState(text)
  const [approved, approve] = useState(false)
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState({ query: '' })
  const invalid = body.length > 60000 ? ui('评论超过 60,000 字符，请精简后再发布。')
    : /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(body)
      ? ui('请移除控制字符或双向文本控制符。') : ''
  const ready = !!repo && !!number && !!body.trim() && !invalid && !loading && !sending && !sent

  useEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  useEffect(() => {
    let active = true
    async function load() {
      setError('')
      setLoading(true)
      setList(undefined)
      try {
        const name = await window.relay.call<string>('github', { project, action: 'repo' })
        if (!active) return
        setRepo(name)
        const next = await window.relay.call<GitHubList>('github', {
          project, repo: name, action: 'list', kind: 'issue', filter: 'open', query: search.query,
        })
        if (active) setList({ ...next, items: next.items.filter(item => item.state === 'OPEN') })
      } catch (error) {
        if (active) setError(message(error))
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => { active = false }
  }, [project, search])

  async function publish() {
    if (!ready || !approved) return
    setSending(true)
    approve(false)
    setError('')
    try {
      const ok = await window.relay.call('githubWrite', {
        project, repo, kind: 'issue', number, action: 'comment', body,
      })
      if (ok) setSent(true)
    } catch (error) {
      setError(message(error))
    } finally {
      setSending(false)
    }
  }

  return <dialog ref={modal} className="githubArtifact" aria-label={ui('将产物发到 GitHub Issue')}
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); if (!sending) close() }}>
    <h2>{sent ? ui('评论已发布') : ui('将产物发到 GitHub Issue')}</h2>
    <div className="artifactPath" title={file}>{dirty ? ui('未保存的草稿') : ui('当前预览')} · {file}</div>
    {sent ? <div role="status">{repo} #{number}</div> : <>
      <form className="row" onSubmit={event => {
        event.preventDefault()
        if (!sending && !loading) { select(0); approve(false); setSearch({ query: query.trim() }) }
      }}>
        <input type="search" aria-label={ui('搜索 Issue')} placeholder={ui('关键词或 #123')}
          value={query} maxLength={150} disabled={sending || loading}
          onChange={e => { setQuery(e.target.value); select(0); approve(false); setList(undefined) }} />
        <button className="secondary" disabled={sending || loading}><Search />{ui('搜索')}</button>
      </form>
      <select aria-label={ui('目标 Issue')} disabled={sending || !list?.items.length}
        value={number} onChange={e => { select(Number(e.target.value)); approve(false) }}>
        <option value={0}>{loading ? ui('正在读取 Issue…') : list?.items.length === 0
          ? ui('未找到开放的 Issue') : ui('选择开放的 Issue')}</option>
        {list?.items.map(item =>
          <option key={item.number} value={item.number}>#{item.number} · {item.title}</option>)}
      </select>
      <div className="row">
        <strong>{repo}{number ? ' #' + number : ''}</strong>
        {list?.hasMore && !number && <span>{ui('可搜索更多 Issue')}</span>}
        <span className="spacer" />
        <span>{body.length.toLocaleString(locale())} / 60,000</span>
      </div>
      <textarea aria-label={ui('完整评论内容')} spellCheck={false} value={body} readOnly={sending}
        onChange={e => { edit(e.target.value); approve(false) }} />
      <div className="artifactWarning">{ui('以上内容将作为 Markdown 评论公开给有权查看该 Issue 的人。请移除密钥、个人信息和内部资料。编辑评论不会改动原文件。')}</div>
      {(invalid || error) && <div role="alert">{invalid || error}</div>}
      <label className="row">
        <input type="checkbox" disabled={!ready} checked={approved} onChange={e => approve(e.target.checked)} />
        {ui('我已核对目标 Issue 和完整评论')}
      </label>
    </>}
    <div className="row">
      <span className="spacer" />
      <button className="secondary" disabled={sending} onClick={close}>{sent ? ui('关闭') : ui('取消')}</button>
      {!sent && <button className="primary" disabled={!ready || !approved}
        onClick={publish}>{sending ? ui('确认中…') : ui('发布评论')}</button>}
    </div>
  </dialog>
}
