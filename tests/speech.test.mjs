import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Speech } from '../build/speech.js'
import { validateWave } from '../build/speechAudio.js'
import { encodeWave } from '../src/speech/audio.ts'
import { segmentSpeech } from '../src/speech/segments.ts'
import { speechText } from '../src/speech/speech-text.ts'

async function setup(t) {
  const dir = mkdtempSync(join('build', 'test-speech-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const speech = new Speech(dir)
  const frames = []
  const command = (action, data) => speech.command({ action, id: 'test', ...data }, pcm => frames.push(pcm))
  const settings = await command('status')
  const save = (patch, keys) => command('save', { settings: { ...settings, ...patch }, ...keys })
  return { dir, command, save, frames }
}

const audio = encodeWave(new Float32Array([-2, 0, 1.1]))

test('keys stay out of settings responses, survive restart and are removed on deletion or endpoint change', async t => {
  const { dir, save, command } = await setup(t)
  const status = await save({}, { deepseek: 'private-one', compatible: 'private-two' })
  assert.deepEqual(status.configured, { deepseek: true, compatible: true })
  assert.doesNotMatch(JSON.stringify(status), /private/)
  assert.deepEqual(await new Speech(dir).command({ action: 'status' }), status)
  const file = join(dir, 'speech.json')
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  await assert.rejects(save({ baseUrl: 'http://example.com/v1' }), /HTTPS/)
  await assert.rejects(save({ baseUrl: 'https://user:password@example.com/v1' }), /凭据/)
  await assert.rejects(save({}, { deepseek: 'private\nkey' }), /API Key/)
  const changed = await save({ baseUrl: 'https://other.example/v1', input: 'compatible' }, { deepseek: '' })
  assert.deepEqual(changed.configured, { deepseek: false, compatible: false })
  assert.doesNotMatch(readFileSync(file, 'utf8'), /private/)
  await assert.rejects(command('transcribe', { audio }), /API Key/)
})

test('PCM clipping, WAV header validation and the recording time limit', () => {
  const data = Buffer.from(audio)
  assert.equal(data.readInt16LE(44), -32768)
  assert.equal(data.readInt16LE(48), 32767)
  validateWave(data, 120)
  assert.throws(() => validateWave(data, 0.0001), /时长/)
  assert.throws(() => validateWave(data.subarray(1), 120), /格式/)
  data.writeUInt32LE(44100, 24)
  assert.throws(() => validateWave(data, 120), /格式/)
})

test('DeepSeek sends only a WAV file for ASR and streams whole PCM frames for TTS', async t => {
  const { save, command, frames } = await setup(t)
  await save({ voice: 'tide' }, { deepseek: 'fake-key' })
  const http = t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/asr')) return Response.json({ text: ' 原文 ' })
    return new Response(new ReadableStream({ start(c) {
      c.enqueue(new Uint8Array(9599))
      c.enqueue(new Uint8Array([3, 4, 5]))
      c.close()
    } }))
  })
  await assert.rejects(command('transcribe', { audio: audio.subarray(1) }), /格式/)
  assert.equal(await command('transcribe', { audio }), '原文')
  const [url, req] = http.mock.calls[0].arguments
  assert.equal(url, 'https://api.deepseek.com/v1/tools/asr')
  assert.equal(req.headers.authorization, 'Bearer fake-key')
  assert.equal(req.redirect, 'error')
  const form = await new Response(req.body, { headers: req.headers }).formData()
  assert.deepEqual([...form.keys()], ['file'])
  assert.deepEqual(new Uint8Array(await form.get('file').arrayBuffer()), audio)
  await command('speak', { text: '你好' })
  assert.equal(http.mock.calls[1].arguments[0], 'https://api.deepseek.com/v1/tools/tts')
  assert.deepEqual(JSON.parse(http.mock.calls[1].arguments[1].body), { text: '你好', voice_id: 'tide', format: 'pcm', filter_markdown: false })
  assert.deepEqual(frames.map(f => f.length), [9600, 2])
  assert.equal(frames[0].at(-1), 3)
  assert.deepEqual([...frames[1]], [4, 5])
})

test('input and output route independently and use the credentials of the selected endpoint', async t => {
  const { save, command } = await setup(t)
  const compatible = { baseUrl: 'https://audio.example/v1/', input: 'compatible', inputModel: 'transcribe-test' }
  await save(compatible, { deepseek: 'one', compatible: 'two' })
  const http = t.mock.method(globalThis, 'fetch', async url => url.endsWith('transcriptions')
    ? Response.json({ text: 'text' }) : new Response(new Uint8Array(2)))
  await command('transcribe', { audio })
  await command('speak', { text: 'Read me' })
  await save({ ...compatible, output: 'compatible', outputModel: 'tts-test', outputVoice: 'sample' })
  await command('speak', { text: 'Read me' })
  const [asr, deepseek, tts] = http.mock.calls.map(c => c.arguments)
  assert.equal(asr[0], 'https://audio.example/v1/audio/transcriptions')
  assert.equal(asr[1].headers.authorization, 'Bearer two')
  const form = await new Response(asr[1].body, { headers: asr[1].headers }).formData()
  assert.equal(form.get('model'), 'transcribe-test')
  assert.equal(deepseek[1].headers.authorization, 'Bearer one')
  assert.equal(tts[0], 'https://audio.example/v1/audio/speech')
  assert.equal(tts[1].headers.authorization, 'Bearer two')
  assert.deepEqual(JSON.parse(tts[1].body), { input: 'Read me', model: 'tts-test', voice: 'sample', response_format: 'pcm' })
})

test('no retries, credential echo, giant transcripts, or playback of error bodies', async t => {
  const { save, command, frames } = await setup(t)
  await save({}, { deepseek: 'hidden' })
  const responses = [new Response('hidden', { status: 401 }), Response.json({ text: 'x'.repeat(65536) }), Response.json({ error: 'hidden' })]
  const http = t.mock.method(globalThis, 'fetch', async () => responses.shift())
  await assert.rejects(command('transcribe', { audio }), { message: '请在「设置 → 通用 → 语音」检查 API Key。' })
  await assert.rejects(command('transcribe', { audio }), /过大/)
  await assert.rejects(command('speak', { text: 'Hello' }), /PCM/)
  assert.equal(http.mock.callCount(), 3)
  assert.deepEqual(frames, [])
})

test('cancellation stops only the matching request', async t => {
  const { save, command } = await setup(t)
  await save({}, { deepseek: 'fake-key' })
  let request
  t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
    request = signal
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  })
  const pending = command('transcribe', { audio })
  await command('cancel', { id: 'previous' })
  assert.equal(request.aborted, false)
  await command('cancel')
  assert.equal(request.aborted, true)
  await pending
})

test('readable Markdown is segmented without links, code blocks, tables or split surrogate pairs', () => {
  const plain = speechText('# 标题\n\n[保留](https://example.org) **正文** \u0060npm\u0060\n\n~~~\nsecret\n~~~\n\n| 列 |\n|---|\n|值|')
  assert.equal(plain, '标题\n保留 正文 npm')
  const text = '读。'.repeat(60) + 'Hello🌍World'.repeat(400)
  const segments = segmentSpeech(text, { maxCharacters: 100, targetMs: 30000 }).map(r => text.slice(r.start, r.end))
  assert.ok(segments.length > 1 && segments.every(s => s.length <= 100 && s.isWellFormed()))
  assert.equal(segments.join(''), text)
})
