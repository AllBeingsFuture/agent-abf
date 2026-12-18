import { nativeText } from './nativeLanguage.js'
import { screen, BaseWindow, WebContentsView, dialog, type BrowserWindow, type Rectangle, type Session } from 'electron'
import { randomUUID } from 'node:crypto'
import { localAddress, localPage, logLine, pageLabel, validateProfile, viewRect } from './previewPolicy.js'
import { PreviewProfiles } from './previewProfiles.js'
import { pageOperation } from './previewPage.js'
import type { BrowserAction, BrowserResult, PreviewState } from './previewTypes.js'
import type { Task } from './shared.js'

function append(lines: string[], value: string) {
  if (lines.length >= 80) lines.shift()
  lines.push(logLine(value))
}
type Access = { token: string; origin: string; agent: string }
type Grant = (id: string, grant: string) => void

class Preview {
  view?: WebContentsView
  popup?: BaseWindow
  rect?: Rectangle
  access?: Access
  profile = ''
  address = ''
  error = ''
  console: string[] = []
  network: string[] = []
  networkUntil = 0
  constructor(readonly id: string, private win: BrowserWindow, private grant: Grant) {}

  get contents() {
    const c = this.view?.webContents
    return c && !c.isDestroyed() ? c : undefined
  }
  state(profiles: string[], peers: PreviewState['peers']): PreviewState {
    const c = this.contents
    return {
      url: this.address, title: c?.getTitle().slice(0, 250) || '', error: this.error,
      loading: !!c?.isLoadingMainFrame(), canGoBack: !!c?.navigationHistory.canGoBack(),
      canGoForward: !!c?.navigationHistory.canGoForward(), popped: !!this.popup,
      profile: this.profile, profiles, peers, allowed: !!this.access, console: this.console,
      network: this.network, networkUntil: this.networkUntil > Date.now() ? this.networkUntil : 0,
    }
  }
  revoke() {
    if (!this.access) return
    this.access = undefined
    this.grant(this.id, '')
  }
  clear() {
    this.console = []
    this.network = []
  }
  reset() {
    this.revoke()
    this.networkUntil = 0
    this.clear()
    this.address = this.error = ''
    const view = this.view
    this.view = undefined
    if (!view) return
    const host = this.popup ?? this.win
    if (!host.isDestroyed()) host.contentView.removeChildView(view)
    this.popup?.destroy()
    this.popup = undefined
    if (!view.webContents.isDestroyed()) {
      const storage = view.webContents.session
      view.webContents.close({ waitForBeforeUnload: false })
      if (!this.profile) void storage.clearData().catch(() => {})
    }
  }
  layout() {
    if (!this.view) return
    if (this.popup) {
      const [width, height] = this.popup.getContentSize()
      this.view.setBounds({ x: 0, y: 0, width, height })
    } else if (this.rect) this.view.setBounds(this.rect)
    this.view.setVisible(!!(this.popup || this.rect))
  }
  popout(seq: number) {
    const view = this.view
    if (!view) throw Error(nativeText('请先打开本地网页。'))
    if (this.popup) {
      this.popup.close()
      return
    }
    const popup = new BaseWindow({ width: 980, height: 720, minWidth: 350, minHeight: 240,
      title: 'abf · AG-' + seq + ' · ' + pageLabel(this.address), show: false })
    this.popup = popup
    this.win.contentView.removeChildView(view)
    popup.contentView.addChildView(view)
    popup.on('resize', () => this.layout())
    popup.on('close', () => {
      if (this.view !== view) return
      popup.contentView.removeChildView(view)
      this.popup = undefined
      if (!this.win.isDestroyed()) this.win.contentView.addChildView(view)
      this.layout()
    })
    this.layout()
    popup.show()
  }
  private changePage(url: string) {
    const origin = localPage(url)?.origin
    if (!origin) return
    if (this.access && this.access.origin !== origin) this.revoke()
    if (localPage(this.address)?.origin !== origin) this.clear()
    this.address = url
    this.error = ''
  }
  create(storage: Session) {
    const view = new WebContentsView({ webPreferences: {
      session: storage, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webviewTag: false, webSecurity: true, disableDialogs: true, navigateOnDragDrop: false,
    } })
    this.view = view
    this.win.contentView.addChildView(view)
    this.layout()
    const c = view.webContents
    c.setWindowOpenHandler(() => ({ action: 'deny' }))
    const guard = (e: { isMainFrame: boolean; url: string; preventDefault(): void }) => {
      if (!e.isMainFrame) return
      const url = localPage(e.url)
      if (url && (!this.access || url.origin === this.access.origin)) return
      e.preventDefault()
      this.error = nativeText('已阻止跳转。仅支持本机地址，AI 开启时限于当前来源。')
    }
    c.on('will-frame-navigate', guard)
    c.on('will-redirect', guard)
    c.on('did-start-navigation', e => {
      if (this.view === view && e.isMainFrame) this.changePage(e.url)
    })
    c.on('did-navigate', (_, url) => { if (this.view === view) this.changePage(url) })
    c.on('did-navigate-in-page', (_, url, main) => {
      if (this.view === view && main) this.changePage(url)
    })
    c.on('did-fail-load', (_, code, desc, url, main) => {
      if (this.view === view && main && code !== -3) {
        this.revoke()
        this.error = nativeText('页面加载失败，请检查地址和开发服务器。') + desc
      }
    })
    c.on('render-process-gone', () => {
      if (this.view !== view) return
      this.revoke()
      this.error = nativeText('预览进程已退出，请刷新。')
    })
    c.on('console-message', e => {
      if (this.view === view) append(this.console, e.level + ' · ' + e.message)
    })
  }
  open(url: string) {
    this.changePage(url)
    const c = this.contents!
    void c.loadURL(url).catch(e => {
      if (this.contents === c && e.code !== 'ERR_ABORTED' && !this.error)
        this.error = nativeText('打开失败，请检查本机地址和端口。')
    })
  }
  history(action: 'back' | 'forward' | 'reload', origin?: string) {
    const c = this.contents
    if (!c) throw Error(nativeText('请先打开本地网页。'))
    if (action === 'reload') {
      this.error = ''
      c.reload()
      return
    }
    const h = c.navigationHistory
    const offset = action === 'back' ? -1 : 1
    if (!h.canGoToOffset(offset)) throw Error(nativeText('没有可访问的历史记录。'))
    const next = localPage(h.getEntryAtIndex(h.getActiveIndex() + offset).url)
    if (!next || (origin && origin !== next.origin)) throw Error(nativeText('无法前往其他来源。'))
    if (this.access && this.access.origin !== next.origin) this.revoke()
    h.goToOffset(offset)
  }
  async capture(forAgent = false) {
    const c = this.contents
    const url = c?.getURL()
    if (!c || !url || !localPage(url) || c.isLoadingMainFrame() || this.error)
      throw Error(nativeText('请先加载本地页面。'))
    let image = await c.capturePage()
    if (c !== this.contents || c.getURL() !== url || image.isEmpty()) throw Error(nativeText('截图失败，请重试。'))
    const { width, height } = image.getSize()
    if (forAgent && Math.max(width, height) > 1440)
      image = image.resize(width >= height ? { width: 1440 } : { height: 1440 })
    return { page: pageLabel(url), bytes: image.toPNG() }
  }
}

