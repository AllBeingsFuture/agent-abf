import { workspaceView } from './workspace-view.mjs'
// Exercise local tasks, device preview and session recovery in an isolated profile.
import { git } from '../build/git.js'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { _electron } from 'playwright-core'


const root = mkdtempSync(join(tmpdir(), 'abf-roundtrip-'))
const data = join(root, 'profile')
mkdirSync(data)
const repo = join(root, '移动商城')
mkdirSync(repo)
await git(repo, 'init', '-qb', 'main')
await git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false',
  'commit', '--allow-empty', '-qm', 'init')
const localTrace = join(root, 'local.ndjson')
const device = join(root, 'platform-tools')
mkdirSync(device)
writeFileSync(join(device, 'adb'), [
  '#!/usr/bin/env node', "const args = process.argv.slice(2).join(' ')",
  "if (args==='devices -l') console.log('List of devices attached\\nemulator-5554 device model:Pixel_7\\nrealphone device model:Private')",
  "else if (args==='-s emulator-5554 exec-out screencap -p') process.stdout.write(require('node:fs').readFileSync(" + JSON.stringify(join(root,'shot.png')) + '))',
  'else process.exit(1)',
].join('\n'), { mode: 0o755 })
const errors = []
let app, page
const launch = async () => {
  app = await _electron.launch({
    executablePath: process.argv[2] || resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: process.argv[2] ? ['--user-data-dir=' + data] : ['.'],
    env: { ...process.env, RELAY_DATA: data, ANDROID_HOME: root },
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  page.on('pageerror', e => errors.push(e.message))
  await page.locator('.heading').waitFor()
  await app.evaluate(({ dialog }, repo) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] })
    dialog.showMessageBox = async () => ({ response: 1 })
  }, repo)
}
const snap = async name => {
  if (process.env.ABF_UI_DIR) await page.screenshot({ path: join(process.env.ABF_UI_DIR, name + '.png'), scale: 'css' })
}
const call = (op, d) => page.evaluate(([op,d]) => window.relay.call(op,d), [op,d])
const button = name => page.getByRole('button', { name, exact: true })
const nav = name => page.locator('.sidebar nav').getByText(name, { exact: true }).click()
const tab = name => workspaceView(page, name)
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
async function screenshotFixture() {
  const encoded = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 390; canvas.height = 820
    const c = canvas.getContext('2d')
    c.fillStyle = '#fafafc'; c.fillRect(0,0,390,820)
    c.fillStyle = '#11273f'; c.font = 'bold 16px system-ui'; c.fillText('09:42', 28, 32)
    c.font = 'bold 32px system-ui'; c.fillText('购物车', 26, 104)
    c.fillStyle = '#5262ce'; c.fillRect(20, 725,350,62)
    c.fillStyle = '#fff'; c.font = 'bold 23px system-ui'; c.fillText('确认订单', 150,766)
    for (let i=0; i<3; i++) {
      c.fillStyle = ['#e7e7fe','#d6ede8','#f5e4d9'][i]; c.fillRect(22, 151+i*116,90,90)
      c.fillStyle = '#303a48'; c.font = 'bold 21px system-ui'; c.fillText(['小号手袋','桌面收纳盒','帆布袋'][i], 136,186+i*116)
      c.font = '18px system-ui'; c.fillText('× ' + (i+1), 136,217+i*116)
    }
    return canvas.toDataURL('image/png').split(',')[1]
  })
  writeFileSync(join(root, 'shot.png'), Buffer.from(encoded,'base64'))
}
try {
  await launch()
  await call('adapter', { name: '本地测试助手', exe: process.execPath, args: [resolve('tests/fake.mjs'), '--record', localTrace] })
  await nav('打开项目')
  await page.locator('.projectName').first().waitFor()
  await page.locator('.projectName').first().click()
  await page.locator('header .primary').click()
  await button('单 Agent 执行').click()
  await page.locator('.prompt').fill('检查购物车布局')
  await page.locator('.roleGrid select').first().selectOption({ label: '本地测试助手' })
  await page.locator('.taskFooter .primary').click()
  await page.locator('.messages article', { hasText: 'local result' }).waitFor()
  const state = await call('state')
  await screenshotFixture()
  await tab('设备')
  await button('查找 Android').click()
  await button('连续预览').click()
  await page.waitForFunction(() => document.querySelector('.deviceStage img')?.naturalWidth === 390)
  assert.equal(await page.locator('.devicePreview option').count(), 1)
  await button('暂停').click()
  await snap('device')
  await button('框选').click()
  const canvas = page.getByLabel('拖动框选截图')
  await canvas.waitFor()
  const rect = await canvas.boundingBox()
  await page.mouse.move(rect.x + rect.width * .29, rect.y + rect.height * .17)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * .74, rect.y + rect.height * .31, { steps: 4 })
  await page.mouse.up()
  await snap('device-mark')
  await button('添加到对话').click()
  await page.locator('.draftThumb').waitFor()
  assert.match(await page.locator('.composer textarea').inputValue(), /Pixel 7/)
  assert.equal((await call('state')).tasks[0].messages.filter(m => m.role === 'user').length, 1)
  console.log('Local task and device annotation passed')

  await nav('设置')
  await button('通用').click()
  const keep = page.getByLabel('退出应用后继续执行已接收的 ACP 任务')
  await keep.click()
  await page.getByText('按 ⌘ Q 退出后', { exact: false }).waitFor()
  assert.ok(await keep.isChecked())
  await keep.scrollIntoViewIfNeeded()
  await snap('retention')
  const task = await call('chat', { agent: state.agents.at(-1).id, text: 'permission-test' })
  const activeTask = async () => (await call('state')).tasks.find(t => t.id === task)
  let before = await activeTask()
  for (let attempt = 0; attempt < 150 && !before?.approvals.length; attempt++) {
    await wait(50)
    before = await activeTask()
  }
  assert.equal(before.phase, 'waiting')
  assert.equal(before.approvals.length, 1)
  await app.close()
  await wait(200)
  await launch()
  const after = await activeTask()
  assert.equal(after.phase, 'waiting')
  assert.deepEqual(after.approvals, before.approvals)
  await nav('全部会话')
  await page.locator('.sessions').getByText('permission-test', { exact: true }).first().click()
  await page.locator('.permission').getByText('Allow', { exact: true }).click()
  await page.locator('.messages article', { hasText: 'yes' }).waitFor()
  const prompts = readFileSync(localTrace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(prompts.filter(m => m.method === 'session/prompt').length, 2)
  assert.ok(!prompts.some(m => m.method === 'session/load'))
  await page.locator('.composer textarea').fill('question-test')
  await page.locator('.composer textarea').press('Enter')
  await form('acp-question')
  console.log('Local structured ACP form passed')
  const composer = page.locator('.composer textarea')
  await composer.fill('activity-test')
  await composer.press('Enter')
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
  console.log('Confirmed ACP rewind keeps prior records separate and leaves the unsent draft intact')
  await call('resident', { action: 'keep', enabled: false })
  assert.deepEqual(errors, [])
  console.log('Actual desktop exit/relaunch reattached the live approval without resubmitting a turn')
} catch (e) {
  if (page && !page.isClosed()) {
    await snap('failure')
    console.error((await page.locator('body').innerText()).slice(-1300), errors)
  }
  throw e
} finally {
  if (page && !page.isClosed()) await call('resident', { action: 'keep', enabled: false }).catch(() => {})
  await app?.close().catch(() => {})
  rmSync(root, { recursive: true, force: true })
}
