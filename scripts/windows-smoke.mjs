import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launch, waitForPhase } from './desktop-fixture.mjs'
import { workspaceView } from './workspace-view.mjs'

if (process.platform !== 'win32') {
  console.log('Windows desktop smoke checks run on Windows only.')
  process.exit(0)
}

const dir = mkdtempSync(join(tmpdir(), 'abf-windows-ui-'))
for (const name of ['Roaming', 'Local']) mkdirSync(join(dir, name))
const report = { checks: [], errors: [] }
let app
let passed = false
try {
  app = await launch(dir, {
    USERPROFILE: dir, HOME: dir, APPDATA: join(dir, 'Roaming'), LOCALAPPDATA: join(dir, 'Local'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, '.gitconfig'),
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(12000)
  page.on('pageerror', error => report.errors.push(error.message))
  const call = (op, data) => page.evaluate(([op, data]) => window.relay.call(op, data), [op, data])
  const snap = async name => {
    if (!process.env.ABF_UI_DIR) return
    mkdirSync(process.env.ABF_UI_DIR, { recursive: true })
    await page.screenshot({ path: join(process.env.ABF_UI_DIR, name + '.png'), animations: 'disabled' })
  }
  await page.locator('.newChat').waitFor()
  assert.equal(await page.evaluate(() => window.relay.platform), 'win32')
  report.window = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    return { size: win.getSize(), menu: win.isMenuBarVisible(), minimizable: win.isMinimizable(), maximizable: win.isMaximizable() }
  })
  assert.deepEqual(report.window, { size: [1180, 780], menu: false, minimizable: true, maximizable: true })
  report.controls = await page.evaluate(() => {
    const overlay = navigator.windowControlsOverlay
    return { visible: overlay?.visible, width: overlay?.getTitlebarAreaRect().width, height: overlay?.getTitlebarAreaRect().height }
  })
  assert.equal(report.controls.visible, true)
  assert.ok(report.controls.width > 0 && report.controls.width < 1180)
  assert.equal(report.controls.height, 40)
  report.checks.push('Native Windows controls and hidden menu')
  await snap('home-light')

  await page.getByRole('button', { name: '设置', exact: true }).click()
  await app.evaluate(({ BrowserWindow, shell }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const original = win.setTitleBarOverlay.bind(win)
    win.setTitleBarOverlay = options => { globalThis.lastOverlay = options; original(options) }
    shell.openExternal = async url => { globalThis.openedSettings = url }
  })
  await page.getByLabel('外观', { exact: true }).selectOption('dark')
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await snap('settings-dark')
  assert.equal(await app.evaluate(() => globalThis.lastOverlay.symbolColor), '#e8e8ed')
  await page.getByRole('button', { name: '打开系统通知设置' }).click()
  assert.equal(await app.evaluate(() => globalThis.openedSettings), 'ms-settings:notifications')
  await assert.rejects(call('windowTheme', { theme: 'invalid' }), /无效的窗口主题/)
  const toggle = page.getByRole('switch', { name: '任务完成通知', exact: true })
  await toggle.check()
  assert.equal((await call('state')).notifications.enabled, true)
  await toggle.uncheck()
  await page.getByLabel('外观', { exact: true }).selectOption('light')
  await snap('settings-light')
  assert.equal(await app.evaluate(() => globalThis.lastOverlay.symbolColor), '#24252a')
  report.checks.push('Theme synchronization, Windows notification settings and switch persistence')

  for (const size of [[1030, 650], [1440, 900]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), size)
    await page.waitForFunction(width => innerWidth === width, size[0])
    const geometry = await page.locator('.settingsView aside').evaluate(el => ({ height: el.clientHeight, content: el.scrollHeight }))
    assert.ok(geometry.content <= geometry.height + 1, 'Settings categories should fit without scrolling at ' + size)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  }
  await app.evaluate(({ BrowserWindow }) => new Promise(resolve => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win.isMaximized()) return resolve()
    win.once('maximize', resolve)
    win.maximize()
  }))
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight), false)
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.unmaximize()
    win.setSize(1180, 780)
  })
  await page.waitForFunction(() => innerWidth === 1180)
  await page.getByLabel('搜索设置').fill('语音')
  assert.equal(await page.locator('.settingsView nav button').count(), 1)
  await page.getByLabel('搜索设置').press('Enter')
  await page.locator('.settingsView h1', { hasText: '语音' }).waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.locator('.newChat').waitFor()
  report.checks.push('Minimum-size layout, maximize/restore and keyboard settings navigation')

  const repo = join(dir, 'sample')
  mkdirSync(repo)
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' })
  git('init', '-qb', 'main')
  writeFileSync(join(repo, '.gitattributes'), 'example.txt -text\n')
  writeFileSync(join(repo, 'example.txt'), 'Original Windows text\r\n')
  git('add', '.gitattributes', 'example.txt')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'initial')
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, repo)
  const project = await call('add')
  const taskId = await call('create', { project, agent: 'codex', title: 'Windows UI verification', text: 'offline UI verification' })
  await waitForPhase(page)
  await page.locator('.projectName').getByText('sample', { exact: true }).click()
  await page.locator('.detailhead').waitFor()
  await workspaceView(page, '文件')
  await page.locator('.fileRow', { hasText: 'example.txt' }).click()
  const editor = page.locator('.workspaceFiles textarea')
  await editor.fill('Saved using Ctrl+S\n')
  await editor.press('Control+s')
  await page.getByText('UTF-8 · Ctrl+S 保存', { exact: true }).waitFor()
  const task = (await call('state')).tasks.find(t => t.id === taskId)
  assert.equal(readFileSync(join(task.cwd, 'example.txt'), 'utf8'), 'Saved using Ctrl+S\r\n')
  await page.getByTitle('在资源管理器中显示').waitFor()
  await snap('workspace-files')
  report.checks.push('Offline task, workspace file editing and actual Ctrl+S persistence')

  const ico = readFileSync('assets/abf.ico')
  assert.equal(ico.readUInt16LE(2), 1)
  assert.equal(ico.readUInt16LE(4), 7)
  report.iconSizes = []
  for (let index = 0; index < 7; index++) {
    const entry = 6 + index * 16
    const size = ico[entry] || 256
    const png = ico.subarray(ico.readUInt32LE(entry + 12), ico.readUInt32LE(entry + 12) + ico.readUInt32LE(entry + 8))
    assert.equal(png.readUInt32BE(16), size)
    assert.equal(png.readUInt32BE(20), size)
    report.iconSizes.push(size)
  }
  assert.deepEqual(report.iconSizes, [16, 24, 32, 48, 64, 128, 256])
  const largest = 6 + 6 * 16
  const iconPng = ico.subarray(ico.readUInt32LE(largest + 12), ico.readUInt32LE(largest + 12) + ico.readUInt32LE(largest + 8))
  const matches = await app.evaluate(({ nativeImage }, { path, encoded }) => {
    const png = nativeImage.createFromPath(path).resize({ width: 256, height: 256, quality: 'best' })
    const icon = nativeImage.createFromBuffer(Buffer.from(encoded, 'base64'))
    return !icon.isEmpty() && icon.toBitmap().equals(png.toBitmap())
  }, { path: resolve('public/abf.png'), encoded: iconPng.toString('base64') })
  assert.equal(matches, true, 'ICO artwork should match the in-app logo')
  report.checks.push('Multi-size ICO and artwork matching the in-app logo')
  assert.deepEqual(report.errors, [])
  passed = true
} finally {
  console.log(JSON.stringify({ ...report, passed }, null, 2))
  await app?.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
