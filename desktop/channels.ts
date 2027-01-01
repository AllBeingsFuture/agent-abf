import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { CodexChannel } from './shared.js'

export type ChannelConnection = CodexChannel & { apiKey: string; validate?: () => Promise<void> }

function address(value: string) {
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value))
    throw Error('请填写有效的 API 基础地址。')
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || /[?#]/.test(url.href))
    throw Error('请使用 HTTPS 地址，本机可用 HTTP。地址中不能包含凭据、查询参数或片段。')
  if (/\/(responses|chat\/completions|models)\/*$/.test(url.pathname))
    throw Error('请填写基础地址，例如 https://api.example.com/v1。')
  return url.href.replace(/\/+$/, '')
}

// Only public channel metadata belongs in the state broadcast to the renderer.
export class CodexChannels {
  // Ephemeral, supplied by the running Magpie integration. Never persist a
  // copy of Magpie's local key or overwrite an operator's custom channel.
  magpie?: ChannelConnection
  constructor(private db: DatabaseSync) {
    db.exec('CREATE TABLE IF NOT EXISTS codex_channels (id TEXT PRIMARY KEY, name TEXT UNIQUE, baseUrl TEXT, apiKey TEXT)')
  }
  list() {
    const list = this.db.prepare('SELECT id, name, baseUrl FROM codex_channels ORDER BY rowid').all() as CodexChannel[]
    if (this.magpie) {
      const { id, name, baseUrl } = this.magpie
      let label = name
      for (let n = 1; list.some(c => c.name === label); n++) label = name + (n === 1 ? '（本机）' : '（本机 ' + n + '）')
      list.unshift({ id, name: label, baseUrl })
    }
    return list
  }
  get(id: string): ChannelConnection {
    if (id === 'magpie') {
      if (!this.magpie) throw Error('Magpie 网关未连接，请在设置 → Magpie 中连接。')
      return this.magpie
    }
    const row = typeof id === 'string' && this.db.prepare('SELECT * FROM codex_channels WHERE id=?').get(id)
    if (!row) throw Error('Codex 渠道已不可用，请重新选择。')
    return row as CodexChannel & { apiKey: string }
  }
  selection(value: unknown): string | undefined {
    if (value == null || value === '') return undefined
    if (typeof value !== 'string') throw Error('Codex 渠道无效。')
    return this.get(value).id
  }
  private credentials(d: ChannelConnection) {
    if (d.id === 'magpie') throw Error('请在 Magpie 设置中管理本机网关。')
    const saved = d.id == null ? undefined : this.get(d.id)
    const baseUrl = address(d.baseUrl)
    if (d.apiKey != null && typeof d.apiKey !== 'string') throw Error('API Key 无效。')
    const key = d.apiKey?.trim()
    if (!key && saved && baseUrl !== saved.baseUrl) throw Error('更改地址后请重新填写 API Key。')
    const apiKey = key || saved?.apiKey
    if (!apiKey || !/^[!-~]{1,4096}$/.test(apiKey)) throw Error('请填写 API Key，不要包含空格或换行。')
    return { baseUrl, apiKey }
  }
  save(d: ChannelConnection) {
    const { baseUrl, apiKey } = this.credentials(d)
    const name = typeof d.name === 'string' && d.name.trim()
    if (!name || name.length > 48 || /[\x00-\x1f]/.test(name)) throw Error('请填写 1 至 48 个字符的渠道名称。')
    const id = d.id ?? randomUUID()
    if (this.list().some(c => c.id !== id && c.name === name)) throw Error('渠道名称已存在。')
    this.db.prepare('INSERT INTO codex_channels VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET ' +
      'name=excluded.name, baseUrl=excluded.baseUrl, apiKey=excluded.apiKey').run(id, name, baseUrl, apiKey)
    return id
  }
  remove(id: string) {
    if (id === 'magpie') throw Error('请在 Magpie 设置中管理本机网关。')
    this.db.prepare('DELETE FROM codex_channels WHERE id=?').run(this.get(id).id)
  }
  async test(d: ChannelConnection) {
    const { baseUrl, apiKey } = this.credentials(d)
    const response = await fetch(baseUrl + '/models', {
      headers: { Authorization: 'Bearer ' + apiKey }, redirect: 'error', signal: AbortSignal.timeout(10000),
    }).catch(() => { throw Error('无法连接渠道，请检查地址、网络和重定向。') })
    if (!response.ok) {
      await response.body?.cancel()
      throw Error('获取模型列表失败（HTTP ' + response.status + '），请检查 API Key 和 /models 支持。')
    }
    const body = await response.json().catch(() => null) as { data?: unknown } | null
    if (!Array.isArray(body?.data)) throw Error('未收到有效的模型列表，请检查基础地址。')
    return body.data.length
  }
}

export function configureChannel(env: NodeJS.ProcessEnv, channel: ChannelConnection) {
  let config
  try { config = JSON.parse(env.CODEX_CONFIG || '{}') } catch {}
  if (!config || typeof config !== 'object' || Array.isArray(config))
    throw Error('CODEX_CONFIG 格式无效，无法加载 Codex 渠道。')
  // The adapter logs its config and passes provider definitions on the command line.
  // Keep the secret exclusively in this child's environment.
  delete env.DEFAULT_AUTH_REQUEST
  delete env.OPENAI_API_KEY
  delete env.CODEX_API_KEY
  delete env.OPENAI_BASE_URL
  env.ABF_CODEX_API_KEY = channel.apiKey
  env.MODEL_PROVIDER = 'abf_relay'
  env.CODEX_CONFIG = JSON.stringify({
    ...config, model_provider: env.MODEL_PROVIDER,
    model_providers: {
      ...config.model_providers,
      abf_relay: {
        name: 'abf', base_url: channel.baseUrl, wire_api: 'responses',
        env_key: 'ABF_CODEX_API_KEY', requires_openai_auth: false,
      },
    },
  })
}
