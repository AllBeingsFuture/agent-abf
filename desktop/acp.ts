import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { configureChannel, type ChannelConnection } from './channels.js'
import { MagpieCodex } from './magpie/codex.js'
import { MagpieClaude } from './magpie/claude.js'
import { workspaceEnv } from './workspaceEnv.js'
import { groupFile, stopGroup, windowsJob } from './children.js'
import { delimiter, dirname, join } from 'node:path'
import { cliPath, macPath, windowsCodexScript } from './discovery.js'
export { macPath } from './discovery.js'
import { Readable, Writable } from 'node:stream'
import {
  ClientApp,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type CreateElicitationRequest,
  type SessionUpdate,
  type SessionConfigOption,
  type SessionModeState,
} from '@agentclientprotocol/sdk/unstable'
import type { Agent, SessionControl, Probe, LiveCompactSettings, ModelActivity } from './shared.js'
import { prepareCompact, type CompactRuntime } from './liveCompact.js'
import { TeamBridge, type TeamHandler } from './teamBridge.js'
import { geminiWorkerSettings } from './gemini.js'
import { prompts } from './prompts.js'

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
  sessionTitle?: string
  magpieHome?: string
  magpieModel?: string
  magpieRefresh?: boolean
  team?: TeamHandler
  cursors?: boolean
  turnInstructions?: (model: string) => string | undefined
  question?: (q: CreateElicitationRequest, signal: AbortSignal) => Promise<import('./questions.js').AnswerResult>
  update: (u: SessionUpdate) => void
}

type PromptState = {
  failure?: 'tool' | 'permission'
  declinedQuestion?: boolean
  team?: AbortController
  activity: ModelActivity
}

function activityKind(u: SessionUpdate): ModelActivity['kind'] | undefined {
  switch (u.sessionUpdate) {
    case 'agent_thought_chunk':
    case 'agent_message_chunk':
      if (u.content.type !== 'text' || !u.content.text) return
      return u.sessionUpdate === 'agent_thought_chunk' ? 'reasoning' : 'reply'
    case 'tool_call':
    case 'tool_call_update':
    case 'plan':
    case 'plan_update':
    case 'compaction_update':
    case 'compaction_summary_chunk':
      return 'work'
  }
}

