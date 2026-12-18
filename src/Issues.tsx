import { ui } from './i18n'
import { drafts } from './prompts'
import { useState } from 'react'
import { CircleDot, LoaderCircle } from 'lucide-react'
import type { Project } from '../desktop/shared'

type Issue = { number: number; title: string; body: string; url: string }

export function Issues({ project, onImport, call }: {
  project: Project
  onImport: (text: string) => void
  call: (op: string, data: { project: string }) => Promise<Issue[] | null>
}) {
  const [items, setItems] = useState<Issue[] | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    setBusy(true)
    try {
      setItems(await call('issues', { project: project.id }))
    } finally {
      setBusy(false)
    }
  }

  function choose(number: number) {
    const issue = items?.find((item) => item.number === number)
    if (!issue) return
    const quote = [issue.title, issue.body].join('\n').trim().replace(/^/gm, '> ')
    onImport(`GitHub Issue #${number} · ${issue.url}\n${drafts.issue}\n${quote}`)
    setItems(null)
  }

  return (
    <div className="row">
      <button type="button" onClick={load} disabled={busy} title={ui('读取最近 30 条未关闭的 Issue')}>
        {busy ? <LoaderCircle className="spin" size={15} /> : <CircleDot size={15} />}
        {busy ? ui('读取中…') : items ? ui('刷新 Issue') : ui('导入 GitHub Issue')}
      </button>
      {items && (items.length ? (
        <select
          aria-label={ui('选择 GitHub Issue')}
          value=""
          style={{ flex: 1, minWidth: 0 }}
          disabled={busy}
          onChange={(event) => choose(Number(event.target.value))}
        >
          <option disabled value="">{ui('选择 Issue，添加到草稿')}</option>
          {items.map(({ number, title }) => (
            <option key={number} value={number}>#{number} {title}</option>
          ))}
        </select>
      ) : <span className="hint">{ui('没有未关闭的 Issue')}</span>)}
    </div>
  )
}
