import { launch, waitForPhase } from './desktop-fixture.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const dir = mkdtempSync(join(tmpdir(), 'abf-roundtrip-'))
let app = await launch(dir)
let page = await app.firstWindow()
const errors = []
const monitor = async () => {
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(10000)
  await page.locator('.newChat').waitFor()
}
const snap = async name => {
  if (process.env.ABF_UI_DIR) await page.screenshot({ path: join(process.env.ABF_UI_DIR, name + '.png') })
}
const call = (op, d) => page.evaluate(([op,d]) => window.relay.call(op,d), [op,d])
const button = name => page.getByRole('button', { name, exact: true })
async function form(name) {
  const panel = page.getByLabel('Agent 提问', { exact: true })
  await panel.waitFor()
  await panel.getByText('提交回答').click()
  await panel.getByRole('alert').waitFor()
  await panel.getByLabel('网格', { exact: true }).check()
  await panel.getByLabel('Android', { exact: true }).check()
  await panel.getByLabel('每页条数').fill('20')
  await panel.getByLabel('启用动画').selectOption('false')
  await panel.getByLabel('备注').fill('先预览')
  await panel.getByLabel('网格', { exact: true }).scrollIntoViewIfNeeded()
  await snap(name)
  await panel.getByText('提交回答').click()
  await panel.waitFor({ state: 'hidden' })
  await page.getByText('form-response', { exact: false }).first().waitFor()
}
try {
  await monitor()
  const task = await call('chat', { agent: 'codex', text: 'question-test' })
  const activeTask = async () => (await call('state')).tasks.find(t => t.id === task)
  await page.locator('.sidebarSession').getByText('question-test').click()
  const input = page.locator('.composer textarea')
  await page.getByLabel('Agent 提问', { exact: true }).waitFor()
  await input.fill('只保留草稿')
  await input.press('Enter')
  await input.press('Meta+Enter')
  assert.ok(await page.locator('.composer .send').isDisabled())
  assert.equal((await activeTask()).messages.length, 1)
  assert.equal(await input.inputValue(), '只保留草稿')
  await form('acp-question')
  console.log('Local structured ACP form passed')
  const composer = page.locator('.composer textarea')
  await composer.fill('activity-test')
  await composer.press('Enter')
  await page.locator('.turnWork:not([open]) > summary').click()
  await page.getByText('上下文已压缩', { exact: true }).click()
  await page.getByText('已检查样式。', { exact: true }).waitFor()
  await page.getByText('本轮已使用缓存', { exact: true }).waitFor()
  await button('查看本轮测试报告').click()
  assert.equal((await composer.inputValue()).trim(), '查看本轮测试报告')
  assert.equal((await activeTask()).messages.at(-1).text, 'activity recorded')
  await snap('activity')
  console.log('Session compaction, live notices and draft-only suggestions passed')
  for (let n = 1; n <= 2; n++) {
    await composer.fill('rewind-test ' + n)
    await composer.press('Enter')
    await page.locator('.messages article', { hasText: 'answered-' + n }).waitFor()
  }
  await composer.fill('保留原草稿')
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }) })
  await button('回退到此轮之前').click()
  await button('回退到此轮之前').waitFor()
  assert.equal((await activeTask()).messages.at(-1).text, 'answered-2')
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }) })
  await button('回退到此轮之前').click()
  await page.locator('.rewindRecord summary').click()
  await page.locator('.rewindPage', { hasText: 'answered-2' }).waitFor()
  assert.equal(await composer.inputValue(), '保留原草稿')
  assert.ok(!(await activeTask()).messages.some(m => m.text === 'answered-2'))
  await snap('rewind')
  // Exercise a dev server that ignores a graceful stop. Bound its life even if the test fails.
  const { cwd } = await activeTask()
  assert.ok(cwd.startsWith(dir + '/'))
  mkdirSync(join(cwd, 'node_modules/.bin'), { recursive: true })
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }))
  writeFileSync(join(cwd, 'node_modules/.bin/vite'), `#!/usr/bin/env node
process.on('SIGTERM', () => {})
setTimeout(() => process.exit(), 15000)
require('node:http').createServer((req, res) => res.end('alive')).listen(Number(process.argv.at(-1)), '127.0.0.1')
`, { mode: 0o755 })
  let server = await call('devserver', { id: task, action: 'start', script: 'dev', command: 'vite' })
  for (let i = 0; server.starting && i < 100; i++) {
    await delay(50)
    server = await call('devserver', { id: task, action: 'state' })
  }
  assert.ok(server.url, server.error)
  assert.equal(await (await fetch(server.url)).text(), 'alive')
  await composer.fill('hold-test')
  await composer.press('Enter')
  await waitForPhase(page, 'running')
  const closed = app.waitForEvent('close', { timeout: 10000 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await closed
  await assert.rejects(fetch(server.url))
  app = await launch(dir)
  page = await app.firstWindow()
  await monitor()
  const paused = await activeTask()
  assert.equal(paused.phase, 'paused')
  assert.equal(paused.messages.filter(m => m.text === 'hold-test').length, 1)
  assert.deepEqual(paused.questions, [])
  await page.locator('.sidebarSession').getByText('question-test').click()
  await page.locator('.messages').getByText('hold-test').waitFor()
  assert.deepEqual(errors, [])
  console.log('Closing the window stops the server, quits the app and preserves history without replaying instructions')
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
