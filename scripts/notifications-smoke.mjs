import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { launch, waitForPhase } from './desktop-fixture.mjs'

const dir = mkdtempSync(resolve('build/notifications-'))
const project = resolve(dir, 'sample')
mkdirSync(project)
const app = await launch(dir, { GIT_CEILING_DIRECTORIES: dir }, [], { notifications: true })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(6000)
  await page.locator('.newChat').waitFor()
  // Keep system settings and speakers untouched while exercising the real IPC and engine.
  await app.evaluate(({ Notification, shell }) => {
    globalThis.alerts = { banners: [], sounds: [], beeps: 0, links: [] }
    globalThis.delivery = 'failed'
    Notification.isSupported = () => globalThis.delivery !== 'unsupported'
    Notification.prototype.show = function () {
      alerts.banners.push([this.title, this.body, this.silent])
      this.emit(globalThis.delivery, {}, 'UNErrorDomain 1')
    }
    const processes = process.getBuiltinModule('child_process')
    const exec = processes.execFile
    processes.execFile = (file, ...args) => {
      if (file !== '/usr/bin/afplay') return exec(file, ...args)
      alerts.sounds.push(args[0])
      args.at(-1)(globalThis.audioError)
    }
    shell.beep = () => { alerts.beeps++ }
    shell.openExternal = async url => { alerts.links.push(url) }
  })
  const alerts = () => app.evaluate(() => globalThis.alerts)
  const button = name => page.getByRole('button', { name, exact: true })
  const chat = async text => {
    await page.evaluate(text => window.relay.call('chat', { agent: 'codex', text }), text)
    await waitForPhase(page)
  }
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, project)
  await page.evaluate(async () => {
    const project = await window.relay.call('add')
    await window.relay.call('create', { agent: 'codex', project, text: '你好', auto: true })
  })
  await waitForPhase(page)
  await page.getByText('任务已完成 · 你好', { exact: true }).waitFor()
  assert.deepEqual((await alerts()).banners, [['任务已完成', '你好', true]])
  assert.deepEqual((await alerts()).sounds, [['/System/Library/Sounds/Glass.aiff']])
  await button('设置').click()
  await button('测试通知').click()
  await page.getByText('未能确认系统通知', { exact: false }).waitFor()
  assert.equal((await alerts()).sounds.length, 2)
  await button('打开系统通知设置').click()
  assert.deepEqual((await alerts()).links, ['x-apple.systempreferences:com.apple.Notifications-Settings.extension'])

  await app.evaluate(() => { globalThis.delivery = 'show' })
  await page.getByLabel('通知提示音').uncheck()
  await button('测试通知').click()
  await page.getByText('macOS 已接收测试通知', { exact: false }).waitFor()
  await chat('静音')
  await page.getByText('任务已完成 · 静音', { exact: true }).waitFor()
  const silent = await alerts()
  assert.equal(silent.banners.length, 4)
  assert.deepEqual(silent.banners.at(-1), ['任务已完成', '静音', true])
  assert.equal(silent.sounds.length, 2)
  assert.equal(silent.beeps, 0)

  await page.getByLabel('任务完成通知').uncheck()
  assert.ok(await button('测试通知').isDisabled())
  await assert.rejects(page.evaluate(() => window.relay.call('testNotification')), /请先开启/)
  await chat('关闭')
  assert.deepEqual(await alerts(), silent)
  assert.equal(await page.getByText('任务已完成 · 关闭', { exact: true }).count(), 0)
  await page.getByLabel('任务完成通知').check()
  await page.getByLabel('通知提示音').check()
  await app.evaluate(({ app, BrowserWindow }) => {
    globalThis.delivery = 'unsupported'
    globalThis.audioError = Error('afplay')
    BrowserWindow.getAllWindows()[0].isFocused = () => false
    app.dock.bounce = type => { alerts.bounce = type }
  })
  await chat('后备提示')
  await page.getByText('任务已完成 · 后备提示', { exact: true }).waitFor()
  assert.equal((await alerts()).beeps, 1)
  assert.equal((await alerts()).banners.length, 4)
  assert.equal((await alerts()).bounce, 'informational')
  console.log('Completion banners, sound, notification settings and fallbacks passed')
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
