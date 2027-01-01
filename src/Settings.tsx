import { useState, type ReactNode } from 'react'
import { MobileSettings } from './mobile/Settings'
import { Smartphone, Archive, ArrowLeft, Bird, Blocks, Boxes, Brain, Minimize2, Router, Search, Settings2, Sparkles } from 'lucide-react'
import { MemPalacePreferences } from './MemPalace'
import { LiveCompactPreferences } from './LiveCompact'
import { ModelEnhancementSettings } from './modelEnhancement/Settings'
import { ChannelSettings } from './Channels'
import { MagpieSettings } from './magpie/Settings'
import { SpeechPreferences } from './speech/Preferences'
import type { Project, State, Task } from '../desktop/shared'
import { Extensions } from './Extensions'
import { ArchiveSettings } from './Sessions'
import { composing, isWindows } from './platform'
import './settings.css'

const sections = {
  general: { group: '应用', name: '通用', icon: Settings2, keywords: '外观 深色 浅色 主题 任务完成通知 提醒 声音 提示音 GitHub CLI 语音 听写 转文字 朗读 文字转语音 麦克风 密钥 API Key DeepSeek OpenAI' },
  agents: { group: '应用', name: 'Agent 管理', icon: Boxes, keywords: '助手 Codex Claude 登录 连接' },
  channels: { group: '应用', name: 'API 渠道', icon: Router, keywords: 'Codex 中转 Key 密钥 地址 主助手 子任务 Base URL' },
  magpie: { group: '应用', name: 'Magpie', icon: Bird, keywords: '喜鹊 本机 网关 代理 API 渠道 Codex Claude 语音 账号 模型 路由 GitHub 源码 自动更新' },
  enhancement: { group: '应用', name: '模型增强', icon: Sparkles, keywords: 'Codex GPT 模型 核验 增强 热更新 自动更新 自动检查更新 检查更新' },
  mobile: { group: '应用', name: '移动端控制', icon: Smartphone, keywords: '手机 iPhone 远程 中转 配对 二维码 后台' },
  archive: { group: '数据与隐私', name: '已归档的会话', icon: Archive, keywords: '归档管理 聊天 自动删除 保留时间 恢复' },
  extensions: { group: '集成', name: '技能与 MCP', icon: Blocks, keywords: '全局配置 项目配置 项目技能 全局技能 Skills' },
  memory: { group: '集成', name: 'MemPalace 记忆', icon: Brain, keywords: '记忆宫殿 长期记忆 记忆库 检索 本地 语义搜索 项目 知识图谱 日记 批量挖掘 分布式协作 快照 时间线' },
  compact: { group: '集成', name: '上下文压缩', icon: Minimize2, keywords: 'Codex Claude Code Live Compact codex-live-compact 归档 回读 Token' },
}

type Props = {
  state: State
  project?: Project
  theme: string
  setTheme: (theme: string) => void
  agents: ReactNode
  call: (op: string, data?: any) => Promise<any>
  close: () => void
  onTask: (project: string, text: string) => void
  open: (task: Task) => void
}

export function Settings({ state, project, theme, setTheme, agents, call, close, open, onTask }: Props) {
  const [section, select] = useState(sections.general)
  const [query, search] = useState('')
  const { enabled, sound } = state.notifications ?? { enabled: true, sound: true }
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState('')
  async function testNotification() {
    setTesting(true)
    setTestResult('')
    const delivered = await call('testNotification')
    setTesting(false)
    if (delivered !== null) setTestResult(delivered
      ? isWindows ? 'Windows 已接收测试通知' : 'macOS 已接收测试通知。若未看到横幅，请检查通知样式和专注模式。'
      : '未能确认系统通知。请在系统设置中允许 abf 发送通知，开发版请选择 Electron。')
  }
  const matches = Object.values(sections).filter(item =>
    (item !== sections.mobile || window.relay.mobileAvailable) &&
    (item.name + item.group + item.keywords).toLowerCase().includes(query.trim().toLowerCase()))
  return <div className="settingsView" onKeyDown={e => {
    if (e.key !== 'Escape' || e.defaultPrevented || (isWindows && composing(e.nativeEvent))) return
    if (query) search('')
    else close()
  }}>
    <aside>
      <div className="traffic drag" />
      <button autoFocus className="backToApp" onClick={close}><ArrowLeft size={17} />返回应用</button>
      <label className="search">
        <Search size={16} />
        <input placeholder="搜索" aria-label="搜索设置" value={query} onChange={e => search(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && matches.length && !composing(e.nativeEvent)) select(matches[0]) }} />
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
      {section === sections.magpie ? <MagpieSettings close={close} /> : <div className="page" key={section.name}>
        <h1>{section.name}</h1>
        {section === sections.general && <>
          <div className="settingRow">
            <div><h3>外观</h3>{!isWindows && <p>选择应用的浅色或深色主题。</p>}</div>
            <select aria-label="外观" value={theme} onChange={e => setTheme(e.target.value)}>
              <option value="light">浅色</option>
              <option value="dark">深色</option>
            </select>
          </div>
          <div className="settingRow">
            <div>
              <h3>任务完成通知</h3>
              <p>{isWindows ? '在 Windows 通知中显示会话标题' : '回复完成时，在 macOS 通知中显示会话标题。'}</p>
              <div className="notificationActions">
                <button disabled={!enabled || testing} onClick={testNotification}>{testing ? '正在测试…' : '测试通知'}</button>
                <button onClick={() => call('openNotificationSettings')}>打开系统通知设置</button>
              </div>
              {enabled && testResult && <p role="status">{testResult}</p>}
            </div>
            <input type="checkbox" role="switch" aria-label="任务完成通知" checked={enabled}
              onChange={e => call('notifications', { key: 'enabled', value: e.target.checked })} />
          </div>
          <div className="settingRow">
            <div><h3>通知提示音</h3><p>{isWindows ? '即使系统未显示横幅也会播放' : '由应用播放提示音，即使 macOS 未显示横幅也会响。'}</p></div>
            <input type="checkbox" role="switch" aria-label="通知提示音" disabled={!enabled} checked={sound}
              onChange={e => call('notifications', { key: 'sound', value: e.target.checked })} />
          </div>
          <div className="settingRow">
            <div><h3>GitHub CLI</h3><p>{state.gh ? '已检测到 gh，请确保已登录。'
              : '未检测到 gh。安装并运行 gh auth login 后重启应用即可启用 PR。'}</p></div>
          </div>
          <section className="settingsSection" aria-labelledby="speechSettingsHeading">
            <h2 id="speechSettingsHeading">语音</h2>
            <SpeechPreferences call={call} />
          </section>
        </>}
        {section === sections.agents && agents}
        {section === sections.channels && <ChannelSettings channels={state.codexChannels} call={call}
          manageMagpie={() => { search(''); select(sections.magpie) }} />}
        {section === sections.enhancement && <ModelEnhancementSettings state={state} call={call} />}
        {section === sections.memory && <MemPalacePreferences onTask={onTask} state={state} project={project} call={call} />}
        {section === sections.compact && <LiveCompactPreferences settings={state.liveCompact} call={call} />}
        {section === sections.mobile && <MobileSettings projects={state.projects} />}
        {section === sections.archive && <ArchiveSettings state={state} call={call} open={open} />}
        {section === sections.extensions && <Extensions projects={state.projects.filter(p => !p.removed)}
          project={project} call={call} />}
      </div>}
    </main>
  </div>
}
