import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Speech } from '../build/speech.js'
import { encodeWave } from '../src/speech/audio.ts'

const audio = encodeWave(new Float32Array([0, 0.3, -0.2]))
const key = 'magpie-test-secret'
const base = 'http://127.0.0.1:3425/v1'
const magpie = {
  input: 'magpie', output: 'magpie', magpieInputModel: 'asr/group',
  magpieOutputModel: 'tts/model', magpieOutputVoice: 'tide',
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-speech-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'speech.json')
  const channel = { id: 'magpie', name: 'Magpie', baseUrl: base, apiKey: key, validate: t.mock.fn(async () => {}) }
  const get = t.mock.fn(() => channel)
  const http = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected request') })
  const frames = []
  const speech = new Speech(dir, get)
  const command = (action, data) => speech.command({ action, id: 'test', ...data }, frame => frames.push(frame))
  const save = async patch => command('save', { settings: { ...await command('status'), ...patch } })
  return { dir, file, channel, get, http, frames, command, save, speech }
}

test('Magpie requires opt-in and explicit models, leaving legacy speech preferences intact', async t => {
  const { command, save, get, http, file } = setup(t)
  const initial = await command('status')
  assert.equal(initial.input, 'deepseek')
  assert.equal(initial.output, 'deepseek')
  const legacy = {
    input: 'compatible', output: 'deepseek', voice: 'tide', baseUrl: 'https://audio.example/v1',
    inputModel: 'manual-asr', outputModel: 'manual-tts', outputVoice: 'sample',
  }
  writeFileSync(file, JSON.stringify({ settings: legacy, compatible: 'manual-key', deepseek: 'deepseek-key' }))
  await assert.rejects(save({ input: 'magpie' }), /识别模型/)
  await assert.rejects(save({ output: 'magpie' }), /合成模型/)
  assert.equal(get.mock.callCount(), 0)
  const selected = await save(magpie)
  assert.equal(selected.configured.magpie, true)
  assert.ok(!JSON.stringify(selected).includes(key))
  assert.doesNotMatch(JSON.stringify(selected), /manual-key|deepseek-key/)
  const restored = await save({ input: 'compatible', output: 'deepseek' })
  for (const [name, value] of Object.entries(legacy)) assert.equal(restored[name], value)
  assert.equal(restored.magpieOutputVoice, 'tide')
  const stored = readFileSync(file, 'utf8')
  assert.ok(!stored.includes(key))
  assert.doesNotMatch(stored, /127\.0\.0\.1/)
  assert.equal(JSON.parse(stored).compatible, 'manual-key')
  assert.equal(JSON.parse(stored).deepseek, 'deepseek-key')
  assert.equal(http.mock.callCount(), 0)
})

test('validated catalog exposes only unique Magpie speech and transcription ids', async t => {
  const { command, channel, http } = setup(t)
  let validated = false
  channel.validate = async () => { validated = true }
  http.mock.mockImplementation(async () => {
    assert.ok(validated)
    return Response.json({ data: [null, { id: 'chat', kind: 'chat' }, { id: 'unknown' },
      { id: 'asr/group', kind: 'transcription', name: key }, { id: 'asr/group', kind: 'transcription' },
      { id: 'tts/model', kind: 'speech' }, { id: key, kind: 'speech' }, { id: 'bad\nmodel', kind: 'speech' }] })
  })
  assert.deepEqual(await command('magpieModels'), { transcription: ['asr/group'], speech: ['tts/model'] })
  const [url, init] = http.mock.calls[0].arguments
  assert.equal(url, base + '/models?kind=transcription,speech')
  assert.equal(init.redirect, 'error')
  assert.equal(init.headers.authorization, 'Bearer ' + key)
})

