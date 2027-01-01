import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import type { ChannelConnection } from '../channels.js'

// ACP imports machine policy before it runs its first auth probe. A policy
// that can replace our route must stop startup, even in SDK isolation mode.
if (new URL(import.meta.url).search === '?policy') {
  const acp = createRequire(import.meta.resolve('@agentclientprotocol/claude-agent-acp'))
  const { resolveSettings } = await import(pathToFileURL(acp.resolve('@anthropic-ai/claude-agent-sdk')).href)
  const policy = await resolveSettings({ settingSources: [] })
  if (policy.machinePolicy?.didNotLoad !== false || Object.keys(policy.effective).some(key =>
    /^(env|.*Helper|modelOverrides|forceLogin.*|fallbackModel)$/.test(key)))
    throw Error('无法确认 Claude 托管配置与 Magpie 兼容。')
}

function privateKey(channel: ChannelConnection) {
  return channel.apiKey === 'magpie-abf' || channel.apiKey === 'magpie' ? undefined : channel.apiKey
}

const unavailable = '所选 Magpie 模型已不可用，请刷新模型列表后重新选择。'

// No redirects, inherited proxy or client credentials. Recheck the listener
// before sending the local key, including after an idle session resumes.
async function upstream(channel: ChannelConnection, signal: AbortSignal, path: string, body?: Buffer, req?: IncomingMessage) {
  if (channel.id !== 'magpie' || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/v1$/.test(channel.baseUrl) ||
      !channel.apiKey || !channel.validate) throw Error('Magpie 网关地址或身份无效。')
  signal.throwIfAborted()
  await channel.validate()
  signal.throwIfAborted()
  return new Promise<IncomingMessage>((resolve, reject) => {
    const headers: Record<string, string> = { authorization: 'Bearer ' + channel.apiKey }
    if (body && req) {
      headers['content-type'] = 'application/json'
      for (const key of ['anthropic-version', 'anthropic-beta', 'user-agent']) {
        const value = req.headers[key]
        if (typeof value === 'string') headers[key] = value
      }
    }
    request(channel.baseUrl + path, { method: body ? 'POST' : 'GET', headers, signal, agent: false }, resolve)
      .on('error', reject).end(body)
  })
}

async function bounded(message: IncomingMessage, limit: number) {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of message) {
    if ((total += chunk.length) > limit) throw Error('Magpie 数据过大。')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, total)
}

async function catalog(channel: ChannelConnection, signal: AbortSignal) {
  try {
    // Claude's own discovery gets synthetic anthropic/magpie-* aliases for
    // non-Claude IDs. Request the normal list and preserve the exact IDs.
    const response = await upstream(channel, AbortSignal.any([signal, AbortSignal.timeout(10000)]), '/models')
    if (response.statusCode !== 200) {
      response.destroy()
      throw Error()
    }
    const { data } = JSON.parse((await bounded(response, 16 * 1024 * 1024)).toString())
    if (!Array.isArray(data)) throw Error()
    const ids = new Set<string>()
    const secret = privateKey(channel)
    for (const row of data) {
      const id = row?.id
      if (typeof id !== 'string' || !id || id.length > 512 || id.trim() !== id || id === 'default' ||
          /^-|[\x00-\x1f\x7f]/.test(id) || (secret && id.includes(secret))) continue
      ids.add(id)
    }
    return ids
  } catch {
    signal.throwIfAborted()
    throw Error('无法读取 Magpie 的 Claude 模型目录，请检查本机网关。')
  }
}

export async function magpieClaudeCatalogSignature(channel: ChannelConnection, signal: AbortSignal) {
  return createHash('sha256').update(JSON.stringify([...await catalog(channel, signal)].sort())).digest('hex')
}

// A successful stream can still contain a provider error. Don't let a
// reflected local key reach ACP, including if split across HTTP chunks.
async function* checkedStream(response: IncomingMessage, key: string) {
  const secret = Buffer.from(key)
  let tail = Buffer.alloc(0)
  for await (const chunk of response) {
    const bytes = Buffer.concat([tail, chunk])
    if (bytes.includes(secret)) throw Error('Magpie 返回了敏感信息。')
    // Keep only a possible prefix. Holding an entire token's worth of
    // text unconditionally would delay small SSE events, including stop.
    let keep = Math.min(bytes.length, secret.length - 1)
    while (keep && !bytes.subarray(-keep).equals(secret.subarray(0, keep))) keep--
    const cut = bytes.length - keep
    if (cut) yield bytes.subarray(0, cut)
    tail = bytes.subarray(cut)
  }
  if (tail.length) yield tail
}

