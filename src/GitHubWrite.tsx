import { ui } from './i18n'
import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Ellipsis } from 'lucide-react'
import type { GitHubDetail } from '../desktop/githubTypes'
import './github-write.css'

type Props = {
  project: string
  repo: string
  kind: 'issue' | 'pull'
  item: GitHubDetail
  onChange: () => void
}

export function GitHubWrite({ project, repo, kind, item, onChange }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [action, choose] = useState('comment')
  const [body, write] = useState('')
  const [reviewers, setReviewers] = useState('')
  const [thread, select] = useState('')
  const [method, setMethod] = useState('SQUASH')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const pull = kind === 'pull'
  const sha = item.pull?.headRefOid
  const threads = item.threads ?? []
  const picked = threads.find(t => t.id === thread)
  const state = item.state.toUpperCase()
  const options = new Map([['comment', ui('发布评论')]])
  if (state === 'OPEN') {
    if (pull) {
      const draft = item.draft ?? item.pull?.isDraft
      if (!item.queued) options.set(draft ? 'ready' : 'draft', draft ? ui('标记为就绪') : ui('转为草稿'))
      options.set('review', ui('请求审查'))
      if (threads.length) options.set('resolve', ui('解决审查讨论'))
      if (item.queued) options.set('dequeue', ui('退出合并队列'))
      else if (!draft) {
        options.set('enqueue', ui('加入合并队列'))
        options.set('merge', ui('合并 PR'))
      }
    }
    if (!item.queued) options.set('close', ui('关闭'))
  } else if (state === 'CLOSED') options.set('reopen', ui('重新打开'))
  const disabled = busy || !options.has(action) || (pull && !sha) ||
    (action === 'comment' && !body.trim()) || (action === 'review' && !reviewers.trim()) ||
    (action === 'resolve' && !picked)
  async function submit() {
    if (disabled) return
    wait(true)
    fail('')
    try {
      const result = await window.relay.call('githubWrite', {
        project, repo, kind, number: item.number, action, sha, base: item.base,
        ...(action === 'comment' && { body }),
        ...(action === 'review' && { reviewers }),
        ...(action === 'resolve' && { thread }),
        ...(action === 'merge' && { method }),
      })
      if (result === true) {
        dialog.current?.close()
        if (action === 'comment') write('')
        choose('comment')
        onChange()
      }
    } catch (e) {
      fail(e instanceof Error ? e.message.replace(/^.*Error: /, '') : ui('操作失败，请刷新后重试。'))
    } finally {
      wait(false)
    }
  }
  return <>
    <button className="secondary" aria-haspopup="dialog" onClick={() => {
      choose('comment')
      fail('')
      select(threads[0]?.id || '')
      dialog.current?.showModal()
    }}><Ellipsis size={14} />{ui('更多操作')}</button>
    {createPortal(<dialog ref={dialog} className="githubWrite" aria-label={ui('GitHub 操作')}
      onCancel={e => { if (busy) e.preventDefault() }}
      onKeyDown={e => e.stopPropagation()}>
      <div className="form">
        <div>
          <strong>{repo} · {pull ? 'PR' : 'Issue'} #{item.number}</strong>
          <p>{item.title}</p>
          {pull && <code>{sha ? sha.slice(0, 12) : ui('请刷新提交信息')} → {item.base}</code>}
        </div>
        <label>{ui('操作')}
          <select value={action} disabled={busy} onChange={e => { choose(e.target.value); fail('') }}>
            {[...options].map(([key, text]) => <option key={key} value={key}>{text}</option>)}
          </select>
        </label>
        {action === 'comment' && <label>{ui('评论内容')}
          <textarea maxLength={60000} value={body} onChange={e => write(e.target.value)}
            disabled={busy} placeholder={ui('支持 GitHub Markdown')} />
        </label>}
        {action === 'review' && <label>{ui('审查者')}
          <input disabled={busy} placeholder={ui('GitHub 用户名，多个用逗号分隔')} value={reviewers}
            onChange={e => setReviewers(e.target.value)} />
        </label>}
        {action === 'resolve' && <label>{ui('待解决的讨论')}
          <select value={thread} disabled={busy} onChange={e => select(e.target.value)}>
            {threads.map((t, i) => <option key={t.id} value={t.id}>{i + 1} · {t.path}</option>)}
          </select>
          {picked && <pre>{picked.body}</pre>}
        </label>}
        {action === 'merge' && <label>{ui('合并方式')}
          <select disabled={busy} value={method} onChange={e => setMethod(e.target.value)}>
            <option value="SQUASH">{ui('压缩为一次提交')}</option>
            <option value="MERGE">{ui('创建合并提交')}</option>
            <option value="REBASE">{ui('变基并合并')}</option>
          </select>
        </label>}
        {error && <div role="alert">{error}</div>}
        <div className="hint">{action === 'enqueue' ? ui('需启用合并队列，条件满足后 GitHub 将自动合并。') :
          ui('下一步会显示系统确认框，确认后才会更改 GitHub。')}</div>
        <div className="row">
          <span className="spacer" />
          <button className="secondary" disabled={busy} onClick={() => dialog.current?.close()}>{ui('取消')}</button>
          <button className="primary" disabled={disabled} onClick={submit}>{busy ? ui('处理中…') : ui('下一步')}</button>
        </div>
      </div>
    </dialog>, document.body)}
  </>
}
