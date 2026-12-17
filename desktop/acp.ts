import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { dirname, join } from 'node:path'
import { cliPath, macPath } from './discovery.js'
export { macPath } from './discovery.js'
import { Readable, Writable } from 'node:stream'
import {
  ClientApp,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type RequestPermissionRequest,
  type SessionUpdate,
  type SessionConfigOption,
  type SessionModeState,
} from '@agentclientprotocol/sdk/unstable'
import type { Agent, SessionControl, Probe } from './shared.js'

export function deadline<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + '超时')), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}
export interface Hooks {
  update: (u: SessionUpdate) => void
  ask: (q: RequestPermissionRequest) => Promise<string | null>
}
export class Link {
  child: ChildProcessWithoutNullStreams
  conn: ClientConnection
  session = ''
  diagnostic = ''
  closed = false
  load = false
  supportsImages = false
  constructor(
    agent: Agent,
    cwd: string,
    root: string,
    host: string,
    hooks: Hooks,
    codexMode: import('./permissions.js').CodexMode = 'workspace-write',
  ) {
    const builtin = !agent.exe
    const args = builtin
      ? [
          join(
            root,
            'node_modules',
            '@agentclientprotocol',
            agent.id === 'codex' ? 'codex-acp' : 'claude-agent-acp',
            'dist/index.js',
          ),
        ]
      : agent.args || []
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: macPath() }
    for (const k of Object.keys(env))
      if (k.startsWith('RELAY_') || k === 'NODE_OPTIONS' || k.startsWith('ELECTRON_')) delete env[k]
    if (builtin) {
      env.ELECTRON_RUN_AS_NODE = '1'
      const file = cliPath(agent.id, env.PATH)
      if (file) {
        env.PATH = dirname(file) + ':' + env.PATH
        env[agent.id === 'claude' ? 'CLAUDE_CODE_EXECUTABLE' : 'CODEX_PATH'] = file
      }
    }
    if (agent.id === 'codex') env.INITIAL_AGENT_MODE = codexMode
    this.child = spawn(agent.exe || host, args, {
      cwd,
      env,
      stdio: 'pipe',
      detached: true,
      shell: false,
    })
    this.child.stderr.setEncoding('utf8').on('data', (s) => {
      this.diagnostic = (this.diagnostic + s).slice(-2048)
    })
    this.child.on('error', (e) => {
      this.diagnostic = e.message
      this.conn?.close(e)
    })
    this.child.stdin.on('error', () => {})
    const app = new ClientApp()
      .onNotification('session/update', ({ params }) => {
        if (params.sessionId === this.session && !this.closed) hooks.update(params.update)
      })
      .onRequest('session/request_permission', async ({ params }) => {
        const id =
          params.sessionId === this.session && !this.closed ? await hooks.ask(params) : null
        return {
          outcome: id
            ? { outcome: 'selected' as const, optionId: id }
            : { outcome: 'cancelled' as const },
        }
      })
    this.conn = app.connect(
      ndJsonStream(
        Writable.toWeb(this.child.stdin) as any,
        Readable.toWeb(this.child.stdout) as any,
      ),
    )
    this.child.once('exit', (code) => this.conn.close(new Error('ACP 适配器已退出 ' + code)))
  }
  async init(): Promise<Probe> {
    const info = await deadline(
      this.conn.agent.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
        clientInfo: { name: 'abf', version: '0.1.0' },
      }),
      30000,
      'ACP 握手',
    )
    if (info.protocolVersion !== PROTOCOL_VERSION) throw Error('ACP 协议版本不兼容')
    this.load = !!info.agentCapabilities?.loadSession
    this.supportsImages = !!info.agentCapabilities?.promptCapabilities?.image
    return {
      name: info.agentInfo?.name || 'ACP',
      version: info.agentInfo?.version || '',
      load: this.load,
      auth: (info.authMethods || []).map((x) => ({ id: x.id, name: x.name })),
    }
  }
  async start(cwd: string, previous?: string) {
    if (previous && !this.load)
      throw Error('此适配器不支持恢复。请选择「新会话继续」带入最近的对话。')
    const p = { cwd, mcpServers: [] }
    const info:
      | import('@agentclientprotocol/sdk/unstable').LoadSessionResponse
      | import('@agentclientprotocol/sdk/unstable').NewSessionResponse = previous
      ? await deadline(
          this.conn.agent.request<import('@agentclientprotocol/sdk/unstable').LoadSessionResponse>(
            'session/load',
            { ...p, sessionId: previous },
          ),
          60000,
          '恢复会话',
        )
      : await deadline(this.conn.agent.request('session/new', p), 60000, '创建会话')
    this.session = previous || ('sessionId' in info ? String(info.sessionId) : '')
    this.modes = info.modes
    return { session: this.session, ...this.configure(info.configOptions || []) }
  }
  private modes?: SessionModeState | null
  private modelControl?: SessionControl
  configure(config: SessionConfigOption[]) {
    const controls: SessionControl[] = []
    this.modelControl = undefined
    for (const c of config) {
      if (c.type !== 'select') continue
      const category = c.category || c.id
      const kind = category === 'model' || c.id === 'model' ? 'model'
        : ['mode', 'permission_mode'].includes(category) ? 'mode'
        : ['thought_level', 'reasoning_effort', 'effort'].includes(category) ? 'reasoning'
        : undefined
      if (!kind) continue
      const options = c.options
        .flatMap((x) => 'options' in x ? x.options : [x])
        .map((x) => ({ id: x.value, name: x.name, description: x.description || undefined }))
      if (!options.length) continue
      const control = { key: c.id, kind, value: c.currentValue, options } satisfies SessionControl
      if (kind === 'model') this.modelControl = control
      else controls.push(control)
    }
    if (this.modes?.availableModes.length && !controls.some((c) => c.kind === 'mode')) {
      controls.push({
        key: 'mode',
        kind: 'mode',
        legacy: true,
        value: this.modes.currentModeId,
        options: this.modes.availableModes.map((m) => ({
          id: m.id, name: m.name, description: m.description || undefined,
        })),
      })
    }
    return { models: this.modelControl?.options || [], model: this.modelControl?.value, controls }
  }
  async setControl(control: SessionControl | undefined, value: string) {
    if (!control?.options.some((o) => o.id === value)) throw Error('此选项已不可用。')
    if (control.legacy) {
      await deadline(this.conn.agent.request('session/set_mode', {
        sessionId: this.session, modeId: value,
      }), 30000, '切换模式')
      if (this.modes) this.modes.currentModeId = value
      control.value = value
      return
    }
    const result = await deadline(this.conn.agent.request('session/set_config_option', {
      sessionId: this.session, configId: control.key, value,
    }), 30000, '切换会话配置')
    return this.configure(result.configOptions)
  }
  setModel(value: string) {
    return this.setControl(this.modelControl, value)
  }
  async send(text: string, images: string[] = []) {
    if (images.length && !this.supportsImages) throw Error('当前 Agent 未声明支持图片，请更换 Agent 或仅发送文字。')
    const started = performance.now()
    const result = await this.conn.agent.request<import('@agentclientprotocol/sdk/unstable').PromptResponse>('session/prompt', {
      sessionId: this.session,
      prompt: [
        { type: 'text', text },
        ...images.map((data) => ({ type: 'image' as const, mimeType: data.startsWith('iVBOR') ? 'image/png' : 'image/jpeg', data })),
      ],
    })
    if (result.stopReason !== 'end_turn') throw Error('本轮停止 · ' + result.stopReason)
    const elapsed = performance.now() - started
    const usage = result.usage
    if (!usage) return
    const reads = usage.cachedReadTokens
    const input = usage.inputTokens + (reads ?? 0) + (usage.cachedWriteTokens ?? 0)
    return {
      cacheHit: reads != null && input > 0 ? reads / input : undefined,
      tokensPerSecond: elapsed > 0 ? usage.outputTokens * 1000 / elapsed : undefined,
    }
  }
  cancel() {
    if (this.session)
      void this.conn.agent.notify('session/cancel', { sessionId: this.session }).catch(() => {})
  }
  close() {
    if (this.closed) return
    this.closed = true
    this.conn.close()
    this.child.stdin.end()
    const pid = this.child.pid
    if (pid) {
      const kill = (sig: NodeJS.Signals) => {
        try {
          process.kill(-pid, sig)
        } catch {}
      }
      kill('SIGTERM')
      setTimeout(() => {
        if (this.child.exitCode === null && this.child.signalCode === null) kill('SIGKILL')
      }, 900).unref()
    }
  }
}
