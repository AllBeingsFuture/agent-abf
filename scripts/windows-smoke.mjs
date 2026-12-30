import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { cliPath, discover, macPath } from '../build/discovery.js'
import { windowSize } from '../build/windowSize.js'
import { checkWindowSize, launch, openProjectSession, waitForPhase } from './desktop-fixture.mjs'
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
  // Probe a real executable in a disposable PATH, never a user's tools or accounts.
  const bin = join(dir, '本地 工具')
  const gemini = join(bin, 'gemini.exe')
  mkdirSync(bin)
  copyFileSync(process.execPath, gemini)
  writeFileSync(join(bin, 'fx.exe'), '')
  const path = macPath(dir, { PATH: ['relative', process.cwd(), join(dir, 'node_modules', '.bin'), bin].join(';') })
  assert.deepEqual(path.split(';'), [bin, join(dir, '.local', 'bin')])
  assert.equal(cliPath('gemini', path, dir, {}), gemini)
  const found = await discover(path, dir, {})
  assert.deepEqual(found.map(tool => [tool.id, tool.version, tool.unverified]), [
    ['gemini', process.versions.node, undefined], ['fx', undefined, true],
  ])
  report.checks.push('Windows drive letters, Unicode executable paths and path-only CLI aliases')
  const scaleFactor = Number(process.env.ABF_WINDOWS_SCALE) || undefined
  app = await launch(dir, {
    USERPROFILE: dir, HOME: dir, APPDATA: join(dir, 'Roaming'), LOCALAPPDATA: join(dir, 'Local'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(dir, '.gitconfig'),
  }, [], { scaleFactor })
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
  report.window = await app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0]
    return { area: screen.getPrimaryDisplay().workAreaSize, size: win.getSize(), menu: win.isMenuBarVisible(), minimizable: win.isMinimizable(), maximizable: win.isMaximizable() }
  })
  const { area, size, menu, minimizable, maximizable } = report.window
  checkWindowSize(report.window)
  assert.ok(!menu && minimizable && maximizable)
  report.scale = await page.evaluate(() => devicePixelRatio)
  if (scaleFactor) assert.equal(report.scale, scaleFactor)
  report.controls = await page.evaluate(() => {
    const overlay = navigator.windowControlsOverlay
    return { visible: overlay?.visible, width: overlay?.getTitlebarAreaRect().width, height: overlay?.getTitlebarAreaRect().height }
  })
  assert.equal(report.controls.visible, true)
  assert.ok(report.controls.width > 0 && report.controls.width < size[0])
  assert.ok(Math.abs(report.controls.height - 40) <= 1)
  await app.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu()
    globalThis.menuShows = 0
    menu.on('menu-will-show', () => {
      globalThis.menuShows++
      setTimeout(() => menu.closePopup(), 100)
    })
  })
  const menuShows = () => app.evaluate(() => globalThis.menuShows)
  await page.keyboard.press('Alt+x')
  await page.keyboard.press('Control+Alt')
  assert.equal(await menuShows(), 0)
  await page.keyboard.press('Alt')
  await page.waitForTimeout(250)
  assert.equal(await menuShows(), 1, 'Alt alone should open the native application menu')
  await page.getByRole('button', { name: '应用菜单' }).click()
  await page.waitForTimeout(250)
  assert.equal(await menuShows(), 2)
  report.checks.push('Native Windows controls, Alt and menu button; no menu on modified Alt')
  const add = page.getByRole('button', { name: '添加', exact: true })
  await add.press('Space')
  await page.locator('#composerTools:popover-open button:focus').waitFor()
  await page.keyboard.press('Alt')
  await page.keyboard.press('Escape')
  assert.equal(await menuShows(), 2, 'An open popover must not stack with the native Alt menu')
  assert.ok(await add.evaluate(el => el === document.activeElement))
  const openProject = page.getByRole('button', { name: '打开项目', exact: true })
  assert.equal(await openProject.innerText(), '')
  assert.equal(await openProject.locator('svg.lucide-plus').count(), 1)
  assert.equal(await page.locator('.newChat h1').innerText(), '今天想让我帮你完成什么？')
  assert.equal(await page.locator('.newChat > p').count(), 0)
  await snap('home-light')
  const assistant = page.getByRole('combobox', { name: '聊天助手' })
  async function checkAssistant(theme) {
    await assistant.press('Space')
    await page.locator('.newChat .aselect select:open').waitFor()
    const option = assistant.locator('option:checked')
    await option.waitFor()
    assert.equal(await assistant.evaluate(el => getComputedStyle(el).appearance), 'base-select')
    const color = await option.evaluate(el => getComputedStyle(el).backgroundColor)
    await snap('assistant-' + theme)
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Escape')
    assert.equal(await assistant.inputValue(), 'codex')
    assert.ok(await assistant.evaluate(el => el === document.activeElement && !el.matches(':open')))
    return color
  }
  const light = await checkAssistant('light')
  await assistant.press('Space')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.equal(await assistant.inputValue(), 'claude')
  await assistant.click()
  await assistant.locator('option[value=codex]').click()
  assert.equal(await assistant.inputValue(), 'codex')
  report.checks.push('Icon-only open project, chat greeting and native keyboard/pointer agent switching')

  await page.getByRole('button', { name: '设置', exact: true }).click()
  await app.evaluate(({ BrowserWindow, shell }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const original = win.setTitleBarOverlay.bind(win)
    win.setTitleBarOverlay = options => { globalThis.lastOverlay = options; original(options) }
    shell.openExternal = async url => { globalThis.openedSettings = url }
  })
  await page.getByLabel('外观').selectOption('dark')
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await snap('settings-dark')
  await page.keyboard.press('Escape')
  await page.locator('.newChat').waitFor()
  assert.notEqual(await checkAssistant('dark'), light)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  assert.equal(await app.evaluate(() => globalThis.lastOverlay.symbolColor), '#e8e8ed')
  await page.getByRole('button', { name: '打开系统通知设置' }).click()
  assert.equal(await app.evaluate(() => globalThis.openedSettings), 'ms-settings:notifications')
  await assert.rejects(call('windowTheme', { theme: 'invalid' }), /无效的窗口主题/)
  const toggle = page.getByRole('switch', { name: '任务完成通知', exact: true })
  assert.ok(await page.getByLabel('通知提示音').isDisabled())
  await toggle.check()
  assert.ok(await page.getByLabel('通知提示音').isEnabled())
  await snap('settings-notifications')
  assert.equal((await call('state')).notifications.enabled, true)
  await toggle.uncheck()
  await page.getByLabel('外观').selectOption('light')
  await snap('settings-light')
  assert.equal(await app.evaluate(() => globalThis.lastOverlay.symbolColor), '#24252a')
  report.checks.push('Theme synchronization, Windows notification settings and switch persistence')

  async function resize([width, height]) {
    const target = [Math.min(area.width, width), Math.min(area.height, height)]
    await app.evaluate(({ BrowserWindow }, dims) => BrowserWindow.getAllWindows()[0].setSize(...dims), target)
    await page.waitForFunction(([w, h]) => Math.abs(innerWidth - w) <= 4 && Math.abs(innerHeight - h) <= 4, target)
  }
  for (const dims of [[1030, 650], [1366, 728], [1440, 900]]) {
    await resize(dims)
    const geometry = await page.locator('.settingsView aside').evaluate(el => ({ height: el.clientHeight, content: el.scrollHeight }))
    if (area.height >= 650) assert.ok(geometry.content <= geometry.height + 1, 'Settings categories should fit at ' + dims)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
  }
  await app.evaluate(({ BrowserWindow }) => new Promise(resolve => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win.isMaximized()) return resolve()
    win.once('maximize', resolve)
    win.maximize()
  }))
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight > innerHeight), false)
  await app.evaluate(({ BrowserWindow }) => new Promise(resolve => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win.isMaximized()) return resolve()
    win.once('unmaximize', resolve)
    win.unmaximize()
  }))
  const small = { width: Math.floor(1366 / report.scale), height: Math.floor(728 / report.scale) }
  const compact = windowSize(small)
  assert.ok(compact.width <= small.width && compact.height <= small.height)
  assert.ok(compact.minWidth <= compact.width && compact.minHeight <= compact.height)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setMinimumSize(1, 1))
  await resize([compact.width, compact.height])
  await snap('settings-compact')
  if (compact.height >= 469) assert.ok(await page.locator('.settingsView aside').evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'Settings categories clipped at compact size')
  const searchTop = await page.getByLabel('搜索设置').evaluate(el => el.getBoundingClientRect().top)
  await page.locator('.settingsView nav button').last().scrollIntoViewIfNeeded()
  assert.equal(await page.getByLabel('搜索设置').evaluate(el => el.getBoundingClientRect().top), searchTop)
  const help = page.locator('.cliHelp summary')
  if (await help.count()) {
    await help.click()
    await page.getByText('gh auth login', { exact: true }).waitFor()
  }
  await page.getByRole('button', { name: '模型增强', exact: true }).click()
  assert.equal(await page.getByLabel('启用模型增强').isChecked(), false)
  assert.equal(await page.locator('.page .settingRow').count(), 2)
  await page.getByRole('button', { name: '上下文压缩', exact: true }).click()
  assert.ok(await page.getByLabel('默认压缩策略').isDisabled())
  await page.getByText('归档与回读').click()
  await page.getByText('完全访问模式下', { exact: false }).waitFor()
  assert.ok(await page.locator('.settingsView .page').evaluate(el => el.scrollWidth <= el.clientWidth))
  await resize(size)
  const normal = windowSize(area)
  await app.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setMinimumSize(bounds.minWidth, bounds.minHeight), normal)
  await page.getByLabel('搜索设置').fill('语音')
  assert.equal(await page.locator('.settingsView nav button').count(), 1)
  await page.getByLabel('搜索设置').dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: false })
  assert.equal(await page.locator('.settingsView h1').innerText(), '上下文压缩')
  await page.getByLabel('搜索设置').press('Enter')
  await page.locator('.settingsView h1', { hasText: '通用' }).waitFor()
  const speech = page.getByRole('region', { name: '语音', exact: true })
  await speech.getByRole('button', { name: '保存语音设置' }).waitFor()
  assert.equal(await page.locator('.settingsView nav button[aria-current]').innerText(), '通用')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.locator('.newChat').waitFor()
  report.checks.push('Minimum-size layout, maximize/restore and keyboard settings navigation')

  // Use pointer coordinates, not a DOM click(), to exercise the visible buttons.
  async function clickTool(button) {
    await button.waitFor()
    const box = await button.boundingBox()
    assert.ok(box && box.y >= report.controls.height, 'Image toolbar overlaps native window controls')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  await page.locator('.composer input[type=file]').setInputFiles(resolve('public/abf.png'))
  await page.getByLabel('编辑图片 1').click()
  const dialog = page.locator('.imageEditor[open]')
  await dialog.locator('.imageDone:enabled').waitFor()
  await snap('image-editor')
  const download = join(dir, 'edited.png')
  await app.evaluate(({ BrowserWindow }, path) => {
    BrowserWindow.getAllWindows()[0].webContents.session.once('will-download', (_, item) => {
      item.setSavePath(path)
      item.once('done', (_, status) => { globalThis.downloadStatus = status })
    })
  }, download)
  await clickTool(dialog.getByTitle('下载 PNG'))
  for (let i = 0; i < 80 && !await app.evaluate(() => globalThis.downloadStatus); i++) await page.waitForTimeout(50)
  assert.equal(await app.evaluate(() => globalThis.downloadStatus), 'completed')
  assert.equal(readFileSync(download).readUInt32BE(0), 0x89504e47)
  await clickTool(dialog.getByText('完成', { exact: true }))
  await dialog.waitFor({ state: 'hidden' })
  await page.locator('.newChat textarea').fill('Image preview')
  await page.locator('.newChat .send').click()
  await waitForPhase(page)
  await page.locator('.sentImages button').first().click()
  await clickTool(dialog.getByText('100%'))
  await dialog.locator('.actualSize').waitFor()
  await snap('image-viewer')
  await clickTool(dialog.getByTitle('关闭'))
  await dialog.waitFor({ state: 'hidden' })
  report.checks.push('Image editor PNG download, Done, viewer zoom and close below native controls')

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
  await page.getByRole('button', { name: 'GitHub', exact: true }).click()
  await page.getByText('请打开本地 Git 仓库，或从 GitHub 克隆项目。').waitFor()
  await page.getByRole('button', { name: '自动化', exact: true }).click()
  await page.getByText('请先在侧栏打开一个本地项目。').waitFor()
  const project = await call('add')
  await page.locator('.scheduleStarters').waitFor()
  assert.equal(await page.locator('.taskForm').count(), 0)
  report.checks.push('GitHub and automation empty states, project availability in automation')
  const taskId = await call('create', { project, agent: 'codex', title: 'Windows UI verification', text: 'offline UI verification' })
  await waitForPhase(page)
  await openProjectSession(page, 'sample', 'Windows UI verification')
  await page.locator('.detailhead').waitFor()
  await workspaceView(page, '文件')
  await page.locator('.fileRow', { hasText: 'example.txt' }).click()
  const editor = page.locator('.workspaceFiles textarea')
  await editor.fill('Saved using Ctrl+S\n')
  const task = (await call('state')).tasks.find(t => t.id === taskId)
  for (const key of ['Control+Shift+s', 'Control+Alt+s', 'Meta+Shift+s']) await editor.press(key)
  await editor.dispatchEvent('keydown', { key: 's', ctrlKey: true, isComposing: true })
  await call('state')
  assert.equal(readFileSync(join(task.cwd, 'example.txt'), 'utf8'), 'Original Windows text\r\n')
  assert.ok(await page.getByText('未保存', { exact: false }).first().isVisible())
  await editor.press('Control+s')
  await page.getByText('UTF-8 Ctrl+S 保存', { exact: true }).waitFor()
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