export class MagpieClaude {
  models = new Set<string>()
  model = ''
  supportsTitle = false
  private readonly token = randomBytes(32).toString('hex')
  private readonly server = createServer((req, res) => {
    void this.forward(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(502).end()
      else res.destroy()
    })
  })

  constructor(private channel: ChannelConnection, readonly home: string | undefined, env: NodeJS.ProcessEnv) {
    if (!home || !isAbsolute(home)) throw Error('缺少 Magpie 的 Claude 会话目录。')
    const tmp = join(home, 'tmp')
    mkdirSync(tmp, { recursive: true, mode: 0o700 })
    // initialize starts an auth-status process before gateway authentication.
    // Neither it nor the SDK should discover an installed CLI or a real login.
    for (const key of Object.keys(env))
      if (!/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|LANG|LC_.*|TERM|SHELL|ELECTRON_RUN_AS_NODE)$/i.test(key)) delete env[key]
    Object.assign(env, {
      HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_TMPDIR: tmp,
      TMP: tmp, TEMP: tmp, TMPDIR: tmp, ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', ANTHROPIC_AUTH_TOKEN: 'acp-proxy',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', ENABLE_CLAUDEAI_MCP_SERVERS: '0',
      CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '0',
    })
  }

  async prepare(signal: AbortSignal, wanted?: string, refresh = false) {
    this.models = await catalog(this.channel, signal)
    if (!this.models.size) throw Error('请先在 Magpie 中添加可用模型或路由组。')
    if (wanted && !this.models.has(wanted) && !refresh) throw Error(unavailable)
    this.model = wanted && this.models.has(wanted) ? wanted : this.models.values().next().value!
    this.server.listen({ host: '127.0.0.1', port: 0, signal })
    await once(this.server, 'listening', { signal })
  }

  async checkModel(signal: AbortSignal, model?: string) {
    // A user can remove a group while an already connected task is idle.
    if (!model || !this.models.has(model) || !(await catalog(this.channel, signal)).has(model))
      throw Error(unavailable)
  }

  get auth() {
    const addr = this.server.address()
    if (!addr || typeof addr === 'string') throw Error('Magpie 转发已关闭。')
    return { methodId: 'gateway', _meta: { gateway: {
      baseUrl: 'http://127.0.0.1:' + addr.port, headers: { 'x-abf-magpie': this.token },
    } } }
  }

  options(compact?: object) {
    const model = this.model
    // The SDK picker may fold provider/claude-* into a built-in alias. ACP
    // rebuilds its rows verbatim from availableModels, matching the first
    // case-insensitive spelling. Put the selected exact ID first.
    const availableModels = [model, ...[...this.models].filter(id => id !== model)]
    // Keep the gateway out of argv, keep project settings out of routing,
    // and retain the client's explicit Team MCP and Live Compact hooks.
    return {
      model, settingSources: [], strictMcpConfig: true, promptSuggestions: false,
      settings: {
        ...compact, fallbackModel: [], customHeadersHelper: '',
        availableModels,
        modelPicker: { options: availableModels.map(id => ({ model: id, label: id })), replaceBuiltInOptions: true },
        env: {
          ANTHROPIC_MODEL: model, ANTHROPIC_SMALL_FAST_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL: model,
          ANTHROPIC_DEFAULT_HAIKU_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model,
          ANTHROPIC_DEFAULT_OPUS_MODEL: model, ANTHROPIC_DEFAULT_FABLE_MODEL: model,
        },
      },
    }
  }

  private async forward(req: IncomingMessage, res: ServerResponse) {
    if (req.headers['x-abf-magpie'] !== this.token || req.method !== 'POST' ||
        !req.url || !/^\/v1\/messages(?:\/count_tokens)?(?:\?beta=true)?$/.test(req.url)) {
      res.writeHead(403).end()
      return
    }
    const abort = new AbortController()
    res.once('close', () => abort.abort())
    const body = await bounded(req, 64 * 1024 * 1024)
    const secret = privateKey(this.channel)
    if (JSON.parse(body.toString()).model !== this.model || (secret && body.includes(secret))) {
      res.writeHead(400).end()
      return
    }
    const response = await upstream(this.channel, abort.signal, req.url.slice(3), body, req)
    const code = response.statusCode ?? 502
    if (code !== 200) {
      response.destroy()
      res.writeHead(code >= 400 ? code : 502).end()
      return
    }
    res.setHeader('content-type', response.headers['content-type']?.startsWith('text/event-stream')
      ? 'text/event-stream' : 'application/json')
    await pipeline(secret ? checkedStream(response, secret) : response, res)
  }

  close() {
    this.server.close()
    this.server.closeAllConnections()
  }
}
