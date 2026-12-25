// Protocol and audio handling adapted from DeepSeek Harness (MIT). See public/deepseek-harness-LICENSE.txt.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { multipartBody, pcmFrames, validateWave } from './speechAudio.js'
import { playbackRate, recordingLimit, type SpeechSettings, type SpeechStatus } from './speechTypes.js'

const defaults: SpeechSettings = {
  input: 'deepseek', output: 'deepseek', voice: 'stella',
  baseUrl: 'https://api.openai.com/v1', inputModel: 'gpt-transcribe', outputModel: '', outputVoice: 'alloy',
}

type Config = { settings: SpeechSettings; deepseek: string; compatible: string }

function field(value: unknown) {
  if (typeof value !== 'string' || value.length > 200 || /[\u0000-\u001f]/.test(value)) throw Error('无效的语音设置。')
  return value.trim()
}

function settings(value: SpeechSettings): SpeechSettings {
  const { input, output, voice } = value
  if ((input !== 'deepseek' && input !== 'compatible') || (output !== 'deepseek' && output !== 'compatible') ||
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
  return { input, output, voice, baseUrl, inputModel, outputModel, outputVoice }
}

function key(value: unknown) {
  if (typeof value !== 'string' || !/^[!-~]{0,4096}$/.test(value.trim())) throw Error('请只填写 API Key，不要包含空格或换行。')
  return value.trim()
}

function status(config: Config): SpeechStatus {
  return { ...config.settings, configured: { deepseek: !!config.deepseek, compatible: !!config.compatible } }
}

const errors: Record<number, string> = {
  400: '请检查语音模型、音色或录音格式。', 401: '请在「设置 → 通用 → 语音」检查 API Key。',
  402: '语音服务余额不足。', 403: '没有使用此语音服务的权限。', 404: '找不到语音接口，请检查服务地址和模型。',
  413: '语音请求过大。', 429: '语音服务请求过多或配额不足。', 503: '语音服务暂时不可用。',
}

class SpeechError extends Error {}

export class Speech {
  private readonly file: string
  private active?: { id: string; controller: AbortController }

  constructor(dir: string) { this.file = join(dir, 'speech.json') }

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
    return status(config)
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
    if (d.action === 'status') return status(config)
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
    const token = config[provider]
    if (!token) throw Error('请先在「设置 → 通用 → 语音」中填写 API Key。')
    const deepseek = provider === 'deepseek'
    const url = deepseek ? 'https://api.deepseek.com/v1/tools/' + (input ? 'asr' : 'tts')
      : s.baseUrl + (input ? '/audio/transcriptions' : '/audio/speech')
    let body: string | Uint8Array<ArrayBuffer>, contentType: string
    if (input) {
      if (!(d.audio instanceof Uint8Array)) throw Error('录音格式无效。')
      validateWave(d.audio, recordingLimit)
      const multipart = multipartBody(d.audio, deepseek ? undefined : s.inputModel)
      body = multipart.body
      contentType = multipart.contentType
    } else {
      if (typeof d.text !== 'string' || !d.text.trim() || d.text.length > 4096) throw Error('朗读文本无效。')
      body = JSON.stringify(deepseek
        ? { text: d.text, voice_id: s.voice, format: 'pcm', filter_markdown: false }
        : { input: d.text, model: s.outputModel, voice: s.outputVoice, response_format: 'pcm' })
      contentType = 'application/json'
    }
    this.cancel()
    const controller = new AbortController()
    this.active = { id: d.id, controller }
    const { signal } = controller
    // One deadline for ASR, an idle timeout for streamed audio. Never retry a billable request.
    const timer = setTimeout(() => controller.abort(), 30000)
    try {
      const response = await fetch(url, { method: 'POST', redirect: 'error', signal, body,
        headers: { authorization: 'Bearer ' + token, 'content-type': contentType } })
      if (response.status !== 200 || !response.body)
        throw new SpeechError(errors[response.status] ?? '语音服务请求失败（HTTP ' + response.status + '）。')
      if (input) {
        const chunks: Uint8Array[] = []
        let total = 0
        for await (const chunk of response.body) {
          total += chunk.byteLength
          if (total > 65536) throw new SpeechError('语音识别结果过大。')
          chunks.push(chunk)
        }
        const result = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (typeof result?.text !== 'string') throw new SpeechError('语音识别返回的格式无效。')
        if (!result.text.trim()) throw new SpeechError('没有识别到语音，请重新录制。')
        return result.text.trim() as string
      }
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      if (type && !['application/octet-stream', 'audio/pcm', 'audio/raw', 'audio/l16'].includes(type))
        throw new SpeechError('语音合成服务需要返回 24 kHz 单声道 PCM 音频。')
      let bytes = 0
      for await (const frame of pcmFrames(response.body, playbackRate * 2 / 5)) {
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
      throw Error('无法获取语音结果，请检查服务地址、网络和接口格式。')
    } finally {
      clearTimeout(timer)
      controller.abort()
      if (this.active?.controller === controller) this.active = undefined
    }
  }
}
