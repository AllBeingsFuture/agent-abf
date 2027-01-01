// Protocol and audio handling adapted from DeepSeek Harness (MIT). See public/deepseek-harness-LICENSE.txt.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChannelConnection } from './channels.js'
import { multipartBody, pcmFrames, validateWave } from './speechAudio.js'
import { magpieUnavailable, playbackRate, recordingLimit, type MagpieSpeechModels, type SpeechSettings, type SpeechStatus } from './speechTypes.js'

const defaults: SpeechSettings = {
  input: 'deepseek', output: 'deepseek', voice: 'stella',
  baseUrl: 'https://api.openai.com/v1', inputModel: 'gpt-transcribe', outputModel: '', outputVoice: 'alloy',
  magpieInputModel: '', magpieOutputModel: '', magpieOutputVoice: 'alloy',
}

type Config = { settings: SpeechSettings; deepseek: string; compatible: string }

function field(value: unknown) {
  if (typeof value !== 'string' || value.length > 200 || /[\u0000-\u001f]/.test(value)) throw Error('无效的语音设置。')
  return value.trim()
}

function settings(value: SpeechSettings): SpeechSettings {
  const { input, output, voice } = value
  if (![input, output].every(id => id === 'deepseek' || id === 'compatible' || id === 'magpie') ||
      (voice !== 'stella' && voice !== 'tide')) throw Error('请选择有效的语音服务与音色。')
  let url: URL
  try { url = new URL(value.baseUrl) } catch { throw Error('请填写有效的语音服务地址。') }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash)
    throw Error('服务地址需使用 HTTPS，本机可用 HTTP。请勿包含凭据、查询参数或片段。')
  const baseUrl = url.href.replace(/\/+$/, '')
  const inputModel = field(value.inputModel), outputModel = field(value.outputModel), outputVoice = field(value.outputVoice)
  if (input === 'compatible' && !inputModel) throw Error('请填写语音识别模型。')
  if (output === 'compatible' && (!outputModel || !outputVoice)) throw Error('请填写语音合成模型和音色。')
  const magpieInputModel = field(value.magpieInputModel ?? defaults.magpieInputModel)
  const magpieOutputModel = field(value.magpieOutputModel ?? defaults.magpieOutputModel)
  const magpieOutputVoice = field(value.magpieOutputVoice ?? defaults.magpieOutputVoice)
  if (input === 'magpie' && !magpieInputModel) throw Error('请选择 Magpie 识别模型。')
  if (output === 'magpie' && (!magpieOutputModel || !magpieOutputVoice)) throw Error('请选择 Magpie 合成模型并填写音色。')
  return { input, output, voice, baseUrl, inputModel, outputModel, outputVoice, magpieInputModel, magpieOutputModel, magpieOutputVoice }
}

function key(value: unknown) {
  if (typeof value !== 'string' || !/^[!-~]{0,4096}$/.test(value.trim())) throw Error('请只填写 API Key，不要包含空格或换行。')
  return value.trim()
}

const errors: Record<number, string> = {
  400: '请检查语音模型、音色或录音格式。', 401: '请在「设置 → 通用 → 语音」检查 API Key。',
  402: '语音服务余额不足。', 403: '没有使用此语音服务的权限。', 404: '找不到语音接口，请检查服务地址和模型。',
  413: '语音请求过大。', 429: '语音服务请求过多或配额不足。', 503: '语音服务暂时不可用。',
}

class SpeechError extends Error {}

