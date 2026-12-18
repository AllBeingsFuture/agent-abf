// Run after npm run build. All browsing and ACP work stays in a disposable profile.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron } from 'playwright-core'

const server = createServer((req, res) => {
  if (req.url === '/redirect')
    return res.writeHead(302, { Location: 'https://example.invalid/blocked' }).end()
  if (req.url.startsWith('/api')) return res.end('private-body')
  res.writeHead(200, {
    'Content-Type': 'text/html', 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store',
  })
  res.end(`<!doctype html><body>Preview fixture<input id="query"><button id="submit">Submit</button><div id="answer"></div><script>
    document.querySelector('#submit').onclick = () => {
      document.querySelector('#answer').textContent = 'received ' + document.querySelector('#query').value
    }
    document.title = (window.relay || window.require || window.process)
      ? 'unexpected bridge' : localStorage.getItem('fixture') || 'isolated'
    localStorage.setItem('fixture', 'shared')
    console.warn('preview-log')
    if (location.pathname === '/start') history.replaceState(null, '', '/item?private-query#fragment')
    fetch('/api?private-query')
  </script>`)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port
const dir = mkdtempSync(resolve(tmpdir(), 'abf-preview-'))
const rect = { x: 260, y: 160, width: 420, height: 300 }
let app
try {
  app = await _electron.launch({
    executablePath: process.argv[2] || resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: process.argv[2] ? ['--user-data-dir=' + dir] : ['.'],
    env: { ...process.env, RELAY_DATA: dir },
    timeout: 20000,
  })
  const page = await app.firstWindow({ timeout: 18000 })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(10000)
  await page.waitForFunction(() => !!window.relay)
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
  })
  const call = (op, data) => page.evaluate(([op, data]) => window.relay.call(op, data), [op, data])
  await call('adapter', { name: 'Fixture', exe: process.execPath, args: [resolve('tests/fake.mjs')] })
  const agent = (await call('state')).agents.find(a => a.name === 'Fixture').id
  const first = await call('chat', { agent, text: 'First preview' })
  const second = await call('chat', { agent, text: 'Second preview' })
  await page.waitForFunction(async () => (await window.relay.call('state')).tasks.every(t => t.phase === 'review'))
  const preview = (id, action, options) => call('preview', { id, action, ...options })
  async function until(id, check) {
    const stop = Date.now() + 7000
    let state
    do {
      state = await preview(id, 'state')
      if (check(state)) return state
      await delay(50)
    } while (Date.now() < stop)
    assert.fail('Preview did not reach ' + check + '\n' + JSON.stringify(state))
  }
  async function open(id, expected) {
    await preview(id, 'bounds', { rect })
    await preview(id, 'open', { url: origin + '/start' })
    const state = await until(id, s => !s.loading && s.url.includes('/item?') && s.title && s.console.length)
    assert.equal(state.title, expected)
    assert.equal(state.allowed, false)
    assert.deepEqual(state.network, [])
    assert.match(state.console.join(' '), /preview-log/)
  }
  const visible = () => app.evaluate(({ BaseWindow }) =>
    BaseWindow.getAllWindows().flatMap(win => win.contentView.children
      .filter(view => view.getVisible() && view.webContents?.getURL().startsWith('http://127.0.0.1:'))
      .map(view => ({
        id: view.webContents.id, bounds: view.getBounds(),
        persistent: view.webContents.session.isPersistent(), window: win.id,
      }))))

  await open(first, 'isolated')
  const [embedded] = await visible()
  assert.deepEqual(embedded.bounds, rect)
  assert.equal(embedded.persistent, false)
  const capture = await page.evaluate(async id => {
    const { bytes, page } = await window.relay.call('preview', { id, action: 'capture' })
    return { page, signature: Array.from(bytes.slice(0, 8)) }
  }, first)
  assert.equal(capture.page, origin + '/item')
  assert.deepEqual(capture.signature, [137, 80, 78, 71, 13, 10, 26, 10])
  await preview(first, 'open', { url: origin + '/next?private-query' })
  await until(first, s => !s.loading && s.url.includes('/next?') && s.canGoBack)
  await preview(first, 'back')
  await until(first, s => !s.loading && s.url.includes('/item?') && s.canGoForward)
  await preview(first, 'forward')
  await until(first, s => !s.loading && s.url.includes('/next?') && s.canGoBack)
  await preview(first, 'network', { enabled: true })
  await preview(first, 'reload')
  const logged = await until(first, s => !s.loading && s.network.some(line => line.includes('/api')))
  assert.ok(logged.networkUntil > Date.now() && logged.networkUntil <= Date.now() + 60000)
  assert.doesNotMatch(logged.network.join(' '), /private-query|private-body|fragment/)
  await preview(first, 'network', { enabled: false })
  assert.equal((await preview(first, 'allow', { enabled: true })).allowed, true)
  assert.equal(await call('previewAccess', { id: first }), origin)
  assert.equal((await preview(first, 'allow', { enabled: false })).allowed, false)
  assert.equal(await call('previewAccess', { id: first }), '')
  await preview(first, 'popout')
  const [popup] = await visible()
  assert.equal(popup.id, embedded.id)
  assert.notEqual(popup.window, embedded.window)
  await preview(first, 'popout')
  assert.deepEqual(await visible(), [embedded])
  await preview(first, 'bounds', { rect: null })
  assert.deepEqual(await visible(), [])
  await open(second, 'isolated')
  await preview(second, 'allow', { enabled: true })
  const profile = await preview(second, 'profile', { name: 'Fixture' })
  assert.equal(profile.allowed, false)
  assert.equal(profile.url, '')
  await open(second, 'isolated')
  assert.equal((await visible())[0].persistent, true)
  await preview(second, 'bounds', { rect: null })
  await preview(first, 'profile', { name: 'Fixture' })
  await open(first, 'shared')
  assert.deepEqual((await preview(first, 'state')).peers.map(t => t.id), [second])
  await preview(first, 'compare', { other: second })
  const pair = await visible()
  assert.equal(pair.length, 2)
  assert.notEqual(pair[0].window, pair[1].window)
  await preview(first, 'popout')
  await preview(second, 'popout')
  const [shared] = await visible()
  await assert.rejects(preview(first, 'deleteProfile', { name: 'Fixture' }), /其他任务/)
  await preview(first, 'open', { url: origin + '/redirect' })
  const blocked = await until(first, s => !s.loading && s.error)
  assert.ok(!blocked.url.startsWith('https://example.invalid'))
  await call('session', { id: first, action: 'archive' })
  await app.evaluate(async ({ webContents }, id) => {
    const contents = webContents.fromId(id)
    if (!contents) return
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Archived preview still open')), 3000)
      contents.once('destroyed', () => { clearTimeout(timer); resolve() })
    })
  }, shared.id)
  await preview(second, 'profile', { name: '' })
  assert.deepEqual((await preview(second, 'deleteProfile', { name: 'Fixture' })).profiles, [])
  // Use the real renderer bounds, disappear behind a modal, and drive the hidden
  // WebContentsView from a desktop follow-up through the utility and fake ACP.
  await page.locator('.sidebarSession').getByText('Second preview', { exact: true }).click()
  await page.locator('.thread .tabs').getByText('预览', { exact: true }).click()
  await page.getByLabel('本地地址').fill(origin + '/start')
  await page.getByLabel('本地地址').press('Enter')
  await page.getByText('允许 AI', { exact: true }).click()
  await page.getByText('AI 已开启').waitFor()
  await page.locator('header .primary').click()
  await page.locator('.modal').waitFor()
  await until(second, () => true)
  assert.equal((await visible()).length, 0)
  await page.keyboard.press('Escape')
  await page.locator('.thread .tabs').getByText('对话', { exact: true }).click()
  await page.locator('.composer textarea').fill('exercise preview bridge')
  await page.locator('.composer .send').click()
  await page.getByText('preview interaction completed').waitFor()
  const task = (await call('state')).tasks.find(t => t.id === second)
  assert.equal(task.messages.filter(m => m.toolKind === 'browser' && m.text.endsWith('完成')).length, 4)
  assert.ok(!JSON.stringify(task.messages).includes('ABF_BROWSER_'))
  await page.getByText('关闭授权').click()
  await page.locator('.thread .tabs').getByText('预览', { exact: true }).click()
  await page.getByTitle('框选截图').click()
  const canvas = page.locator('.previewMarkup canvas')
  const area = await canvas.boundingBox()
  await page.mouse.move(area.x + 30, area.y + 30)
  await page.mouse.down()
  await page.mouse.move(area.x + 180, area.y + 80)
  await page.mouse.up()
  await page.getByText('添加到对话').click()
  await page.locator('.composer textarea').waitFor()
  const draft = await page.locator('.composer textarea').inputValue()
  assert.match(draft, /red box/)
  assert.doesNotMatch(draft, /private-query|fragment/)
  assert.deepEqual(errors, [])
  console.log('Real preview controls, modal, worker snapshot, type, click, screenshot, red box and draft OK')
  console.log('Native preview navigation, capture, logs, grants, popout, isolation and archive cleanup OK')
} finally {
  await app?.close()
  server.close()
  server.closeAllConnections()
  rmSync(dir, { recursive: true, force: true })
}
