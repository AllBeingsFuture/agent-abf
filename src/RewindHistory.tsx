import { ui, uiLabel, locale } from './i18n'
import { useEffect, useState } from 'react'
import type { Message } from '../desktop/shared'
import './rewind.css'

type Page = { messages: Message[]; total: number; at: number }
const names = { user: '我', agent: 'Agent', system: '系统', tool: '工具' }
export default function RewindHistory({ id, record, append }: {
  id: string; record: NonNullable<Message['rewound']>; append: (text: string) => void
}) {
  const [open, toggle] = useState(false)
  const [page, show] = useState<Page>()
  const [offset, move] = useState(0)
  const [error, fail] = useState('')
  useEffect(() => {
    if (!open) return
    let current = true
    show(undefined); fail('')
    void window.relay.call<Page>('rewindHistory', { id, key: record.key, offset }).then(
      data => { if (current) show(data) },
      () => { if (current) fail(ui('无法读取本地回退记录。')) },
    )
    return () => { current = false }
  }, [open, id, record.key, offset])
  return <details className="agentPlan rewindRecord" onToggle={e => toggle(e.currentTarget.open)}>
    <summary>{ui('会话已回退 · 查看')} {record.count} {ui('条原始记录')}</summary>
    {open && <>
      <p>{ui('文件和 Git 提交保留。以下内容已移出当前 Agent 上下文。')}</p>
      {error ? <p role="alert">{error}</p> : page ? <>
        <div className="rewindPage" key={offset}>
          {page.messages.map((m, i) => m.rewound ? <RewindHistory key={m.rewound.key} id={id} record={m.rewound} append={append}/> :
            <section key={i}>
              <div className="row"><b>{uiLabel(names[m.role])}</b><span className="spacer"/>
                {m.role === 'user' && <button onClick={() => append(m.text)}>{ui('追加到草稿')}</button>}</div>
              <div>{m.text}</div>
              {m.images?.map(img => <img key={img.id} alt={ui('原消息附图')} src={img.preview}/>)}
              {(m.output || m.compact) && <pre>{m.output || m.compact?.error || m.compact?.summary}</pre>}
            </section>)}
        </div>
        <div className="row"><time>{new Date(page.at).toLocaleString(locale())}</time><span className="spacer"/>
          {offset > 0 && <button onClick={() => move(offset - 50)}>{ui('上一页')}</button>}
          {offset + page.messages.length < page.total && <button onClick={() => move(offset + 50)}>{ui('下一页')}</button>}
        </div>
      </> : <p>{ui('正在读取…')}</p>}
    </>}
  </details>
}