async function readJson(body: AsyncIterable<Uint8Array>, limit: number, tooLarge: string) {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of body) {
    total += chunk.byteLength
    if (total > limit) throw new SpeechError(tooLarge)
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

// A mislabeled gateway error must never forward an echoed bearer token as PCM.
async function* magpieAudio(body: AsyncIterable<Uint8Array>, token: string) {
  const key = Buffer.from(token)
  let tail = Buffer.alloc(0)
  for await (const chunk of body) {
    const data = Buffer.concat([tail, chunk])
    if (data.includes(key)) throw new SpeechError('Magpie 返回的音频格式无效。')
    // Hold any possible start of a key split across transport chunks.
    const start = data.indexOf(key[0], Math.max(0, data.length - key.length + 1))
    const end = start < 0 ? data.length : start
    tail = data.subarray(end)
    if (end) yield data.subarray(0, end)
  }
  if (tail.length) yield tail
}

export class Speech {
  private readonly file: string
  private active?: { id: string; controller: AbortController; magpie: boolean }

  get magpieInUse() { return !!this.active?.magpie }

  constructor(dir: string, private readonly getMagpie?: () => ChannelConnection | undefined) {
    this.file = join(dir, 'speech.json')
  }

  private magpie() {
    try {
      const channel = this.getMagpie?.()
      if (channel?.id === 'magpie' && channel.apiKey && channel.validate &&
          /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(channel.baseUrl)) return channel
    } catch { /* Never forward connection details. */ }
  }

  private async validatedMagpie(signal: AbortSignal) {
    const channel = this.magpie()
    if (!channel?.validate) throw new SpeechError(magpieUnavailable)
    try { await channel.validate() } catch { throw new SpeechError(magpieUnavailable) }
    signal.throwIfAborted()
    return channel
  }

  private async magpieModels(): Promise<MagpieSpeechModels> {
    const signal = AbortSignal.timeout(10000)
    const channel = await this.validatedMagpie(signal)
    try {
      const response = await fetch(channel.baseUrl + '/models?kind=transcription,speech', {
        signal, redirect: 'error', headers: { authorization: 'Bearer ' + channel.apiKey },
      })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw Error()
      }
      const list = await readJson(response.body, 4 * 1024 * 1024, 'Magpie 语音模型目录过大。')
      if (!Array.isArray(list?.data)) throw Error()
      const ids = { transcription: new Set<string>(), speech: new Set<string>() }
      for (const row of list.data) {
        const kind: unknown = row?.kind, id = row?.id
        if ((kind !== 'transcription' && kind !== 'speech') || typeof id !== 'string' || !id ||
            id !== id.trim() || id.length > 200 || /[\u0000-\u001f]/.test(id) ||
            (channel.apiKey !== 'magpie-abf' && id.includes(channel.apiKey))) continue
        ids[kind].add(id)
      }
      return { transcription: [...ids.transcription], speech: [...ids.speech] }
    } catch (error) {
      if (error instanceof SpeechError) throw error
      throw Error('无法读取 Magpie 语音模型，请检查本机网关。')
    }
  }

  private status(config: Config): SpeechStatus {
    const configured: SpeechStatus['configured'] = { deepseek: !!config.deepseek, compatible: !!config.compatible }
    if (config.settings.input === 'magpie' || config.settings.output === 'magpie') configured.magpie = !!this.magpie()
    return { ...config.settings, configured }
  }

  private load(): Config {
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'))
      return { settings: settings(data.settings), deepseek: key(data.deepseek), compatible: key(data.compatible) }
    } catch (e: any) {
      if (e.code === 'ENOENT') return { settings: defaults, deepseek: '', compatible: '' }
      throw Error('无法读取本地语音设置。')
    }
  }

  private save(config: Config) {
    const temp = this.file + '.' + randomUUID()
    try {
      writeFileSync(temp, JSON.stringify(config), { mode: 0o600, flag: 'wx' })
      renameSync(temp, this.file)
    } catch {
      rmSync(temp, { force: true })
      throw Error('无法保存本地语音设置。')
    }
    this.cancel()
    return this.status(config)
  }

  cancel() {
    this.active?.controller.abort()
    this.active = undefined
  }

  async command(d: any, send: (frame: Uint8Array) => void) {
    if (d.action === 'cancel') {
      if (this.active?.id === d.id) this.cancel()
      return
    }
    const config = this.load()
    if (d.action === 'status') {
      if (d.checkInput && config.settings.input === 'magpie') await this.validatedMagpie(AbortSignal.timeout(10000))
      return this.status(config)
    }
    if (d.action === 'magpieModels') return this.magpieModels()
    if (d.action === 'save') {
      const next = settings(d.settings)
      // A saved key must never follow an edited endpoint to another service.
      const same = next.baseUrl === config.settings.baseUrl
      return this.save({ settings: next,
        deepseek: key(d.deepseek ?? config.deepseek),
        compatible: key(d.compatible ?? (same ? config.compatible : '')),
      })
    }
    const input = d.action === 'transcribe'
    if ((!input && d.action !== 'speak') || typeof d.id !== 'string' || !d.id) throw Error('无效的语音请求。')
    const s = config.settings
    const provider = input ? s.input : s.output
    const magpie = provider === 'magpie'
    if (!magpie && !config[provider]) throw Error('请先在「设置 → 通用 → 语音」中填写 API Key。')
    const deepseek = provider === 'deepseek'
    let body: string | Uint8Array<ArrayBuffer>, contentType: string
    if (input) {
      if (!(d.audio instanceof Uint8Array)) throw Error('录音格式无效。')
      validateWave(d.audio, recordingLimit)
      const multipart = multipartBody(d.audio, deepseek ? undefined : magpie ? s.magpieInputModel : s.inputModel)
      body = multipart.body
      contentType = multipart.contentType
    } else {
      if (typeof d.text !== 'string' || !d.text.trim() || d.text.length > 4096) throw Error('朗读文本无效。')
      body = JSON.stringify(deepseek
        ? { text: d.text, voice_id: s.voice, format: 'pcm', filter_markdown: false }
        : { input: d.text, model: magpie ? s.magpieOutputModel : s.outputModel,
            voice: magpie ? s.magpieOutputVoice : s.outputVoice, response_format: 'pcm' })
      contentType = 'application/json'
    }
    this.cancel()
    const controller = new AbortController()
    this.active = { id: d.id, controller, magpie }
    const { signal } = controller
    // One deadline for ASR, an idle timeout for streamed audio. Never retry a billable request.
    const timer = setTimeout(() => controller.abort(), 30000)
    try {
      const channel = magpie ? await this.validatedMagpie(signal) : { baseUrl: s.baseUrl, apiKey: config[provider] }
      const secret = magpie && channel.apiKey !== 'magpie-abf' && channel.apiKey
      const url = deepseek ? 'https://api.deepseek.com/v1/tools/' + (input ? 'asr' : 'tts')
        : channel.baseUrl + (input ? '/audio/transcriptions' : '/audio/speech')
      const response = await fetch(url, { method: 'POST', redirect: 'error', signal, body,
        headers: { authorization: 'Bearer ' + channel.apiKey, 'content-type': contentType } })
      if (magpie && (response.status === 401 || response.status === 403))
        throw new SpeechError('Magpie 网关拒绝访问，请在「设置 → Magpie」中检查连接和模型权限。')
      if (response.status !== 200 || !response.body)
        throw new SpeechError(errors[response.status] ?? '语音服务请求失败（HTTP ' + response.status + '）。')
      if (input) {
        const result = await readJson(response.body, 65536, '语音识别结果过大。')
        if (typeof result?.text !== 'string' || (secret && result.text.includes(secret)))
          throw new SpeechError('语音识别返回的格式无效。')
        if (!result.text.trim()) throw new SpeechError('没有识别到语音，请重新录制。')
        return result.text.trim() as string
      }
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      if (type && !['application/octet-stream', 'audio/pcm', 'audio/raw', 'audio/l16'].includes(type))
        throw new SpeechError('语音合成服务需要返回 24 kHz 单声道 PCM 音频。')
      let bytes = 0
      const stream = secret ? magpieAudio(response.body, secret) : response.body
      for await (const frame of pcmFrames(stream, playbackRate * 2 / 5)) {
        signal.throwIfAborted()
        timer.refresh()
        bytes += frame.length
        if (bytes > playbackRate * 2 * 180) throw new SpeechError('单段语音过长。')
        send(new Uint8Array(frame))
      }
      if (!bytes) throw new SpeechError('语音服务没有返回音频。')
    } catch (error) {
      if (signal.aborted) {
        if (this.active?.controller !== controller) return
        throw Error('语音服务请求超时。')
      }
      if (error instanceof SpeechError) throw error
      if (magpie) throw Error('无法获取 Magpie 语音结果，请检查本机网关和模型。未切换到其他语音服务。')
      throw Error('无法获取语音结果，请检查服务地址、网络和接口格式。')
    } finally {
      clearTimeout(timer)
      controller.abort()
      if (this.active?.controller === controller) this.active = undefined
    }
  }
}
