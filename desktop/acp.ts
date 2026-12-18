import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { basename, delimiter, dirname, join } from 'node:path'
import { cliPath, macPath } from './discovery.js'
export { macPath } from './discovery.js'
import { Readable, Writable } from 'node:stream'
import {
  ClientApp,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type RequestPermissionRequest,
  type CreateElicitationRequest,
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
  cursors?: boolean
  question?: (q: CreateElicitationRequest, signal: AbortSignal) => Promise<import('./questions.js').AnswerResult>
  usage?: (tokens?: import('./usageTypes.js').ReportedTokens) => void
  update: (u: SessionUpdate) => void
  ask: (q: RequestPermissionRequest) => Promise<string | null>
}

// Earlier ACP providers expose models beside modes. New config options take
// precedence when present, even if both shapes arrive in the same response.
function legacyModels(raw: unknown): SessionControl | undefined {
  if (!raw || typeof raw !== 'object' || !('currentModelId' in raw) || typeof raw.currentModelId !== 'string' ||
      !('availableModels' in raw) || !Array.isArray(raw.availableModels)) return
  const seen = new Set<string>()
  const options: SessionControl['options'] = []
  for (const row of raw.availableModels) {
    if (!row || typeof row.modelId !== 'string' || !row.modelId.trim() || seen.has(row.modelId)) continue
    seen.add(row.modelId)
    options.push({ id: row.modelId, name: typeof row.name === 'string' && row.name ? row.name : row.modelId,
      description: typeof row.description === 'string' ? row.description : undefined })
  }
  if (seen.has(raw.currentModelId))
    return { kind: 'model', key: 'model', value: raw.currentModelId, options, legacy: true }
}

