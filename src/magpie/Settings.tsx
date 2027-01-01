import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Download, ExternalLink, FolderOpen, LoaderCircle, Monitor } from 'lucide-react'
import type { MagpieStage, MagpieStatus } from '../../desktop/magpie/types'
import { Management } from './Management'
import './settings.css'

type Action = 'start' | 'stop' | 'check' | 'sync' | 'cancel' | 'rollback' | 'autoStart' | 'automatic' | 'repository' | 'native' | 'folder'
const stages: Record<MagpieStage, string> = {
  check: '正在检查更新', pull: '正在拉取源码', toolchain: '正在准备 Go 环境', build: '正在编译 Magpie',
  verify: '正在验证新版本', activate: '正在切换版本', start: '正在连接', stop: '正在断开连接',
}
const request = (action: Action | 'status', enabled?: boolean) =>
  window.relay.call<MagpieStatus>('magpie', enabled === undefined ? { action } : { action, enabled })
const reason = (e: unknown) => String(e).split('Error: ').pop() || '操作失败，请重试。'
const shortVersion = (value: string) => value.replace(/^abf-([a-f0-9]{8})[a-f0-9]{32}$/i, '$1')
const nativeHint = '托盘、打开项目等功能使用独立窗口，可能复用正在运行的版本。'

function gatewayNotice({ connected, source, external, gatewayVersion, version, revision }: MagpieStatus) {
  if (!connected) return
  const installed = version ? shortVersion(version) : revision?.slice(0, 8)
  const running = gatewayVersion && shortVersion(gatewayVersion)
  const mismatch = running && installed && running !== installed
  const managed = source === 'managed'
  const local = (managed ? '源码版 ' : '系统版 ') + installed
  if (external) {
    const active = mismatch ? '外部网关 ' + running + ' 与' + local + ' 不一致。' : '正在使用外部网关。'
    return active + 'abf 不会覆盖它。请退出外部版后' + (managed ? '重新连接以切换到源码网关。' : '再启用源码版。')
  }
  if (mismatch) return '网关 ' + running + ' 与' + local + ' 不一致，请重启 Magpie 后重新连接。'
}

function Progress({ stage, progress, cancel, cancelling }: {
  stage: MagpieStage
  progress?: number
  cancel: () => void
  cancelling: boolean
}) {
  const cancellable = ['check', 'pull', 'toolchain', 'build', 'verify'].includes(stage)
  return <div className="magpieProgress">
    <div className="row" role="status"><LoaderCircle className="spin" size={15}/>{stages[stage]}
      {progress !== undefined && <span>{Math.round(progress)}%</span>}
    </div>
    {progress !== undefined && <progress value={progress} max={100} aria-label={stages[stage]}/>}
    {cancellable && <button disabled={cancelling} onClick={cancel}>{cancelling ? '正在取消…' : '取消'}</button>}
  </div>
}

function Versions({ revision, latest, checkedAt }: MagpieStatus) {
  if (!revision && !latest && !checkedAt) return null
  return <p className="magpieVersions">
    {revision && <span title={revision}>当前 {revision.slice(0, 8)}</span>}
    {latest && <span title={latest}>{latest === revision ? '已是最新' : (revision ? '可更新到 ' : '上游 ') + latest.slice(0, 8)}</span>}
    {!!checkedAt && <span>上次检查 {new Date(checkedAt).toLocaleString()}</span>}
  </p>
}