export class Previews {
  private profiles: PreviewProfiles
  private pages = new Map<string, Preview>()
  private configured = new WeakSet<Session>()
  constructor(dir: string, private getTask: (id: string) => Task | undefined, private grant: Grant) {
    this.profiles = new PreviewProfiles(dir)
  }
  // Shared profiles share one Electron session. Route its events by native view ID.
  private storage(name: string) {
    const s = this.profiles.session(name)
    if (this.configured.has(s)) return s
    this.configured.add(s)
    s.setPermissionRequestHandler((_c, _p, callback) => callback(false))
    s.setPermissionCheckHandler(() => false)
    s.setDevicePermissionHandler(() => false)
    s.on('will-download', e => e.preventDefault())
    s.webRequest.onBeforeRequest((d, cb) => {
      cb({ cancel: d.resourceType === 'mainFrame' && !localPage(d.url) })
    })
    const record = (d: Electron.OnCompletedListenerDetails | Electron.OnErrorOccurredListenerDetails) => {
      if (!d.webContentsId) return
      for (const p of this.pages.values()) {
        if (Date.now() >= p.networkUntil || p.contents?.id !== d.webContentsId) continue
        const url = pageLabel(d.url)
        if (url) append(p.network, d.method + ' ' + ('statusCode' in d ? d.statusCode : d.error) + ' ' + url)
        break
      }
    }
    s.webRequest.onCompleted(record)
    s.webRequest.onErrorOccurred(record)
    return s
  }
  sync() {
    for (const [id, p] of this.pages) {
      const t = this.getTask(id)
      if (!t?.cwd || t.archived) {
        p.reset()
        this.pages.delete(id)
      } else if (p.access && (t.agent !== p.access.agent || t.phase === 'done')) p.revoke()
    }
  }
  dispose() {
    for (const p of this.pages.values()) p.reset()
    this.pages.clear()
  }
  serverStopped(id: string, url: string) {
    const p = this.pages.get(id)
    if (p && localPage(p.address)?.origin === url) p.reset()
  }
  access(id: string) {
    return this.pages.get(id)?.access?.origin || ''
  }
  async command(win: BrowserWindow, d: any) {
    const t = this.getTask(d.id)
    if (!t?.cwd || t.archived) throw Error(nativeText('当前任务无法预览。'))
    const id = t.id
    const p = this.pages.get(id) ?? new Preview(id, win, this.grant)
    this.pages.set(id, p)
    switch (d.action) {
      case 'state': break
      case 'bounds': {
        p.rect = d.rect ? viewRect(d.rect, win.getContentSize(), win.webContents.getZoomFactor()) : undefined
        if (p.rect) for (const other of this.pages.values()) {
          if (other !== p && other.rect) {
            other.rect = undefined
            other.layout()
          }
        }
        p.layout()
        break
      }
      case 'open': {
        const url = localAddress(d.url)
        if (!p.contents) p.create(this.storage(p.profile))
        p.open(url)
        break
      }
      case 'back': case 'forward': case 'reload': p.history(d.action); break
      case 'devtools': p.contents?.openDevTools({ mode: 'detach' }); break
      case 'popout': p.popout(t.seq); break
      case 'compare': {
        const other = this.pages.get(d.other)
        const task = this.getTask(d.other)
        if (!other?.contents || !p.contents || p === other || !task || task.project !== t.project)
          throw Error(nativeText('请先打开同一项目的两个任务预览。'))
        const area = screen.getDisplayMatching(win.getBounds()).workArea
        const width = Math.floor(area.width / 2)
        if (!p.popup) p.popout(t.seq)
        if (!other.popup) other.popout(task.seq)
        p.popup!.setBounds({ ...area, width })
        other.popup!.setBounds({ ...area, x: area.x + width, width: area.width - width })
        p.popup!.show()
        other.popup!.show()
        break
      }
      case 'capture': return p.capture()
      case 'network': p.networkUntil = d.enabled === true ? Date.now() + 60000 : 0; break
      case 'clear': p.clear(); break
      case 'close': p.reset(); break
      case 'profile':
        this.profiles.select(d.name)
        if (d.name !== p.profile) {
          p.reset()
          p.profile = d.name
        }
        break
      case 'deleteProfile': {
        const name = validateProfile(d.name)
        const confirm = await dialog.showMessageBox(win, {
          message: nativeText('删除浏览器档案「') + name + nativeText('」？'), detail: nativeText('档案中的登录状态和站点数据会被清除。'),
          buttons: [nativeText('取消'), nativeText('删除')], defaultId: 0, cancelId: 0,
        })
        if (!confirm.response || this.pages.get(id) !== p) break
        if ([...this.pages.values()].some(other => other !== p && other.profile === name && other.contents))
          throw Error(nativeText('其他任务正在使用这个档案，请先关闭相关预览。'))
        for (const other of this.pages.values()) if (other.profile === name) {
          other.reset()
          other.profile = ''
        }
        await this.profiles.remove(name)
        break
      }
      case 'allow': {
        if (d.enabled !== true) { p.revoke(); break }
        const c = p.contents, origin = localPage(c?.getURL() || '')?.origin
        if (!c || !origin || c.isLoadingMainFrame() || p.error || t.role !== 'worker' || t.phase === 'done')
          throw Error(nativeText('请在未完成的执行任务中打开本地页面。'))
        const confirm = await dialog.showMessageBox(win, {
          message: nativeText('允许 AG-') + t.seq + nativeText(' 的执行者操作 ') + origin + nativeText('？'),
          detail: nativeText('此后从桌面发送的指令可以触发点击、输入、导航和截图。页面内容、截图和诊断信息可能发给模型服务，也可能触及已登录的账号。请仅允许可信页面，可随时关闭。'),
          buttons: [nativeText('取消'), nativeText('允许')], defaultId: 0, cancelId: 0,
        })
        if (!confirm.response) break
        const current = this.getTask(id)
        if (p.contents !== c || c.isLoadingMainFrame() || p.error || localPage(c.getURL())?.origin !== origin ||
            current?.agent !== t.agent || current.archived || current.phase === 'done' || current.role !== 'worker')
          throw Error(nativeText('任务或页面已变化，请重新确认。'))
        p.access = { origin, agent: t.agent, token: randomUUID() }
        this.grant(id, p.access.token)
        break
      }
      default: throw Error(nativeText('未知预览操作。'))
    }
    const peers: PreviewState['peers'] = []
    for (const candidate of this.pages.values()) {
      if (candidate === p || !candidate.contents) continue
      const peer = this.getTask(candidate.id)
      if (peer?.project === t.project) peers.push({ id: peer.id, seq: peer.seq, title: peer.title })
    }
    return p.state(this.profiles.list(), peers)
  }
  async perform(id: string, grant: string, a: BrowserAction): Promise<BrowserResult> {
    const p = this.pages.get(id), c = p?.contents, access = p?.access
    const valid = () => {
      const t = this.getTask(id)
      return t?.phase === 'running' && t.role === 'worker' && !t.archived && t.agent === access?.agent &&
        access?.token === grant && p?.access === access && p?.contents === c &&
        localPage(c?.getURL() || '')?.origin === access?.origin
    }
    if (!p || !c || !access || !valid()) throw Error('Browser control is not authorized for this task.')
    let result: BrowserResult
    switch (a.action) {
      case 'console': result = { text: p.console.slice(-15).join('\n') || 'No console messages.' }; break
      case 'network':
        if (Date.now() >= p.networkUntil) throw Error('Network recording must be enabled in Preview first.')
        result = { text: p.network.slice(-20).join('\n') || 'No network requests.' }
        break
      case 'screenshot': {
        const shot = await p.capture(true)
        result = { text: shot.page, image: shot.bytes.toString('base64') }
        break
      }
      case 'navigate': {
        const url = localPage(a.url, c.getURL())
        if (url?.origin !== access.origin) throw Error('Navigation must stay on the current origin.')
        p.open(url.href)
        result = { text: 'Opening ' + pageLabel(url.href) }
        break
      }
      case 'back': case 'forward': case 'reload':
        p.history(a.action, access.origin)
        result = { text: 'Navigation requested. Request a fresh snapshot.' }
        break
      default: result = { text: await pageOperation(c, a) }
    }
    if (!valid()) throw Error('Page changed or authorization revoked.')
    return result
  }
}