export class Link {
  child: ChildProcessWithoutNullStreams
  conn: ClientConnection
  session = ''
  diagnostic = ''
  closed = false
  load = false
  private restoreMethod?: 'session/load' | 'session/resume'
  private readonly stakpak: boolean
  supportsImages = false
  supportsHistory = false
  supportsSteering = false
  private reading?: { id: string; update: (value: SessionUpdate) => void }
  private supportsSystemPrompt = false
  private earlyCommands?: { id: string; update: SessionUpdate }
  private firstPromptPrefix = ''
  constructor(
    agent: Agent,
    cwd: string,
    root: string,
    host: string,
    private hooks: Hooks,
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
    this.stakpak = basename(agent.exe || '') === 'stakpak' && args[0] === 'acp'
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: macPath() }
    for (const k of Object.keys(env))
      if (k.startsWith('RELAY_') || k === 'NODE_OPTIONS' || k.startsWith('ELECTRON_')) delete env[k]
    if (builtin) {
      env.ELECTRON_RUN_AS_NODE = '1'
      const file = cliPath(agent.id, env.PATH)
      if (file) {
        env.PATH = dirname(file) + delimiter + env.PATH
        env[agent.id === 'claude' ? 'CLAUDE_CODE_EXECUTABLE' : 'CODEX_PATH'] = file
      }
    }
    if (agent.id === 'codex') env.INITIAL_AGENT_MODE = codexMode
    this.child = spawn(agent.exe || host, args, {
      cwd,
      env,
      stdio: 'pipe',
      detached: process.platform !== 'win32', windowsHide: true,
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
        if (this.closed) return
        if (this.reading?.id === params.sessionId) {
          this.reading.update(params.update)
          return
        }
        if (this.session && params.sessionId === this.session) hooks.update(params.update)
        // Some adapters advertise commands before returning session/new.
        // Never replay history or permission requests from session/load.
        else if (!this.session && params.update.sessionUpdate === 'available_commands_update')
          this.earlyCommands = { id: params.sessionId, update: params.update }
      })
      .onRequest('elicitation/create', async ({ params, signal }) => {
        if (params.mode !== 'form' || !hooks.question || !this.session || this.closed || signal.aborted ||
            !('sessionId' in params) || params.sessionId !== this.session) return { action: 'cancel' as const }
        return hooks.question(params, signal)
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
        clientCapabilities: this.hooks.question ? {
          elicitation: { form: {} }, plan: {}, session: { compaction: {}, notices: {}, promptSuggestions: {},
            ...(this.hooks.cursors ? { cursors: {}, rewind: {} } : {}) },
        } : {},
        clientInfo: { name: 'abf', version: '0.1.0' },
      }),
      30000,
      'ACP 握手',
    )
    if (info.protocolVersion !== PROTOCOL_VERSION) throw Error('ACP 协议版本不兼容')
    this.supportsSystemPrompt = !!info.agentCapabilities?.sessionCapabilities?.systemPrompt
    // The Stakpak ACP preset can acknowledge loadSession without restoring
    // context. Keep its live process instead of parking a lossy connection.
    this.restoreMethod = info.agentCapabilities?.loadSession && !this.stakpak ? 'session/load' :
      info.agentCapabilities?.sessionCapabilities?.resume ? 'session/resume' : undefined
    this.load = !!this.restoreMethod
    this.supportsImages = !!info.agentCapabilities?.promptCapabilities?.image
    const read = info._meta?.sessionRead as { supported?: unknown } | undefined
    this.supportsHistory = !!info.agentCapabilities?.sessionCapabilities?.list && read?.supported === true
    this.supportsSteering = (info._meta?.steering as { supported?: unknown } | undefined)?.supported === true
    return {
      name: info.agentInfo?.name || 'ACP',
      version: info.agentInfo?.version || '',
      load: this.load,
      images: this.supportsImages,
      history: this.supportsHistory,
      steering: this.supportsSteering,
      systemPrompt: this.supportsSystemPrompt,
      auth: (info.authMethods || []).map((x) => ({ id: x.id, name: x.name })),
    }
  }
  async readHistory(cwd: string, id: string, update: (value: SessionUpdate) => void) {
    if (!this.supportsHistory || this.session || this.reading) throw Error('无法只读查看历史。')
    // This extension replays session/update frames without taking a writer
    // lock or starting a prompt. Never use session/load as an import fallback.
    this.reading = { id, update }
    try {
      await deadline(this.conn.agent.request('_session/read', { cwd, sessionId: id }), 30000, '读取历史')
    } finally {
      this.reading = undefined
    }
  }
  async start(cwd: string, previous?: string, instructions = '') {
    if (previous && !this.restoreMethod)
      throw Error('此适配器不支持恢复。请选择「新会话继续」带入最近的对话。')
    const p = {
      cwd, mcpServers: [],
      ...(instructions && this.supportsSystemPrompt ? {
        systemPrompt: { mode: 'append' as const, content: [{ type: 'text' as const, text: instructions }] },
      } : {}),
    }
    // Legacy adapters retain the first prompt in the restored conversation.
    this.firstPromptPrefix = !previous && !this.supportsSystemPrompt && instructions ? instructions + '\n\n' : ''
    const info:
      | import('@agentclientprotocol/sdk/unstable').LoadSessionResponse
      | import('@agentclientprotocol/sdk/unstable').NewSessionResponse = previous
      ? await deadline(
          this.conn.agent.request<import('@agentclientprotocol/sdk/unstable').LoadSessionResponse>(
            this.restoreMethod!,
            { ...p, sessionId: previous },
          ),
          60000,
          '恢复会话',
        )
      : await deadline(this.conn.agent.request('session/new', p), 60000, '创建会话')
    this.session = previous || ('sessionId' in info ? String(info.sessionId) : '')
    if (this.earlyCommands?.id === this.session && !this.closed) this.hooks.update(this.earlyCommands.update)
    this.earlyCommands = undefined
    this.modes = info.modes
    this.legacyModel = legacyModels('models' in info ? info.models : undefined)
    return { session: this.session, ...this.configure(info.configOptions || []) }
  }
  private modes?: SessionModeState | null
  private modelControl?: SessionControl
  private legacyModel?: SessionControl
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
    if (this.modelControl) this.legacyModel = undefined
    else this.modelControl = this.legacyModel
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
    if (control.legacy && control.kind === 'model') {
      await deadline(this.conn.agent.request('session/set_model', {
        sessionId: this.session, modelId: value,
      }), 30000, '切换模型')
      if (this.modelControl !== control) throw Error('模型选项已变化，请重新检查。')
      control.value = value
      return { model: value }
    }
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
  async rewind(cursorId: string) {
    if (!this.session || !this.hooks.cursors || this.closed) throw Error('当前连接无法回退。')
    await deadline(this.conn.agent.request('session/rewind', { sessionId: this.session, cursorId }), 20000, '会话回退')
  }
  async steer(text: string) {
    if (!this.supportsSteering || !this.session || this.closed) throw Error('当前连接不支持即时补充。')
    const result = await deadline(this.conn.agent.request<{ outcome: string }>('_session/steering', {
      sessionId: this.session, prompt: [{ type: 'text', text }],
      _meta: { steering: { idleBehavior: 'promptRequired' } },
    }), 15000, '即时补充')
    if (result?.outcome === 'promptRequired') throw Error('本轮已经结束，草稿已保留。')
    if (result?.outcome !== 'injected') throw Error('无法确认是否送达，草稿已保留，请先核对会话。')
  }
  async send(text: string, images: string[] = []) {
    if (images.length && !this.supportsImages) throw Error('当前 Agent 未声明支持图片，请更换 Agent 或仅发送文字。')
    const started = performance.now()
    const result = await this.conn.agent.request<import('@agentclientprotocol/sdk/unstable').PromptResponse>('session/prompt', {
      sessionId: this.session,
      prompt: [
        { type: 'text', text: this.firstPromptPrefix + text },
        ...images.map((data) => ({ type: 'image' as const, mimeType: data.startsWith('iVBOR') ? 'image/png' : 'image/jpeg', data })),
      ],
    })
    this.firstPromptPrefix = ''
    if (result.stopReason !== 'end_turn') throw Error('本轮停止 · ' + result.stopReason)
    const elapsed = performance.now() - started
    const usage = result.usage
    this.hooks.usage?.(usage ?? undefined)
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
          if (process.platform === 'win32') this.child.kill(sig)
          else process.kill(-pid, sig)
        } catch {}
      }
      kill('SIGTERM')
      setTimeout(() => {
        if (this.child.exitCode === null && this.child.signalCode === null) kill('SIGKILL')
      }, 900).unref()
    }
  }
}
