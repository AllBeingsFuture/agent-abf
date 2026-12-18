import { ui } from './i18n'
import { useLayoutEffect, useRef, useState } from 'react'
import { GitPullRequest, Link2Off } from 'lucide-react'
import type { PullPreview } from '../desktop/githubTypes'
import type { Task } from '../desktop/shared'
import './pull-tracking.css'

export function PullTracking({ t, action }: {
  t: Task; action: (op: string, data: object) => Promise<any>
}) {
  const [open, toggle] = useState(false)
  const [value, edit] = useState('')
  const [preview, show] = useState<PullPreview>()
  const [pending, wait] = useState(false)
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (open) panel.current?.scrollIntoView({ block: 'nearest' })
  }, [open, preview])
  const w = t.workflow
  async function submit() {
    if (pending) return
    wait(true)
    try {
      if (t.pr) await action('trackPull', { unlink: t.pr.url })
      else if (preview) { await action('trackPull', { preview }); show(undefined) }
      else show(await action('previewPull', { value: value.trim() }) || undefined)
    } finally { wait(false) }
  }
  if (!open) return <button className="secondary" onClick={() => toggle(true)}>
    {t.pr ? <><Link2Off/>{ui('取消关联 PR')}</> : <><GitPullRequest/>{ui('关联已有 PR')}</>}
  </button>
  return <section ref={panel} className="trackPull">
    {t.pr ? <p>{ui('停止跟踪 #')}{t.pr.number}{ui('？该 PR 将保留在 GitHub，当前任务不会再自动关联它。')}</p> : <>
      <label>{ui('PR 编号或链接')}
        <input autoFocus value={value} maxLength={256} placeholder={ui('#42 或 GitHub 链接')} disabled={pending}
          onChange={e => { edit(e.target.value); show(undefined) }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') toggle(false)
            if (e.key === 'Enter' && value.trim() && !preview) { e.preventDefault(); void submit() }
          }}/>
      </label>
      {preview && <div className="pullPreview">
        <b>{preview.repo} #{preview.number}</b>
        <p>{preview.title}</p><p>{preview.head} → {preview.base} · {preview.sha.slice(0, 8)}</p>
        <p>{preview.watch ? ui('来源分支、目标或提交与工作区不一致。仅跟踪状态，禁用推送和自动修复。') :
          ui('与当前工作区一致。') + (w?.autoCI || w?.autoConflict || w?.autoFeedback ? ui('后续刷新会执行本任务已启用的自动修复规则。') : '')}</p>
      </div>}
    </>}
    <p className="hint">{ui('此操作仅更新本机记录，工作区保持原样。')}</p>
    <div className="row">
      <button disabled={pending} onClick={() => toggle(false)}>{ui('取消')}</button>
      <span className="spacer"/>
      <button className="secondary" disabled={pending || (!t.pr && !value.trim())} onClick={submit}>
        {pending ? ui('处理中…') : t.pr ? ui('停止跟踪') : preview ? preview.watch ? ui('仅跟踪状态') : ui('确认关联') : ui('核对 PR')}
      </button>
    </div>
  </section>
}
