import { metaGap } from './platform'
import { useEffect, useState, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Project } from '../desktop/shared'
import './extensions.css'

type Inventory = {
  roots: string[]
  labels: Record<string, string>
  skills: string[]
  mcp: { path: string; names: string[]; exists: boolean }[]
  warnings: string[]
}
type Draft = { path: string; label: string; text: string; version: string }

type Props = {
  project?: Project
  call: (op: string, d?: any) => Promise<any>
}

export function Extensions({ project, projects, call }: Props & { projects: Project[] }) {
  const [global, setGlobal] = useState(true)
  const [selected, select] = useState(project?.id)
  const current = projects.find(p => p.id === selected) ?? project
  const target = global ? undefined : current
  return <ExtensionEditor key={target?.id ?? 'global'} project={target} call={call}>
    <div className="extScopes" role="group" aria-label="配置范围">
      <button aria-pressed={!target} onClick={() => setGlobal(true)}>全局配置</button>
      <button aria-pressed={!!target} disabled={!current} title={current ? undefined : '请先添加项目'}
        onClick={() => setGlobal(false)}>项目配置</button>
    </div>
    {target && <select aria-label="配置项目" title={target.path} value={target.id} onChange={e => select(e.target.value)}>
      {projects.map(p => <option key={p.id} value={p.id}>
        {projects.some(other => p.id !== other.id && p.name === other.name) ? p.path : p.name}
      </option>)}
    </select>}
  </ExtensionEditor>
}

// Remount on scope changes so drafts, confirmations and pending reads stay local.
function ExtensionEditor({ project, call, children }: Props & { children: ReactNode }) {
  const [inventory, setInventory] = useState<Inventory>()
  const [draft, setDraft] = useState<Draft>()
  const [base, setBase] = useState('.agents/skills')
  const [name, setName] = useState('')
  const [confirmed, confirm] = useState(false)
  const [busy, setBusy] = useState(true)
  const [saved, setSaved] = useState('')
  async function run(action: string, fields = {}) {
    setBusy(true)
    try {
      const target = project ? { scope: 'project', project: project.id } : { scope: 'global' }
      return await call('extensions', { ...target, action, ...fields })
    } finally { setBusy(false) }
  }
  async function refresh() {
    const result = await run('list')
    if (result) setInventory(result)
  }
  useEffect(() => { void refresh() }, [])
  function label(path: string) {
    return inventory?.labels[path] ?? path
  }
  async function edit(path: string) {
    const file = await run('read', { path })
    if (!file) return
    setSaved('')
    confirm(false)
    const template = path.endsWith('SKILL.md')
      ? '---\nname: ' + path.split('/')[2] + '\ndescription: \n---\n\n'
      : path.endsWith('.json') ? '{\n  "mcpServers": {}\n}\n' : '# [mcp_servers.example]\n# command = "example"\n'
    setDraft({ path, label: file.label, version: file.version, text: file.text || template })
  }
  async function save() {
    if (!draft || !confirmed || busy) return
    const { path, version, text } = draft
    if (await run('save', { path, version, text, confirmed })) {
      setSaved(draft.label)
      setDraft(undefined)
      setName('')
      await refresh()
    }
  }
  return (
    <section className="extensions">
      <fieldset className="row extToolbar" disabled={busy || !!draft}>
        {children}
        <span className="spacer" />
        {!draft && <button className="secondary" onClick={refresh}>
          <RefreshCw />刷新
        </button>}
      </fieldset>
      <p>{project ? <>仅管理「{project.name}」的本地文件。{project.base && '新 Git 工作区仅包含已提交的项目配置。'}</>
        : '所有项目和独立聊天均可使用。更改也会影响本机同一用户的命令行工具。'}
        实际加载取决于 Agent 及其信任设置。</p>
      {!inventory && busy && <div className="hint" role="status">正在读取配置…</div>}
      {draft ? (
        <div className="form">
          <label>{draft.label}
            <textarea value={draft.text} disabled={busy} spellCheck={false} onChange={(e) => {
              confirm(false)
              setDraft({ ...draft, text: e.target.value })
            }} />
          </label>
          <div className="hint">{!project && !draft.path.endsWith('SKILL.md') && '这里只显示并保存 MCP 服务配置。'}请勿写入密钥。MCP 服务可能在 Agent 启动时运行本地命令。</div>
          <div className="row">
            <label className="inline">
              <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
              已核对并信任以上内容
            </label>
            <span className="spacer" />
            <button className="secondary" disabled={busy} onClick={() => setDraft(undefined)}>取消</button>
            <button className="primary" disabled={!confirmed || busy || !draft.text.trim()} onClick={save}>
              {project ? '保存到项目' : '保存到全局'}
            </button>
          </div>
        </div>
      ) : inventory && <>
        {saved && <p role="status">已保存 {saved}</p>}
        {!!inventory.warnings.length && <div className="error">无法读取或解析 {inventory.warnings.map(label).join('、')}</div>}
        <strong>技能{metaGap}{inventory.skills.length}</strong>
        {inventory.skills.map((path) => (
          <div className="row extItem" key={path}>
            <code>{label(path)}</code>
            <button className="secondary" disabled={busy} onClick={() => edit(path)}>编辑</button>
          </div>
        ))}
        <div className="form">
          <div className="row extItem">
            <select aria-label="技能目录" value={base} onChange={(e) => setBase(e.target.value)}>
              {inventory.roots.map(dir => <option key={dir} value={dir}>
                {dir === '.claude/skills' ? 'Claude Code' : 'Codex'}{metaGap}{label(dir)}
              </option>)}
            </select>
            <input aria-label="技能名称" placeholder="技能名，如 review-code" value={name} onChange={(e) => setName(e.target.value)} />
            <button className="secondary" disabled={busy || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64 || inventory.skills.includes(base + '/' + name + '/SKILL.md')}
              onClick={() => edit(base + '/' + name + '/SKILL.md')}>新建技能</button>
          </div>
        </div>
        <strong>MCP 服务</strong>
        {inventory.mcp.map(({ path, names, exists }) => (
          <div className="row extItem" key={path}>
            <div><b>{path.endsWith('.json') ? 'Claude Code' : 'Codex'}</b> <code>{label(path)}</code>
              <div className="hint">{inventory.warnings.includes(path) ? '无法读取服务' : names.join('、') || '暂无服务'}</div></div>
            <button className="secondary" disabled={busy} onClick={() => edit(path)}>{exists ? '编辑' : '创建配置'}</button>
          </div>
        ))}
      </>}
    </section>
  )
}
