import { metaGap } from './platform'
import { useEffect, useRef, useState } from 'react'
import { GitFork, X } from 'lucide-react'
import type { Agent, Message, Task } from '../desktop/shared'
import { chatModes, codexModes, defaultChatMode, type CodexMode } from '../desktop/permissions'
import './fork.css'

type Options = { history: Message[]; head: string; dirty: boolean }

export function Fork({ task, index, agents, close, open }: {
  task: Task
  index: number
  agents: Agent[]
  close: () => void
  open: (id: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [options, setOptions] = useState<Options>()
  const [agent, choose] = useState(() => agents.find(a => a.id === task.agent)?.id ?? '')
  const [mode, setMode] = useState<CodexMode>()
  const [chat, setChat] = useState(false)
  const modes = chat ? chatModes : codexModes
  const permission = mode ?? (chat ? defaultChatMode : 'workspace-write')
  const [text, edit] = useState('')
  const [error, fail] = useState('')
  const [saving, wait] = useState(false)
  const id = task.id
  useEffect(() => {
    let current = true
    dialog.current?.showModal()
    void window.relay.call<Options>('forkOptions', { id, index }).then(data => {
      if (!current) return
      setOptions(data)
      setChat(!data.head)
    }, e => { if (current) fail(e.message) })
    return () => { current = false }
  }, [id, index])
  async function submit() {
    if (saving || !agent || !text.trim() || !options) return
    wait(true)
    try {
      open(await window.relay.call('fork', { id, index, text, mode: permission, agent, chat, head: options.head }))
    } catch (e: any) {
      fail(e.message.replace(/^.*?Error: /, ''))
      wait(false)
    }
  }
  return <dialog className="forkDialog" ref={dialog} aria-label="新建会话分支"
    onCancel={e => { if (saving) e.preventDefault() }} onClose={close}>
    <form className="form" onSubmit={e => { e.preventDefault(); void submit() }}>
      <div className="row"><GitFork size={17} /><h2 className="spacer">从这条回复分支</h2>
        <button type="button" title="取消分支" disabled={saving} onClick={close}><X size={16} /></button>
      </div>
      {options ? <>
        <details>
          <summary>查看将交给新 Agent 的 {options.history.length} 条对话文本{metaGap}AG-{task.seq}</summary>
          <pre>{options.history.map(m => (m.role === 'user' ? '你' : 'Agent') + metaGap + m.text).join('\n\n')}</pre>
        </details>
        <label>分支类型
          <select value={chat ? 'chat' : 'git'} disabled={saving} onChange={e => setChat(e.target.value === 'chat')}>
            {options.head && <option value="git">新 Git 工作区{metaGap}当前提交 {options.head.slice(0, 8)}</option>}
            <option value="chat">独立聊天{metaGap}无工作区</option>
          </select>
        </label>
        <p className={options.dirty && !chat ? 'hint dirty' : 'hint'}>{chat
          ? '只传递对话文本，不复制原目录和项目规则。'
          : (options.dirty ? '检测到未提交改动或分支变化。' : '') +
            '代码从当前分支的已提交版本开始，交付时会包含继承的提交。未提交改动留在原工作区。选择较早回复只影响对话范围。'}</p>
        <div className="row">
          <label className="spacer">执行 Agent
            <select required value={agent} disabled={saving} onChange={e => choose(e.target.value)}>
              {!agent && <option value="">请重新选择 Agent</option>}
              {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          {agent === 'codex' && <label className="spacer">Codex 权限
            <select value={permission} disabled={saving} onChange={e => setMode(e.target.value as CodexMode)}>
              {Object.entries(modes).map(([id, value]) => <option key={id} value={id}>{value.name}</option>)}
            </select>
          </label>}
        </div>
        {agent && <p className="hint">{agent === 'codex' ? modes[permission].detail : '权限取决于适配器，请确认所选 Agent 可信。'}</p>}
        <textarea placeholder="在这个分支里尝试什么？" aria-label="分支指令" value={text}
          maxLength={24000} onChange={e => edit(e.target.value)} disabled={saving} autoFocus />
        <button className="primary" disabled={saving || !agent || !text.trim()}>创建分支并发送</button>
      </> : !error && <p>正在核对分支…</p>}
      {error && <p role="alert" className="error">{error}</p>}
    </form>
  </dialog>
}
