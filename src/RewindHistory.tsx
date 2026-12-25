import { metaGap } from './platform'
import { useEffect, useState } from 'react'
import type { Message } from '../desktop/shared'
import { browserReply } from '../desktop/browserCompletion'
import { BrowserCompletions } from './TurnWork'
import { SentImages } from './images'
import './rewind.css'

type Page = { messages: Message[]; total: number; at: number }
const names = { user: '我', agent: 'Agent', system: '系统', tool: '工具' }
function HistoryText({ message }: { message: Message }) {
  const { titles, text } = browserReply(message)
  return <><BrowserCompletions titles={titles} />{text && <div>{text}</div>}</>
}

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
      () => { if (current) fail('无法读取本地回退记录。') },
    )
    return () => { current = false }
  }, [open, id, record.key, offset])
  return <details className="agentPlan rewindRecord" onToggle={e => toggle(e.currentTarget.open)}>
    <summary>会话已回退{metaGap}查看 {record.count} 条原始记录</summary>
    {open && <>
      <p>文件和 Git 提交保留。以下内容已移出当前 Agent 上下文。</p>
      {error ? <p role="alert">{error}</p> : page ? <>
        <div className="rewindPage" key={offset}>
          {page.messages.map((m, i) => m.rewound ? <RewindHistory key={m.rewound.key} id={id} record={m.rewound} append={append}/> :
            <section key={i}>
              <div className="row"><b>{names[m.role]}</b><span className="spacer"/>
                {m.role === 'user' && <button onClick={() => append(m.text)}>追加到草稿</button>}</div>
              <HistoryText message={m} />
              {!!m.images?.length && <SentImages id={id} images={m.images} />}
              {(m.output || m.compact) && <pre>{m.output || m.compact?.error || m.compact?.summary}</pre>}
            </section>)}
        </div>
        <div className="row"><time>{new Date(page.at).toLocaleString()}</time><span className="spacer"/>
          {offset > 0 && <button onClick={() => move(offset - 50)}>上一页</button>}
          {offset + page.messages.length < page.total && <button onClick={() => move(offset + 50)}>下一页</button>}
        </div>
      </> : <p>正在读取…</p>}
    </>}
  </details>
}
