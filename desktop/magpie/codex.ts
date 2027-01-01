import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChannelConnection } from '../channels.js'

// Each native entry can include ~21 KiB of Codex instructions. Bound the
// decoded stream too, as Content-Length may be absent or describe gzip bytes.
const maxCatalogBytes = 16 * 1024 * 1024

async function catalog(channel: ChannelConnection, signal: AbortSignal): Promise<{ slug: string }[]> {
  const { baseUrl } = channel
  if (channel.id !== 'magpie' || !/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(baseUrl)) throw Error('Magpie 网关地址无效。')
  signal = AbortSignal.any([signal, AbortSignal.timeout(10000)])
  signal.throwIfAborted()
  await channel.validate?.()
  signal.throwIfAborted()
  // Magpie truncates catalogs at 1 MiB for clients older than 0.166.
  const response = await fetch(baseUrl + '/codex/models?client_version=0.166.0', {
    headers: { Authorization: 'Bearer ' + channel.apiKey }, redirect: 'error', signal,
  }).catch(() => {
    signal.throwIfAborted()
    throw Error('无法连接 Magpie，请检查本机网关。')
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw Error('无法读取 Magpie 的 Codex 模型目录（HTTP ' + response.status + '）。')
  }
  const reader = response.body.getReader(), decoder = new TextDecoder()
  const tooLarge = async (): Promise<never> => {
    await reader.cancel()
    throw Error('Magpie 的 Codex 模型目录过大。')
  }
  if (Number(response.headers.get('content-length')) > maxCatalogBytes) return tooLarge()
  let size = 0, text = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxCatalogBytes) return tooLarge()
    text += decoder.decode(value, { stream: true })
  }
  let data: { models?: unknown } | undefined
  try { data = JSON.parse(text + decoder.decode()) } catch { /* Never print the gateway response. */ }
  if (!Array.isArray(data?.models)) throw Error('Magpie 返回的 Codex 模型目录无效。')
  const seen = new Set<string>()
  return data.models.filter(row => {
    if (typeof row?.slug !== 'string' || !row.slug.trim() || seen.has(row.slug) ||
        row.visibility === 'hide' || row.supported_in_api === false) return false
    seen.add(row.slug)
    return true
  })
}

// Magpie promotes recently used models and may include per-request metadata.
// Compare only the visible choices and capabilities a running Link caches.
export async function magpieCatalogSignature(channel: ChannelConnection, signal: AbortSignal): Promise<string> {
  const models = await catalog(channel, signal)
  models.sort((a, b) => a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0)
  return createHash('sha256').update(JSON.stringify(models, [
    'slug', 'display_name', 'description', 'default_reasoning_level', 'supported_reasoning_levels', 'effort',
    'context_window', 'max_context_window', 'effective_context_window_percent', 'auto_compact_token_limit',
    'input_modalities', 'service_tiers', 'id', 'name', 'additional_speed_tiers', 'truncation_policy', 'mode', 'limit',
    'supports_search_tool', 'supports_parallel_tool_calls', 'experimental_supported_tools', 'tool_mode',
    'supports_reasoning_summaries', 'default_reasoning_summary', 'support_verbosity', 'default_verbosity',
    'apply_patch_tool_type', 'shell_type', 'supports_image_detail_original', 'multi_agent_version',
  ])).digest('hex')
}

// ACP's providers/set intersects the gateway's IDs with Codex's built-in IDs.
// Magpie already serves a native Codex catalog, including group/* and tool limits.
export class MagpieCodex {
  readonly models = new Set<string>()
  private readonly dir: string
  private readonly catalog: string
  readonly defaultModel?: string
  supportsTitle = false

  constructor(private readonly channel: ChannelConnection, env: NodeJS.ProcessEnv) {
    const config = JSON.parse(env.CODEX_CONFIG!)
    // ACP skips restoring a thread's chosen model if either override is set.
    this.defaultModel = config.model
    delete config.model
    delete config.model_reasoning_effort
    delete config.model_catalog_json
    env.CODEX_CONFIG = JSON.stringify(config)
    this.dir = mkdtempSync(join(tmpdir(), 'abf-magpie-codex-'))
    this.catalog = env.ABF_MAGPIE_CODEX_CATALOG = join(this.dir, 'models.json')
  }

  async prepare(signal: AbortSignal) {
    const models = await catalog(this.channel, signal)
    if (!models.length) throw Error('请先在 Magpie 中为 Codex 添加可用模型或路由组。')
    for (const row of models) this.models.add(row.slug)
    const json = JSON.stringify({ models })
    if (this.channel.apiKey !== 'magpie' && json.includes(this.channel.apiKey))
      throw Error('Magpie 返回的模型目录包含网关凭据。')
    await writeFile(this.catalog, json, { flag: 'wx', mode: 0o600, signal })
  }

  close() {
    void rm(this.dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}
