import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { launch } from './desktop-fixture.mjs'

const dir = mkdtempSync(resolve('build/speech-smoke-'))
const app = await launch(dir)
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(6500)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await app.evaluate(() => {
    globalThis.calls = []
    globalThis.fetch = async (url, options) => {
      globalThis.calls.push(url)
      if (url.endsWith('/asr')) {
        if (!Buffer.from(options.body).includes('RIFF')) throw Error('Missing recording')
        return Response.json({ text: '听写结果' })
      }
      return new Response(new Uint8Array(48000), { headers: { 'Content-Type': 'audio/pcm' } })
    }
  })
  await page.evaluate(() => {
    // Exercise real MediaRecorder, decoding and playback with synthetic input and silent output.
    window.tracks = []
    window.samples = 0
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext()
      const source = audio.createOscillator()
      const destination = audio.createMediaStreamDestination()
      source.connect(destination)
      source.start()
      window.tracks.push(...destination.stream.getTracks())
      return destination.stream
    }
    const create = AudioContext.prototype.createBuffer
    AudioContext.prototype.createBuffer = function (...args) {
      window.samples += args[1]
      return create.apply(this, args)
    }
  })
  const button = name => page.getByRole('button', { name, exact: true })
  const preferences = async () => {
    await button('设置').click()
    await button('通用').click()
  }
  const calls = () => app.evaluate(() => globalThis.calls)
  const key = page.getByLabel('DeepSeek API Key', { exact: true })
  await button('语音输入').click()
  await page.locator('.toast').filter({ hasText: '请先在「设置 → 通用 → 语音」中填写语音转文字的 API Key。' }).click()
  assert.equal(await page.evaluate(() => window.tracks.length), 0)
  await preferences()
  await key.fill('fake-api-key')
  assert.equal(await key.getAttribute('type'), 'password')
  await button('保存语音设置').click()
  await button('删除密钥').waitFor()
  assert.equal(await key.inputValue(), '')
  await button('返回应用').click()
  await preferences()
  await button('删除密钥').waitFor()
  assert.equal(await key.inputValue(), '')
  assert.doesNotMatch(JSON.stringify(await page.evaluate(() => window.relay.call('speech', { action: 'status' }))), /fake-api-key/)
  await page.getByLabel('文字转语音', { exact: true }).selectOption('compatible')
  await page.getByLabel('兼容服务地址', { exact: false }).fill('https://voice.example/v1')
  await page.getByLabel('合成模型', { exact: true }).fill('test-voice')
  const other = page.getByLabel('OpenAI 兼容服务 API Key', { exact: true })
  await other.fill('fake-compatible-key')
  assert.equal(await other.getAttribute('type'), 'password')
  await button('保存语音设置').click()
  await page.getByText('已保存', { exact: true }).waitFor()
  assert.equal(await other.inputValue(), '')
  await button('返回应用').click()
  const draft = page.locator('.composer textarea')
  await draft.fill('前替换后')
  await draft.evaluate(el => el.setSelectionRange(1, 3))
  await button('语音输入').click()
  await button('结束录音并转写').waitFor()
  await page.keyboard.press('Escape')
  await button('语音输入').waitFor()
  assert.deepEqual(await calls(), [])
  assert.equal(await page.evaluate(() => window.tracks[0].readyState), 'ended')
  async function dictate() {
    await button('语音输入').click()
    await button('结束录音并转写').waitFor()
    await page.waitForTimeout(400)
    assert.equal(await page.getByTitle('发送', { exact: true }).isDisabled(), true)
    await button('结束录音并转写').click()
  }
  await dictate()
  await button('语音输入').waitFor()
  assert.equal(await draft.inputValue(), '前听写结果后')
  assert.deepEqual(await calls(), ['https://api.deepseek.com/v1/tools/asr'])
  assert.equal(await page.evaluate(async () => (await window.relay.call('state')).tasks.length), 0)
  await page.getByTitle('发送', { exact: true }).click()
  await page.locator('.modelTrigger').waitFor()
  assert.equal(await page.locator('.addTool').count(), 1)
  const picker = await page.locator('.modelTrigger').boundingBox()
  const send = await page.locator('.composer .send').boundingBox()
  assert.ok(send.x >= picker.x + picker.width && send.x - picker.x - picker.width <= 12)
  await button('朗读回复').click()
  await page.waitForFunction(() => window.samples === 24000)
  assert.equal((await calls()).at(-1), 'https://voice.example/v1/audio/speech')
  await button('停止朗读').click()
  await button('朗读回复').waitFor()
  await dictate()
  await button('语音输入').waitFor()
  assert.equal(await draft.inputValue(), '听写结果')
  await button('语音输入').click()
  await button('结束录音并转写').waitFor()
  await draft.fill('正在编辑')
  await page.waitForTimeout(400)
  await button('结束录音并转写').click()
  await button('插入听写').waitFor()
  assert.equal(await draft.inputValue(), '正在编辑')
  await button('插入听写').click()
  assert.equal(await draft.inputValue(), '正在编辑听写结果')
  assert.equal(await page.evaluate(() => window.tracks.every(track => track.readyState === 'ended')), true)
  await preferences()
  await button('删除密钥').first().click()
  await page.getByLabel('兼容服务地址', { exact: false }).fill('https://another.example/v1')
  await button('保存语音设置').click()
  await page.getByText('已保存', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(async () => (await window.relay.call('speech', { action: 'status' })).configured),
    { deepseek: false, compatible: false })
  assert.deepEqual(errors, [])
  console.log('Speech settings, recording, cancellation, draft insertion and playback passed')
} catch (error) {
  console.error(await (await app.firstWindow()).locator('body').innerText())
  throw error
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
