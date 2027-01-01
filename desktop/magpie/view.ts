import { dialog, session, shell, WebContentsView, type BrowserWindow, type Rectangle } from 'electron'
import { randomUUID } from 'node:crypto'
import { viewRect } from '../previewPolicy.js'
import { magpieExternal, magpiePage, magpieRequest } from './viewPolicy.js'

type Login = NonNullable<ReturnType<typeof magpiePage>>
type Page = {
  win: BrowserWindow
  view: WebContentsView
  login: Login
  visible: boolean
  prompt?: AbortController
  dispose(): void
}

const loadError = '无法加载 Magpie 管理页，请检查服务后重试。'

export class MagpieView {
  private page?: Page
  private message = ''

  constructor(private readonly gateway?: () => string | undefined) {}

  get error() { return this.message }
  get visible() { return !!this.page?.visible }

  show(win: BrowserWindow, link: string, bounds: unknown, reload = false) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return this.close()
    const login = magpiePage(link)
    if (!login) {
      this.close()
      this.message = 'Magpie 管理页地址无效。'
      return
    }
    const old = this.page
    if (old && (old.win !== win || old.login.origin !== login.origin || old.login.key !== login.key ||
        old.view.webContents.isDestroyed() || (reload && this.message))) this.close()
    let rect: Rectangle
    try {
      rect = viewRect(bounds as Rectangle, win.getContentSize(), win.webContents.getZoomFactor())
    } catch {
      // A collapsed or offscreen container should never leave a floating native view.
      return this.hide()
    }
    try {
      const page = this.page ?? this.create(win, login)
      page.view.setBounds(rect)
      if (this.message) return
      page.visible = true
      page.view.setVisible(true)
      if (reload && old === page) page.view.webContents.reload()
    } catch {
      this.close()
      this.message = loadError
    }
  }

  hide() {
    const page = this.page
    if (!page) return
    page.visible = false
    page.prompt?.abort()
    if (!page.view.webContents.isDestroyed()) page.view.setVisible(false)
  }

  close() {
    this.hide()
    const page = this.page
    this.page = undefined
    this.message = ''
    page?.dispose()
  }

  private fail(page: Page) {
    if (this.page !== page) return
    this.hide()
    this.message = loadError
  }

  private async external(page: Page, address: string, popup = false) {
    const { win, login } = page
    if (page.prompt || this.page !== page || !page.visible || win.isDestroyed() || !win.isFocused()) return
    const gateway = address.startsWith('http://') ? this.gateway?.() : undefined
    const url = magpieExternal(address, login.key, gateway)
    if (!url || url.origin === login.origin) return
    const local = url.protocol === 'http:'
    const target = !local ? '此网站' : url.pathname === '/deepseek-chat/' ? 'Magpie 本机聊天页' : 'Magpie 本机作品'
    const note = popup && !local ? '\n如管理页提示登录弹窗被拦截，确认打开后可在浏览器中继续登录。' : ''
    // OAuth windows can be requested after an asynchronous sign-in call. A
    // native prompt confirms intent without trusting an in-page gesture flag.
    const controller = page.prompt = new AbortController()
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', message: '在默认浏览器中打开' + target + '？', detail: url.origin + note,
        buttons: ['取消', '打开'], defaultId: 0, cancelId: 0, signal: controller.signal,
      })
      if (response !== 1 || controller.signal.aborted || this.page !== page || !page.visible || win.isDestroyed()) return
      if (local && gateway !== this.gateway?.()) return
      await shell.openExternal(url.href)
    } catch {
      if (!controller.signal.aborted && this.page === page && !win.isDestroyed())
        void dialog.showMessageBox(win, { type: 'warning', message: '无法在浏览器中打开此链接。' }).catch(() => {})
    } finally {
      page.prompt = undefined
    }
  }

  private async load(page: Page) {
    const c = page.view.webContents
    const storage = c.session
    const { origin, key, cookie } = page.login
    // Keep even a machine-wide proxy out of the loopback login.
    await storage.setProxy({ mode: 'direct' })
    if (this.page !== page || c.isDestroyed()) return
    // Match magpie's webGuard cookie in memory. Its login link would otherwise
    // expose the management key in navigation history or Chromium load errors.
    await storage.cookies.set({ url: origin, name: cookie, value: key, httpOnly: true, sameSite: 'lax', path: '/' })
    if (this.page !== page || c.isDestroyed()) return storage.clearData()
    await c.loadURL(origin + '/')
  }

  private create(win: BrowserWindow, login: Login) {
    const { origin } = login
    const storage = session.fromPartition('abf-magpie-' + randomUUID(), { cache: false })
    const view = new WebContentsView({ webPreferences: {
      session: storage, contextIsolation: true, sandbox: true, nodeIntegration: false,
      webviewTag: false, webSecurity: true, disableDialogs: true, navigateOnDragDrop: false, spellcheck: false,
    } })
    const c = view.webContents
    const closed = () => { if (this.page === page) this.close() }
    const page: Page = { win, view, login, visible: false, dispose: () => {
      win.off('closed', closed)
      if (!win.isDestroyed()) win.contentView.removeChildView(view)
      if (!c.isDestroyed()) c.close({ waitForBeforeUnload: false })
      storage.removeAllListeners('will-download')
      storage.setPermissionCheckHandler(() => false)
      storage.setPermissionRequestHandler((_c, _p, cb) => cb(false))
      storage.webRequest.onBeforeRequest((_d, cb) => cb({ cancel: true }))
      void storage.closeAllConnections().catch(() => {})
      void storage.clearData().catch(() => {})
    } }
    this.page = page
    this.message = ''
    win.once('closed', closed)
    view.setVisible(false)
    win.contentView.addChildView(view)

    const foreground = () => this.page === page && page.visible && !win.isDestroyed() && win.isFocused() && !c.isDestroyed()
    storage.setPermissionCheckHandler((sender, permission, requestingOrigin, details) =>
      sender === c && details.isMainFrame && permission === 'clipboard-sanitized-write' &&
      magpieRequest(origin, requestingOrigin, 'mainFrame') && foreground() && c.isFocused())
    storage.setPermissionRequestHandler((sender, permission, cb, details) =>
      cb(sender === c && details.isMainFrame && permission === 'clipboard-sanitized-write' &&
        magpieRequest(origin, details.requestingUrl, 'mainFrame') && foreground() && c.isFocused()))
    storage.setDevicePermissionHandler(() => false)
    storage.setDisplayMediaRequestHandler((_request, cb) => cb(null))
    storage.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !magpieRequest(origin, d.url, d.resourceType) }))
    storage.on('will-download', (event, item, sender) => {
      if (sender !== c || !foreground() ||
          ![item.getURL(), ...item.getURLChain()].every(url => magpieRequest(origin, url, 'download')))
        return event.preventDefault()
      // No save path or automatic opening. Keep Electron's native save dialog.
      item.setSaveDialogOptions({ title: '保存 Magpie 文件' })
    })
    c.setWindowOpenHandler(({ url, postBody }) => {
      if (!postBody) void this.external(page, url, true)
      return { action: 'deny' }
    })
    const blocked = (e: { isMainFrame: boolean; url: string; preventDefault(): void }) => {
      if (magpieRequest(origin, e.url, e.isMainFrame ? 'mainFrame' : 'subFrame')) return false
      e.preventDefault()
      return true
    }
    c.on('will-frame-navigate', e => { if (blocked(e) && e.isMainFrame) void this.external(page, e.url) })
    c.on('will-redirect', blocked)
    c.on('did-fail-load', (_e, code, _desc, _url, main) => { if (main && code !== -3) this.fail(page) })
    c.on('did-navigate', (_e, _url, status) => { if (status >= 400) this.fail(page) })
    c.on('render-process-gone', () => this.fail(page))

    void this.load(page).catch(e => { if (e?.code !== 'ERR_ABORTED') this.fail(page) })
    return page
  }
}
