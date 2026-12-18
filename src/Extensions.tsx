import { ui } from './i18n'
import { useState } from 'react'
import { Blocks, RefreshCw } from 'lucide-react'
import type { Project } from '../desktop/shared'
import './extensions.css'

type Inventory = {
  skills: string[]
  mcp: { path: string; names: string[]; exists: boolean }[]
  warnings: string[]
}
type Draft = { path: string; text: string; version: string }

export function Extensions({ project, call }: {
  project: Project
  call: (op: string, d?: any) => Promise<any>
}) {
  const [inventory, setInventory] = useState<Inventory>()
  const [draft, setDraft] = useState<Draft>()
  const [base, setBase] = useState('.agents/skills')
  const [name, setName] = useState('')
  const [confirmed, confirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState('')
  async function run(action: string, fields = {}) {
    setBusy(true)
    try {
      return await call('extensions', { project: project.id, action, ...fields })
    } finally { setBusy(false) }
  }
  async function refresh() {
    setInventory(await run('list'))
  }
  async function edit(path: string) {
    const file = await run('read', { path })
    if (!file) return
    setSaved('')
    confirm(false)
    const template = path.endsWith('SKILL.md')
      ? '---\nname: ' + path.split('/')[2] + '\ndescription: \n---\n\n'
      : path.endsWith('.json') ? '{\n  "mcpServers": {}\n}\n' : '# [mcp_servers.example]\n# command = "example"\n'
    setDraft({ path, version: file.version, text: file.version ? file.text : template })
  }
  async function save() {
    if (!draft || !confirmed || busy) return
    if (await run('save', { ...draft, confirmed })) {
      setSaved(draft.path)
      setDraft(undefined)
      setName('')
      await refresh()
    }
  }
  return (
    <section className="setup extensions">
      <div className="row">
        <Blocks size={17} />
        <h3>{ui('项目技能与 MCP')}</h3>
        <span className="spacer" />
        {!draft && <button className="secondary" disabled={busy} onClick={refresh}>
          <RefreshCw />{inventory ? ui('刷新') : ui('查看配置')}
        </button>}
      </div>
      <p>{ui('仅管理「')}{project.name}{ui('」的本地文件。能否加载取决于 Agent 及其信任设置。')}
        {project.base && ui('新 Git 工作区仅包含已提交的配置。')}</p>
      {draft ? (
        <div className="form">
          <label>{draft.path}
            <textarea value={draft.text} disabled={busy} spellCheck={false} onChange={(e) => {
              confirm(false)
              setDraft({ ...draft, text: e.target.value })
            }} />
          </label>
          <div className="hint">{ui('请勿在项目配置中写入密钥。MCP 服务可能在 Agent 启动时运行本地命令。')}</div>
          <div className="row">
            <label className="inline">
              <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
              {ui('已核对并信任以上内容')}
            </label>
            <span className="spacer" />
            <button className="secondary" disabled={busy} onClick={() => setDraft(undefined)}>{ui('取消')}</button>
            <button className="primary" disabled={!confirmed || busy || !draft.text.trim()} onClick={save}>{ui('保存到项目')}</button>
          </div>
        </div>
      ) : inventory && <>
        {saved && <p role="status">{ui('已保存')} {saved}</p>}
        {!!inventory.warnings.length && <div className="error">{ui('无法读取或解析')} {inventory.warnings.join('、')}</div>}
        <strong>{ui('技能 ·')} {inventory.skills.length}</strong>
        {inventory.skills.map((path) => (
          <div className="row extItem" key={path}>
            <code>{path}</code>
            <button className="secondary" disabled={busy} onClick={() => edit(path)}>{ui('编辑')}</button>
          </div>
        ))}
        <div className="form">
          <div className="row extItem">
            <select aria-label={ui('技能目录')} value={base} onChange={(e) => setBase(e.target.value)}>
              {['.agents/skills', '.claude/skills', '.codex/skills'].map((dir) => <option key={dir}>{dir}</option>)}
            </select>
            <input aria-label={ui('技能名称')} placeholder={ui('技能名，如 review-code')} value={name} onChange={(e) => setName(e.target.value)} />
            <button className="secondary" disabled={busy || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64 || inventory.skills.includes(base + '/' + name + '/SKILL.md')}
              onClick={() => edit(base + '/' + name + '/SKILL.md')}>{ui('新建技能')}</button>
          </div>
        </div>
        <strong>{ui('MCP 服务')}</strong>
        {inventory.mcp.map(({ path, names, exists }) => (
          <div className="row extItem" key={path}>
            <div><code>{path}</code><div className="hint">{names.join('、') || ui('暂无服务')}</div></div>
            <button className="secondary" disabled={busy} onClick={() => edit(path)}>{exists ? ui('编辑') : ui('创建配置')}</button>
          </div>
        ))}
      </>}
    </section>
  )
}