export class ToolInterruption extends Error {
  constructor(readonly reason: 'tool' | 'permission') {
    super(reason === 'permission' ? '未授予额外权限，Agent 已中断本轮任务。' : '工具执行失败后，Agent 已中断本轮任务。')
  }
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

export function isSlashCommand(text: string) {
  return /^\s*\/[\p{L}\p{N}_.:-]+(?:\s|$)/u.test(text)
}

export class Link {
  child: ChildProcessWithoutNullStreams
  readonly compact?: CompactRuntime
  conn: ClientConnection
  session = ''
  diagnostic = ''
  closed = false
  load = false
  forked = false
  supportsFork = false
  private restoreMethod?: 'session/load' | 'session/resume'
  supportsImages = false
  supportsSteering = false
  private supportsSystemPrompt = false
  private earlyCommands?: { id: string; update: SessionUpdate }
  private firstPromptPrefix = ''
  private currentPrompt?: PromptState
  get modelActivity() { return this.closed ? undefined : this.currentPrompt?.activity }
  private team?: TeamBridge
  private magpie?: MagpieCodex
  private magpieClaude?: MagpieClaude
  private gatewayReady = false
  private readonly provider: string
  constructor(
    agent: Agent,
    cwd: string,
    root: string,
    host: string,
    private hooks: Hooks,
    codexMode: import('./permissions.js').CodexMode = 'workspace-write',
    compact?: LiveCompactSettings,
    channel?: ChannelConnection,
    taskId?: string,
  ) {
    this.provider = agent.id
    const gemini = agent.id === 'gemini' && !!hooks.team
    if (agent.id !== 'codex' && agent.id !== 'claude' && !gemini) throw Error('仅支持内置 Agent。')
    const adapter = agent.id === 'codex' ? 'codex-acp' : 'claude-agent-acp'
    const entry = join(root, 'node_modules', '@agentclientprotocol', adapter, 'dist/index.js')
    const env: NodeJS.ProcessEnv = { ...workspaceEnv(), PATH: macPath() }
    for (const k of Object.keys(env))
      if (k.startsWith('RELAY_') || k === 'NODE_OPTIONS' || k.startsWith('ELECTRON_')) delete env[k]
    env.ELECTRON_RUN_AS_NODE = '1'
    const claudeGateway = agent.id === 'claude' && channel?.id === 'magpie'
    const file = claudeGateway ? undefined : cliPath(agent.id, env.PATH)
    if (gemini && !file) throw Error('无法找到 Gemini CLI。')
    if (file && !gemini) {
      env.PATH = dirname(file) + delimiter + env.PATH
      if (agent.id === 'claude') env.CLAUDE_CODE_EXECUTABLE = file
      else if (windowsCodexScript(file)) {
        // The adapter starts CODEX_PATH directly. Its JS shebang would need a PATH node.exe.
        env.CODEX_PATH = windowsJob
        env.RELAY_CODEX_HOST = host
        env.RELAY_CODEX_JS = file
      } else env.CODEX_PATH = file
    }
    const handleTeam = hooks.team
    if (handleTeam) this.team = new TeamBridge(host, async (name, args, signal) => {
      // The bridge lives for the ACP session, but a pending wait belongs to
      // exactly one prompt. A provider may finish without cancelling its tools.
      const turn = this.currentPrompt?.team
      if (!turn || this.closed) throw Error('Inactive team session.')
      return handleTeam(name, args, AbortSignal.any([signal, turn.signal]))
    })
    if (agent.id === 'codex') {
      if (channel) configureChannel(env, channel)
      env.INITIAL_AGENT_MODE = codexMode
      if (this.team) {
        const config = JSON.parse(env.CODEX_CONFIG || '{}')
        const { name, command, args, env: vars } = this.team.spec()
        // No competing Codex V1/V2 tool surface. Keep unrelated provider and hook settings.
        env.CODEX_CONFIG = JSON.stringify({
          ...config,
          mcp_servers: {
            ...config.mcp_servers,
            [name]: {
              command, args, env: Object.fromEntries(vars.map(v => [v.name, v.value])),
              enabled: true, required: true, tool_timeout_sec: 3610, default_tools_approval_mode: 'approve',
            },
          },
          agents: { ...config.agents, enabled: false },
          features: { ...config.features, multi_agent_v2: false },
        })
      }
      if (compact?.enabled === true) {
        this.compact = prepareCompact(host, env, compact, cwd)
        if (this.compact.config) env.CODEX_CONFIG = this.compact.config
      }
    } else if (agent.id === 'claude' && compact?.enabled && taskId) {
      this.compact = prepareCompact(host, env, compact, cwd, taskId)
    }
    const cleanup = gemini && geminiWorkerSettings(env)
    const script = gemini && file?.endsWith('.js')
    const args = gemini ? [...(script ? [file!] : []), '--acp'] : [entry]
    if (agent.id === 'codex' && channel?.id === 'magpie') {
      this.magpie = new MagpieCodex(channel, env)
      args.unshift('--import', new URL('./magpie/codexAdapter.js', import.meta.url).href)
    } else if (claudeGateway) {
      this.magpieClaude = new MagpieClaude(channel, hooks.magpieHome, env)
      args.unshift('--import', new URL('./magpie/claude.js?policy', import.meta.url).href)
    }
    this.child = spawn(groupFile(gemini && !script ? file! : host, env), args, {
      cwd: this.magpieClaude?.home ?? cwd,
      env,
      stdio: 'pipe',
      detached: process.platform !== 'win32',
      windowsHide: true,
      shell: false,
    })
    if (cleanup) this.child.once('close', cleanup)
    if (this.magpie) this.child.once('close', () => this.magpie?.close())
    if (this.magpieClaude) this.child.once('close', () => this.magpieClaude?.close())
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
        if (this.session && params.sessionId === this.session) {
          const u = params.update
          if (this.currentPrompt) {
            if ((u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') &&
                u.status === 'failed') this.currentPrompt.failure ??= 'tool'
            const kind = activityKind(u)
            if (kind) this.currentPrompt.activity = { kind, at: Date.now() }
          }
          // Reasoning is a liveness signal only. Never forward its contents or
          // trigger a full state save for every streamed thought fragment.
          if (u.sessionUpdate === 'agent_thought_chunk') return
          hooks.update(u)
        }
        // Some adapters advertise commands before returning session/new.
        // Never replay history or permission requests from session/load.
        else if (!this.session && params.update.sessionUpdate === 'available_commands_update')
          this.earlyCommands = { id: params.sessionId, update: params.update }
      })
      .onRequest('elicitation/create', async ({ params, signal }) => {
        if (params.mode !== 'form' || !hooks.question || !this.session || this.closed || signal.aborted ||
            !('sessionId' in params) || params.sessionId !== this.session) return { action: 'cancel' as const }
        const prompt = this.currentPrompt
        const answer = await hooks.question(params, signal)
        if (prompt && answer.action !== 'accept') prompt.declinedQuestion = true
        return answer
      })
      .onRequest('session/request_permission', async ({ params, signal }) => {
        if (this.currentPrompt && !this.closed && !signal.aborted && params.sessionId === this.session) {
          this.currentPrompt.failure = 'permission'
          // Codex labels both "decline" (skip this command) and "cancel" (stop the turn) as reject_once.
          const skip = params.options.find(o => o.kind === 'reject_once' && o.optionId !== 'cancel')
          if (skip && params.options.filter(o => o.optionId === skip.optionId).length === 1)
            return { outcome: { outcome: 'selected' as const, optionId: skip.optionId } }
        }
        return { outcome: { outcome: 'cancelled' as const } }
      })
    this.conn = app.connect(
      ndJsonStream(
        Writable.toWeb(this.child.stdin) as any,
        Readable.toWeb(this.child.stdout) as any,
      ),
    )
    this.conn.signal.addEventListener('abort', () => this.team?.close(), { once: true })
    this.child.once('exit', (code) => this.conn.close(new Error('ACP 适配器已退出 ' + code)))
  }
  async init(login?: 'chat-gpt'): Promise<Probe> {
    if (this.magpie) await this.magpie.prepare(this.conn.signal)
    if (this.magpieClaude) await this.magpieClaude.prepare(this.conn.signal, this.hooks.magpieModel, this.hooks.magpieRefresh)
    const info = await deadline(
      this.conn.agent.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {
          ...(this.magpieClaude && { auth: { _meta: { gateway: true } } }),
          ...(this.hooks.question && {
            elicitation: { form: {} }, plan: {}, session: { compaction: {}, notices: {}, promptSuggestions: {},
              ...(this.hooks.cursors ? { cursors: {}, rewind: {} } : {}) },
          }),
        },
        clientInfo: { name: 'abf', version: '0.1.0' },
      }),
      30000,
      'ACP 握手',
    )
    if (info.protocolVersion !== PROTOCOL_VERSION) throw Error('ACP 协议版本不兼容')
    const magpie = this.magpie ?? this.magpieClaude
    if (magpie) magpie.supportsTitle = !!info.agentCapabilities?.sessionCapabilities?.title
    if (this.magpieClaude) {
      if (!info.authMethods?.some(m => m.id === 'gateway')) throw Error('Claude 不支持 Magpie 网关。')
      await deadline(this.conn.agent.request('authenticate', this.magpieClaude.auth), 10000, '连接 Claude 网关')
      this.gatewayReady = true
    }
    if (login) {
      if (!info.authMethods?.some(method => method.id === login)) throw Error('当前适配器不支持 ChatGPT 登录。')
      await deadline(this.conn.agent.request('authenticate', { methodId: login }), 180000, '登录')
    }
    this.supportsSystemPrompt = !!info.agentCapabilities?.sessionCapabilities?.systemPrompt
    this.supportsFork = this.provider === 'codex' && !!info.agentCapabilities?.sessionCapabilities?.fork
    this.restoreMethod = info.agentCapabilities?.loadSession ? 'session/load' :
      info.agentCapabilities?.sessionCapabilities?.resume ? 'session/resume' : undefined
    this.load = !!this.restoreMethod
    this.supportsImages = !!info.agentCapabilities?.promptCapabilities?.image
    const steering = info._meta?.steering
    this.supportsSteering = !!steering && typeof steering === 'object' &&
      'supported' in steering && steering.supported === true
    return {
      version: info.agentInfo?.version || '',
      load: this.load,
      images: this.supportsImages,
      systemPrompt: this.supportsSystemPrompt,
    }
  }
  async start(cwd: string, previous?: string, instructions = '', refreshInstructions = false, forkFrom?: string) {
    if (this.magpieClaude && !this.gatewayReady) throw Error('Claude 尚未连接 Magpie 网关。')
    if (previous && !this.restoreMethod)
      throw Error('此连接无法恢复。请新建会话或从之前的回复创建分支。')
    const server = this.compact?.server
    if (server) instructions = [instructions, prompts.liveCompact].filter(Boolean).join('\n\n')
    const mcpServers = server ? [server] : []
    if (this.team) {
      await this.team.start()
      if (this.provider !== 'codex') mcpServers.push(this.team.spec())
    }
    const compact = this.compact?.claude
    const p = {
      cwd, mcpServers,
      ...((this.team || compact || this.magpieClaude) && this.provider === 'claude' && { _meta: { claudeCode: { options: {
        ...(this.team && { disallowedTools: ['Agent', 'Task', 'TeamCreate', 'TeamDelete', 'SendMessage'] }),
        ...(this.magpieClaude ? this.magpieClaude.options(compact?.settings) : compact && { settings: compact.settings }),
        allowedTools: [...(this.team ? ['mcp__abf_team__*'] : []), ...(compact ? ['mcp__live_compact__live_compact_context'] : [])],
      } } } }),
      ...(instructions && this.supportsSystemPrompt ? {
        systemPrompt: { mode: 'append' as const, content: [{ type: 'text' as const, text: instructions }] },
      } : {}),
    }
    // Legacy adapters retain embedded defaults. Refresh them once when abf changes policy.
    this.firstPromptPrefix = !this.supportsSystemPrompt && (!previous || refreshInstructions) && instructions
      ? (previous ? prompts.policyUpdate : '') + instructions + '\n\n' : ''
    type SessionInfo = import('@agentclientprotocol/sdk/unstable').LoadSessionResponse |
      import('@agentclientprotocol/sdk/unstable').NewSessionResponse
    let info: SessionInfo
    if (previous) {
      info = await deadline(this.conn.agent.request<SessionInfo>(
        this.restoreMethod!, { ...p, sessionId: previous }), 60000, '恢复会话')
    } else if (forkFrom && this.supportsFork) {
      // Fork through the child's own adapter so it receives its own team bridge and instructions.
      const fork = await deadline(this.conn.agent.request<import('@agentclientprotocol/sdk/unstable').ForkSessionResponse>(
        'session/fork', { ...p, sessionId: forkFrom }), 60000, '分叉子会话')
      if (!fork.sessionId || fork.sessionId === forkFrom) throw Error('适配器未创建独立子会话。')
      this.forked = true
      info = fork
    } else {
      info = await deadline(this.conn.agent.request('session/new', p), 60000, '创建会话')
    }
    this.session = previous || ('sessionId' in info ? String(info.sessionId) : '')
    if (this.earlyCommands?.id === this.session && !this.closed) this.hooks.update(this.earlyCommands.update)
    this.earlyCommands = undefined
    this.modes = info.modes
    this.legacyModel = legacyModels('models' in info ? info.models : undefined)
    const state = this.configure(info.configOptions || [])
    if (this.magpieClaude && (state.model !== this.magpieClaude.model || !state.models.some(m => m.id === state.model))) {
      this.close()
      throw Error('Claude 未确认所选 Magpie 模型，已停止连接。')
    }
    if (this.magpie) {
      const fresh = !previous && !this.forked
      const offered = (id?: string) => state.models.find(m => m.id === id)?.id
      const model = (fresh && offered(this.magpie.defaultModel)) || offered(state.model) || state.models[0]?.id
      if (!model) throw Error('Codex 未加载 Magpie 模型目录，请检查 Codex 版本。')
      if (model !== state.model) {
        Object.assign(state, await this.setModel(model))
        if (state.model !== model) throw Error('无法选择可用的 Magpie 模型。')
      }
    }
    // Reuse abf's title over ACP before the first prompt so neither adapter
    // makes an extra model request to generate one. Preserve resumed titles.
    if (!previous && !this.forked && (this.magpie ?? this.magpieClaude)?.supportsTitle)
      await deadline(this.conn.agent.request('session/set_title', {
        sessionId: this.session, title: this.hooks.sessionTitle?.trim() || 'Magpie',
      }), 10000, '设置会话标题')
    return { session: this.session, ...state }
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
    // ACP includes the configured or restored model even when the gateway removed it.
    const allowed = this.magpie?.models ?? this.magpieClaude?.models
    if (allowed && this.modelControl)
      this.modelControl.options = this.modelControl.options.filter(m => allowed.has(m.id))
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
    if (this.magpieClaude) return this.setMagpieClaudeModel(this.magpieClaude, value)
    return this.setControl(this.modelControl, value)
  }
  private async setMagpieClaudeModel(route: MagpieClaude, value: string) {
    await route.checkModel(this.conn.signal, value)
    // The CLI validates the requested model with a request before it confirms the switch.
    route.model = value
    try {
      const result = await this.setControl(this.modelControl, value)
      if (result?.model !== value) throw Error('Claude 未确认所选 Magpie 模型。')
      return result
    } catch (error) {
      this.close()
      throw error
    }
  }
  async rewind(cursorId: string) {
    if (!this.session || !this.hooks.cursors || this.closed) throw Error('当前连接无法回退。')
    await deadline(this.conn.agent.request('session/rewind', { sessionId: this.session, cursorId }), 20000, '会话回退')
  }
  private prompt(text: string, images: string[], instructions?: string) {
    if (images.length && !this.supportsImages) throw Error('当前 Agent 未声明支持图片，请更换 Agent 或仅发送文字。')
    return {
      sessionId: this.session,
      prompt: [
        { type: 'text' as const, text },
        ...images.map((data) => ({ type: 'image' as const, mimeType: data.startsWith('iVBOR') ? 'image/png' : 'image/jpeg', data })),
        ...(instructions ? [{ type: 'text' as const, text: '\n\n' + instructions }] : []),
      ],
    }
  }
  async steer(text: string, images: string[]) {
    // Keep ownership of the next turn if this one has already ended.
    const result = await deadline(this.conn.agent.request<{ outcome: string }>('_session/steering', {
      ...this.prompt(text, images),
      _meta: { steering: { idleBehavior: 'promptRequired' } },
    }), 30000, '追加消息')
    if (result.outcome === 'promptRequired') return false
    if (result.outcome !== 'injected') throw Error('无法确认追加消息是否送达。')
    return true
  }
  async send(text: string, images: string[] = []) {
    if (this.magpieClaude) await this.magpieClaude.checkModel(this.conn.signal, this.modelControl?.value)
    const started = performance.now()
    const state: PromptState = { team: this.team && new AbortController(), activity: { kind: 'waiting', at: Date.now() } }
    this.currentPrompt = state
    let result: import('@agentclientprotocol/sdk/unstable').PromptResponse
    try {
      // Resolve after model selection and fallback, never from a requested default.
      // Steering stays part of the current turn and slash commands keep their exact input.
      const model = this.modelControl?.value
      const instructions = model && !isSlashCommand(text) ? this.hooks.turnInstructions?.(model) : undefined
      result = await this.conn.agent.request('session/prompt', this.prompt(this.firstPromptPrefix + text, images, instructions))
    } finally {
      state.team?.abort()
      this.currentPrompt = undefined
    }
    this.firstPromptPrefix = ''
    if (result.stopReason === 'cancelled' && state.failure && !state.declinedQuestion)
      throw new ToolInterruption(state.failure)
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
    this.magpieClaude?.close()
    this.conn.close()
    this.child.stdin.end()
    stopGroup(this.child)
  }
}
