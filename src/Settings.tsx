import { useState, type ReactNode } from 'react'
import { Archive, ArrowLeft, Blocks, Boxes, ChevronRight, Mic, Search, Settings2 } from 'lucide-react'
import { SpeechPreferences } from './speech/Preferences'
import type { Project, State, Task } from '../desktop/shared'
import { Extensions } from './Extensions'
import { ArchiveSettings } from './Sessions'
import './settings.css'

const sections = {
  general: { group: '应用', name: '通用', icon: Settings2, keywords: '外观 深色 浅色 主题 任务完成通知 提醒 声音 提示音 GitHub CLI' },
  agents: { group: '应用', name: 'Agent 管理', icon: Boxes, keywords: '助手 Codex Claude 登录 连接' },
  speech: { group: '应用', name: '语音', icon: Mic, keywords: '听写 转文字 朗读 文字转语音 麦克风 密钥 API Key DeepSeek OpenAI' },
  archive: { group: '数据与隐私', name: '已归档的会话', icon: Archive, keywords: '聊天 自动删除 保留时间 恢复' },
  extensions: { group: '集成', name: '项目技能与 MCP', icon: Blocks, keywords: '配置 Skills' },
}

type Props = {
  state: State
  project?: Project
  theme: string
  setTheme: (theme: string) => void
  agents: ReactNode
  call: (op: string, data?: any) => Promise<any>
  close: () => void
  open: (task: Task) => void
}

export function Settings({ state, project, theme, setTheme, agents, call, close, open }: Props) {
  const [section, select] = useState(sections.general)
  const [query, search] = useState('')
  const { enabled, sound } = state.notifications ?? { enabled: true, sound: true }
  const matches = Object.values(sections).filter(item =>
    (item.name + item.group + item.keywords).toLowerCase().includes(query.trim().toLowerCase()))
  return <div className="settingsView" onKeyDown={e => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    if (query) search('')
    else close()
  }}>
    <aside>
      <div className="traffic drag" />
      <button autoFocus className="backToApp" onClick={close}><ArrowLeft size={17} />返回应用</button>
      <label className="search">
        <Search size={16} />
        <input placeholder="搜索" aria-label="搜索设置" value={query} onChange={e => search(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && matches.length && !e.nativeEvent.isComposing) select(matches[0]) }} />
      </label>
      <nav aria-label="设置分类">
        {matches.map((item, index) => <div key={item.name}>
          {item.group !== matches[index - 1]?.group && <h3>{item.group}</h3>}
          <button aria-current={item === section ? 'page' : undefined} onClick={() => select(item)}>
            <item.icon />{item.name}
          </button>
        </div>)}
        {!matches.length && <p className="hint">没有匹配的设置</p>}
      </nav>
    </aside>
    <main>
      <div className="drag" />
      <div className="page" key={section.name}>
        <h1>{section.name}</h1>
        {section === sections.general && <>
          <div className="settingRow">
            <div><h3>外观</h3><p>选择应用的浅色或深色主题。</p></div>
            <select aria-label="外观" value={theme} onChange={e => setTheme(e.target.value)}>
              <option value="light">浅色</option>
              <option value="dark">深色</option>
            </select>
          </div>
          <div className="settingRow">
            <div><h3>任务完成通知</h3><p>任务完成时显示 macOS 通知，包含会话标题。</p></div>
            <input type="checkbox" role="switch" aria-label="任务完成通知" checked={enabled}
              onChange={e => call('notifications', { key: 'enabled', value: e.target.checked })} />
          </div>
          <div className="settingRow">
            <div><h3>通知提示音</h3><p>收到任务完成通知时播放提示音。</p></div>
            <input type="checkbox" role="switch" aria-label="通知提示音" disabled={!enabled} checked={sound}
              onChange={e => call('notifications', { key: 'sound', value: e.target.checked })} />
          </div>
          <div className="settingRow">
            <div><h3>归档管理</h3><p>查看已归档的会话，设置自动删除时间。</p></div>
            <button className="secondary" onClick={() => { search(''); select(sections.archive) }}>
              {state.archiveRetention ? state.archiveRetention.days + ' 天后删除' : '永久保留'}<ChevronRight />
            </button>
          </div>
          <div className="settingRow">
            <div><h3>GitHub CLI</h3><p>{state.gh ? '已检测到 gh，请确保已登录。'
              : '未检测到 gh。安装并运行 gh auth login 后重启应用即可启用 PR。'}</p></div>
          </div>
        </>}
        {section === sections.agents && agents}
        {section === sections.speech && <SpeechPreferences call={call} />}
        {section === sections.archive && <ArchiveSettings state={state} call={call} open={open} />}
        {section === sections.extensions && (project
          ? <Extensions key={project.id} project={project} call={call} />
          : <p>请先打开项目，再查看项目技能与 MCP 配置。</p>)}
      </div>
    </main>
  </div>
}