export function MagpieSettings({ close }: { close: () => void }) {
  const [state, set] = useState<MagpieStatus>()
  const [settings, showSettings] = useState(false)
  const [pending, wait] = useState<Action>()
  const [cancelling, cancel] = useState(false)
  const [error, report] = useState('')
  const [pollError, reportPoll] = useState('')
  const sequence = useRef(0)
  const busy = !!state?.busy || !!pending || cancelling

  useEffect(() => {
    let open = true, timer: number
    async function poll() {
      // A status request started before a command finished can return stale data.
      const id = sequence.current
      try {
        const result = await request('status')
        if (open && id === sequence.current) { set(result); reportPoll('') }
      } catch (e) {
        if (open && id === sequence.current) reportPoll(reason(e))
      }
      if (open) timer = window.setTimeout(poll, busy ? 650 : 3000)
    }
    void poll()
    return () => { open = false; clearTimeout(timer) }
  }, [busy])

  async function run(action: Action, enabled?: boolean) {
    if (action === 'rollback' && !window.confirm('回退到上一版本并关闭自动更新？')) return
    if (action === 'cancel') cancel(true)
    else wait(action)
    report('')
    const id = ++sequence.current
    try {
      const next = await request(action, enabled)
      if (id !== sequence.current) return // Cancel takes precedence over the original operation.
      sequence.current++
      set(next)
      reportPoll('')
      if ((action === 'start' || action === 'sync' || action === 'rollback') && next.connected &&
          !next.error && (action === 'start' || !next.updateError)) showSettings(false)
    } catch (e) { if (id === sequence.current) report(reason(e)) }
    finally {
      if (action === 'cancel') cancel(false)
      else wait(undefined)
    }
  }

  if (!state) return <div className="page"><h1>Magpie</h1><p role="status">{pollError || '正在检测本机安装…'}</p></div>
  const { source, version, connected, external, gateway, previous, native, nativeManaged } = state
  const managed = source === 'managed'
  const management = connected && !settings
  const nativeTitle = nativeManaged ? '打开 Magpie 原生桌面（与源码版同源构建）' : '打开已安装的 Magpie 系统应用'
  const nativeButton = native && <button className="magpieNative" disabled={busy} title={nativeTitle + '。' + nativeHint}
    onClick={() => run('native')}><Monitor size={16}/>{management ? '原生桌面' : '打开独立应用'}</button>
  const notice = gatewayNotice(state)
  const errors = [...new Set([error, pollError, state.error, state.gatewayError, state.updateError].filter(Boolean))]
  const feedback = <>
    {!!errors.length && <div role="alert" className="magpieErrors">{errors.join('\n')}</div>}
    {notice && <div className="magpieStatus" role="status">{notice}</div>}
    {state.deferred && !state.busy && <div className="magpieStatus" role="status">更新已就绪，{management && '离开管理页后'}等待网关空闲再自动切换。</div>}
    {state.busy && <Progress stage={state.busy} progress={state.progress} cancelling={cancelling} cancel={() => run('cancel')}/>}
  </>
  if (management) return <Management generation={state.generation} viewError={state.viewError} nativeButton={nativeButton}
    settings={() => showSettings(true)} close={close}>{feedback}</Management>

  const toggle = (key: 'autoStart' | 'automatic', title: string, detail: string) =>
    <label className="settingRow">
      <div><h3>{title}</h3><p>{detail}</p></div>
      <input type="checkbox" role="switch" aria-label={title} checked={state[key]}
        disabled={busy || (!state[key] && (key === 'autoStart' ? !source : !managed))}
        onChange={e => run(key, e.target.checked)}/>
    </label>
  return <div className="page magpieSettings">
    <div className="magpieTitle"><h1>Magpie</h1>{nativeButton}</div>
    {(!connected || !managed) && <p className="magpieNotice">本机会运行 Magpie 上游代码。Magpie 默认可能读取已有的 Agent 登录信息，修改 Agent 配置也可能影响外部工具。</p>}
    {connected && <p className="magpieNotice">手动更新、回退或断开会关闭管理页，未保存的内容会丢失。</p>}
    {feedback}
    <div className="settingRow magpieRow">
      <div>
        <h3 title={state.executable}>{connected ? '已连接' : '未连接'}{source && (managed ? ' · abf 源码版' : ' · 系统版')}{version && ' ' + shortVersion(version)}</h3>
        {connected ? <p>{gateway || '本机网关'}{external && ' · 断开后外部服务仍会运行'}</p>
          : <p>{!source && '未检测到本机安装。'}连接后可在 Codex、Claude 任务和语音设置中选择 Magpie。</p>}
        {connected && <p>在聊天、项目任务或定时任务中选择 Magpie 渠道即可使用。语音识别和合成可在通用设置中单独选择。</p>}
        {managed && !nativeManaged && <p>当前源码版不含原生桌面，{native ? '将打开已安装的系统应用。' : '托盘和打开项目等功能需独立应用。'}</p>}
        {native && <p>{nativeHint}</p>}
        {(source || connected) && <div className="notificationActions">
          {source && <button disabled={busy} onClick={() => run('folder')}><FolderOpen size={14}/>数据目录</button>}
          {connected && <button disabled={busy} onClick={() => run('stop')}
            title={external ? '仅断开 abf 连接，外部网关会继续运行' : '断开连接并停止 abf 启动的 Magpie 服务'}>断开连接</button>}
        </div>}
      </div>
      {connected ? <button className="secondary" onClick={() => showSettings(false)}>打开管理页<ArrowRight size={15}/></button>
        : source && <button className={managed ? 'primary' : 'secondary'} disabled={busy} onClick={() => run('start')}>
          {managed ? '连接' : '连接系统版'}</button>}
    </div>
    <div className="settingRow magpieRow">
      <div>
        <h3>源码更新</h3>
        <p>需本机安装 Git。从 GitHub 拉取 main 分支，首次自动准备 Go、编译并隔离验证，可能耗时几分钟。仅更新 abf 内的组件，沿用 Magpie 配置，不覆盖系统版。</p>
        <Versions {...state}/>
        <div className="notificationActions">
          <button disabled={busy} onClick={() => run('check')}>检查更新</button>
          {previous && <button title={previous} disabled={busy} onClick={() => run('rollback')}>回退到 {previous.slice(0, 8)}</button>}
          <button disabled={busy} onClick={() => run('repository')}>yetone/magpie<ExternalLink size={13}/></button>
        </div>
      </div>
      <button className={managed && !connected ? 'secondary' : 'primary'} disabled={busy} onClick={() => run('sync')}>
        <Download size={15}/>{managed ? '拉取并更新' : '拉取源码并启用'}
      </button>
    </div>
    {toggle('autoStart', '随 abf 启动', '启动 abf 时自动连接本机 Magpie。')}
    {toggle('automatic', '自动更新源码版', '启动 abf 时和之后每 6 小时检查 main 分支，有更新时自动构建并启用。')}
  </div>
}