test('Magpie and manual speech route independently and use current credentials, models and voices', async t => {
  const { channel, command, save, http, frames } = setup(t)
  await command('save', { compatible: 'manual-key', settings: { ...await command('status'), ...magpie,
    output: 'compatible', baseUrl: 'https://audio.example/v1', inputModel: 'manual-asr', outputModel: 'manual-tts', outputVoice: 'sample' } })
  http.mock.mockImplementation(async url => url.endsWith('/transcriptions') ? Response.json({ text: ' words ' })
    : new Response(new Uint8Array([1, 2]), { headers: { 'content-type': 'audio/pcm' } }))
  assert.equal(await command('transcribe', { audio }), 'words')
  await command('speak', { text: 'One' })
  await save({ input: 'compatible', output: 'magpie' })
  channel.apiKey = 'rotated'
  await command('transcribe', { audio })
  await command('speak', { text: 'Two' })
  const requests = http.mock.calls.map(c => c.arguments)
  assert.equal(channel.validate.mock.callCount(), 2)
  assert.deepEqual(requests.map(([url, init]) => [url, init.headers.authorization, init.redirect]), [
    [base + '/audio/transcriptions', 'Bearer ' + key, 'error'],
    ['https://audio.example/v1/audio/speech', 'Bearer manual-key', 'error'],
    ['https://audio.example/v1/audio/transcriptions', 'Bearer manual-key', 'error'],
    [base + '/audio/speech', 'Bearer rotated', 'error'],
  ])
  for (const [index, model] of [[0, 'asr/group'], [2, 'manual-asr']]) {
    const { body, headers } = requests[index][1]
    const form = await new Response(body, { headers }).formData()
    assert.equal(form.get('model'), model)
    assert.deepEqual(new Uint8Array(await form.get('file').arrayBuffer()), audio)
  }
  assert.deepEqual(JSON.parse(requests[1][1].body), { input: 'One', model: 'manual-tts', voice: 'sample', response_format: 'pcm' })
  assert.deepEqual(JSON.parse(requests[3][1].body), { input: 'Two', model: 'tts/model', voice: 'tide', response_format: 'pcm' })
  assert.deepEqual(frames, [new Uint8Array([1, 2]), new Uint8Array([1, 2])])
})

test('unavailable or unverified Magpie never falls back, including before dictation', async t => {
  const { command, get, channel, http, dir } = setup(t)
  await command('save', { compatible: 'manual-key', deepseek: 'deepseek-key', settings: { ...await command('status'), ...magpie } })
  const offline = new Speech(dir)
  assert.equal((await offline.command({ action: 'status' })).configured.magpie, false)
  await assert.rejects(offline.command({ action: 'transcribe', id: 'a', audio }), /Magpie.*不会自动切换/)
  channel.validate = async () => { throw Error(key) }
  for (const [action, data] of [['status', { checkInput: true }], ['magpieModels'], ['transcribe', { audio }], ['speak', { text: 'x' }]]) {
    await assert.rejects(command(action, data), error => /Magpie.*不会自动切换/.test(error.message) && !error.message.includes(key))
  }
  get.mock.mockImplementation(() => ({ ...channel, validate: undefined }))
  await assert.rejects(command('magpieModels'), /Magpie.*不会自动切换/)
  get.mock.mockImplementation(() => ({ ...channel, baseUrl: 'https://audio.example/v1' }))
  await assert.rejects(command('magpieModels'), /Magpie.*不会自动切换/)
  assert.equal(http.mock.callCount(), 0)
})

test('Magpie failures, transcripts and mislabeled audio do not leak the gateway key', async t => {
  const { command, save, http, frames } = setup(t)
  await save(magpie)
  const badAudio = new Response(new ReadableStream({ start(controller) {
    controller.enqueue(Buffer.concat([Buffer.alloc(9598), Buffer.from(key.slice(0, 2))]))
    controller.enqueue(Buffer.from(key.slice(2)))
    controller.close()
  } }), { headers: { 'content-type': 'audio/pcm' } })
  const replies = [new Response(key, { status: 500 }), Response.json({ text: key }), new Response(key, { status: 401 }), badAudio]
  http.mock.mockImplementation(async () => replies.shift())
  await assert.rejects(command('magpieModels'), /无法读取 Magpie/)
  await assert.rejects(command('transcribe', { audio }), /格式无效/)
  await assert.rejects(command('speak', { text: 'x' }), /Magpie 网关拒绝访问/)
  await assert.rejects(command('speak', { text: 'x' }), /音频格式无效/)
  assert.deepEqual(frames, [])
  assert.equal(http.mock.callCount(), 4)
})

test('cancelling during Magpie validation prevents upload', async t => {
  const { command, save, channel, http, speech } = setup(t)
  await save(magpie)
  const pending = Promise.withResolvers()
  channel.validate = () => pending.promise
  const request = command('transcribe', { audio })
  assert.equal(speech.magpieInUse, true)
  await command('cancel')
  assert.equal(speech.magpieInUse, false)
  pending.resolve()
  await request
  assert.equal(http.mock.callCount(), 0)
})
