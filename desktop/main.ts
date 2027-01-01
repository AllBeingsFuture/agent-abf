import { MobileService, vault } from './mobile/service.js'
import { Engine } from './engine.js'
import { MagpieRuntime } from './magpie/runtime.js'
import { MagpieView } from './magpie/view.js'
import { repository as magpieRepository } from './magpie/source.js'
import { pendingStops } from './children.js'
import { PreviewAgent } from './previewAgent.js'
import { windowSize } from './windowSize.js'
import { Menu, screen } from 'electron'
import { tickSchedules } from './schedules.js'
import { pollGitHub } from './githubObserver.js'
import { pollIntake } from './githubIntake.js'
import { DatabaseSync } from 'node:sqlite'
import { Previews } from './preview.js'
import { githubConfirmation } from './githubWrite.js'
import { replyFileAction, replyTarget, type ReplyFile, type ReplyMedia } from './replyLinks.js'
import { workspaceReplyPath } from './files.js'
import { app, BrowserWindow, dialog, ipcMain, shell, systemPreferences, safeStorage, powerSaveBlocker } from 'electron'
import { sendNotification } from './notifications.js'
import { Speech } from './speech.js'
import type { Task } from './shared.js'
import { basename, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync, mkdirSync } from 'node:fs'
process.umask(0o077)
const root = app.getAppPath()
const index = join(root, 'dist', 'index.html')
const appIcon = join(root, 'dist', 'abf.png')
const windows = process.platform === 'win32'
const ops = new Set(
  ('state forkOptions fork draft messageImage discover probe codexLogin claudeLogin create answer send stop model ' +
   'loadControls config codexChannels switchChannel chat chatMode session manageProject fileList fileArtifacts fileRead fileSave ' +
   'schedule extensions sidechat devserver localBranches analyzeIssue github githubIntake archiveRetention notifications ' +
   'liveCompact freezeCompact modelActivity modelEnhancement enhancementUpdates memPalace').split(' '),
)
let win: BrowserWindow | null = null
let engine: Engine
let magpie: MagpieRuntime
const magpieView = new MagpieView(() => magpie?.status().gateway)
let magpieEditing = false
let mobile: MobileService
let speech: Speech
let previews: Previews
let lock: DatabaseSync
let quitting = false
app.setName('abf')
if (windows) app.setAppUserModelId('local.abf.relay')
if (!app.isPackaged && process.env.RELAY_DATA) app.setPath('userData', process.env.RELAY_DATA)
else if (!app.commandLine.hasSwitch('user-data-dir')) {
  // Reuse existing installations without moving their databases or workspaces.
  const legacy = join(app.getPath('appData'), 'Relay')
  if (existsSync(join(legacy, 'relay.db'))) app.setPath('userData', legacy)
}
if (!app.requestSingleInstanceLock()) app.quit()
function show() {
  if (win && !win.isDestroyed()) {
    win.show()
    win.focus()
    return
  }
  win = new BrowserWindow({
    icon: appIcon,
    ...windowSize(windows ? screen.getPrimaryDisplay().workAreaSize : undefined),
    center: true,
    titleBarStyle: windows ? 'hidden' : 'hiddenInset',
    ...(windows
      ? { titleBarOverlay: { color: '#f3f5fa', symbolColor: '#24252a', height: 40 }, autoHideMenuBar: true }
      : { trafficLightPosition: { x: 19, y: 20 } }),
    backgroundColor: '#f7f8fa',
    show: false,
    webPreferences: {
      preload: join(root, 'build', 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
    },
  })
  if (windows) win.setMenuBarVisibility(false)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  const appUrl = pathToFileURL(index).href
  win.webContents.session.setPermissionCheckHandler((contents, permission, _, details) => {
    if (!contents || contents !== win?.webContents || !details.isMainFrame || contents.getURL() !== appUrl) return false
    if (permission === 'media') return details.mediaType === 'audio' &&
      (process.platform !== 'darwin' || systemPreferences.getMediaAccessStatus('microphone') === 'granted')
    return permission === 'fullscreen' || permission === 'clipboard-sanitized-write'
  })
  win.webContents.session.setPermissionRequestHandler((contents, permission, cb, details) => {
    if (contents !== win?.webContents || !details.isMainFrame || details.requestingUrl !== appUrl) return cb(false)
    if (permission !== 'media') return cb(permission === 'fullscreen' || permission === 'clipboard-sanitized-write')
    if (!('mediaTypes' in details) || details.mediaTypes?.length !== 1 || details.mediaTypes[0] !== 'audio') return cb(false)
    if (process.platform !== 'darwin') return cb(true)
    void systemPreferences.askForMediaAccess('microphone').then(cb, () => cb(false))
  })
  win.on('close', e => {
    if (process.platform === 'darwin') win?.closeFilePreview()
    mobile?.cancelPairing()
    if (process.platform === 'darwin' && !quitting && mobile?.resident) {
      e.preventDefault()
      win?.hide()
    }
  })
  win.on('closed', () => { if (!quitting) app.quit() })
  win.once('ready-to-show', () => win?.show())
  win.webContents.on('did-start-navigation', e => {
    if (e.isMainFrame && !e.isSameDocument) { mobile?.cancelPairing(); previews.dispose(); closeMagpieView(); speech.cancel() }
  })
  win.webContents.on('render-process-gone', () => { mobile?.cancelPairing(); previews.dispose(); closeMagpieView(); speech.cancel() })
  void win.loadFile(index)
}
function activateNotification() {
  if (!quitting) show()
}
async function notifyCompletion(task: Task, sound: boolean) {
  const body = task.title.replace(/\s+/g, ' ').trim() || 'AG-' + task.seq
  const delivered = await sendNotification('任务已完成', body, sound, activateNotification)
  if (!delivered && !task.archived && !quitting && win && !win.isDestroyed() && !win.isFocused() &&
      engine.state.notifications?.enabled !== false) app.dock?.bounce('informational')
}
function closeMagpieView() {
  magpieEditing = false
  magpieView.close()
}
function send(op: string, d?: any) {
  return engine.command(op, d, true)
}
async function openLocalFile(full: string) {
  let error: string
  try {
    error = await shell.openPath(full)
    if (!error) return
  } catch (reason) {
    error = reason instanceof Error ? reason.message : String(reason)
  }
  shell.showItemInFolder(full)
  throw Error('无法打开 ' + basename(full) + '，已尝试显示所在位置。' + error)
}
ipcMain.handle('relay:call', async (e, op, d = {}) => {
  if (
    !win ||
    e.sender !== win.webContents ||
    e.senderFrame !== win.webContents.mainFrame ||
    fileURLToPath(e.senderFrame.url) !== index
  )
    throw Error('无效窗口')
  if (op === 'mobile') {
    if (quitting || !mobile) throw Error('移动端控制仅支持 Mac。')
    return mobile.local(d)
  }
  if (op === 'magpie') {
    if (quitting || !magpie) throw Error('Magpie 不可用。')
    if (d.action === 'bounds') {
      const editing = magpieEditing
      magpieEditing = d.editing === true || !!d.rect
      if (!d.rect || !magpie.link) {
        if (editing && !magpieEditing) void engine.refreshMagpie()
        magpieView.hide()
      } else if (d.reload === true && magpie.externalPage && magpieView.error) {
        await magpie.command('reconnect')
      } else magpieView.show(win, magpie.link, d.rect, d.reload === true)
      return
    }
    if (d.action === 'repository') await shell.openExternal(magpieRepository)
    else if (d.action === 'native' && magpie.status().nativeManaged) await magpie.openNative(path => shell.openPath(path))
    else if (d.action === 'native' || d.action === 'folder') {
      const path = d.action === 'native' ? magpie.native : magpie.folder
      if (!path || !existsSync(path) || await shell.openPath(path)) throw Error('无法打开 Magpie 应用或数据目录。')
    } else await magpie.command(d.action, d.enabled)
    return { ...magpie.status(), viewError: magpieView.error }
  }
  if (op === 'memPalace' && ((d.action === 'mine' && d.op === 'directory') || (d.action === 'graph' && d.op === 'import'))) {
    const result = await dialog.showOpenDialog(win, d.action === 'mine'
      ? { title: '预览要挖掘的目录', properties: ['openDirectory'] }
      : { title: '导入 MemPalace 知识图谱', properties: ['openFile'], filters: [{ name: 'SQLite', extensions: ['db','sqlite','sqlite3'] }] })
    return result.canceled ? null : send(op, { ...d, path: result.filePaths[0] })
  }
  if (windows && op === 'windowMenu') {
    Menu.getApplicationMenu()?.popup({ window: win, x: 8, y: 40 })
    return
  }
  if (op === 'windowTheme') {
    if (d?.theme !== 'light' && d?.theme !== 'dark') throw Error('无效的窗口主题。')
    if (windows) win.setTitleBarOverlay(d.theme === 'dark'
      ? { color: '#191c23', symbolColor: '#e8e8ed' }
      : { color: '#f3f5fa', symbolColor: '#24252a' })
    return
  }
  if (op === 'testNotification') {
    const settings = engine.state.notifications
    if (settings?.enabled === false) throw Error('请先开启任务完成通知。')
    return sendNotification('测试通知', '任务完成时会在这里显示会话标题。', settings?.sound !== false, activateNotification)
  }
  if (op === 'openNotificationSettings') {
    if (windows) return shell.openExternal('ms-settings:notifications')
    if (process.platform === 'darwin')
      return shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension')
    throw Error('请在系统设置中打开通知设置。')
  }
  if (op === 'preview') return previews.command(win, d)
  if (op === 'speech') return speech.command(d, frame => e.senderFrame?.send('relay:speech', d.id, frame))
  if (op === 'openReplyLink') {
    const task = engine.task(d.id)
    const target = replyTarget(d.href, windows)
    if (!target) throw Error('不支持此链接。')
    if (target.url !== undefined) return shell.openExternal(target.url)
    const chat = task.project === 'chat'
    if (!chat && !task.cwd) throw Error('当前会话的工作区不可用。')
    const path = chat ? target.path : workspaceReplyPath(task.cwd, target.path)
    const { full, directory, size, mtimeMs } = await send('replyPath', { id: task.id, path }).catch(error => {
      if (chat) {
        if (error.code) throw Error('无法打开 ' + basename(path) + '，请确认文件或文件夹存在且可以访问。')
        throw error
      }
      throw Error('无法打开链接，请确认文件或文件夹仍在当前会话的工作区内。')
    })
    if (d.reveal) {
      shell.showItemInFolder(full)
      return
    }
    if (d.openDefault) return openLocalFile(full)
    const kind = replyFileAction(path, directory)
    const openMedia = process.platform !== 'darwin' && (kind === 'image' || kind === 'video')
    const action = d.quickLook ? (openMedia ? 'open' : 'quickLook') : kind
    if (action === 'image' || action === 'video')
      return { kind: action, path, src: pathToFileURL(full).href } satisfies ReplyMedia
    if (action === 'open' || action === 'run') return openLocalFile(full)
    // Keep Quick Look optional so revealing the file never opens a native preview.
    const canQuickLook = process.platform === 'darwin'
    if (!d.quickLook) return { kind: 'file', path, size, mtimeMs, canQuickLook } satisfies ReplyFile
    if (!canQuickLook) return shell.showItemInFolder(full)
    if (!win.isDestroyed()) win.previewFile(full, basename(full))
    return
  }
  if (op === 'fileReferences') return send(op, { id: d.id })
  if (op === 'previewAccess') return previews.access(d.id)
  if (op === 'rewindHistory') return send(op, d)
  if (op === 'rewind') {
    const task = engine.state.tasks.find(t => t.id === d.id)
    if (!task || task.updated !== d.updated || !task.rewindPoints?.some(p => p.index === d.index && p.token === d.token))
      throw Error('会话已变化，请重新选择回退位置。')
    const result = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['取消', '回退会话'], defaultId: 0, cancelId: 0,
      message: '将 AG-' + task.seq + ' 回退到这条指令之前？',
      detail: task.messages[d.index].text.slice(0, 200) + '\n\n适配器将从当前上下文移除此轮及之后的对话。' +
        'abf 会保留本地记录。文件、Git 提交和外部操作不会撤销。回退后可重新编辑指令，不会自动发送。',
    })
    return result.response === 1 && !quitting ? send(op, d) : false
  }
  if (op === 'archiveWorkspaces') {
    if (d.action === 'preview') return send(op, d)
    if (d.action !== 'release' || !Array.isArray(d.ids) || !d.ids.length || d.ids.length > 50)
      throw Error('请先选择要清理的工作区。')
    const answer = await dialog.showMessageBox(win, {
      type: 'warning', buttons: ['取消', '清理工作区'], defaultId: 0, cancelId: 0,
      message: '清理选中的 ' + d.ids.length + ' 个归档工作区？',
      detail: '将重新检查 Git 状态，保留分支和会话记录。未合并、有本地文件或仍在使用的工作区会跳过。',
    })
    return answer.response === 1 ? send(op, d) : false
  }
  if (op === 'githubRepos' && ['status', 'mine', 'search', 'resolve'].includes(d.action))
    return send(op, d)
  if (op === 'githubClone') {
    const repo = await send('githubRepos', { action: 'resolve', repo: d.repo })
    const result = await dialog.showOpenDialog(win, {
      title: '克隆 ' + repo + ' 到所选文件夹', buttonLabel: '在此克隆',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled) return null
    return send('githubRepos', { action: 'clone', repo, parent: result.filePaths[0] })
  }
  if (op === 'githubOpen') {
    const url = await send('github', { ...d, action: 'url' })
    return shell.openExternal(url)
  }
  if (op === 'githubWrite') {
    const answer = await dialog.showMessageBox(win, {
      ...githubConfirmation(d), type: 'warning', buttons: ['取消', '确认'], defaultId: 0, cancelId: 0,
    })
    return answer.response === 1 ? send(op, d) : false
  }
  if (op === 'schedule' && d.action === 'save' && typeof d.loop?.checkCommand === 'string') {
    const command = d.loop.checkCommand.trim()
    const project = engine.state.projects.find(p => p.id === d.project && !p.removed)
    const prior = engine.state.schedules?.find(s => s.id === d.id && s.project === d.project)
    if (project && command && command !== prior?.loop?.checkCommand && d.readOnly !== true) {
      const answer = await dialog.showMessageBox(win, {
        type: 'warning', buttons: ['取消', '保存并允许'], defaultId: 0, cancelId: 0,
        message: '允许每轮结束后在本机执行验收命令？',
        detail: [project.path, command, '命令将在任务工作目录中以本机权限运行。项目脚本可能被 Agent 修改，请仅对可信项目启用。'].join('\n\n'),
      })
      if (answer.response !== 1) return null
    }
  }
  if (op === 'devserver' && d.action === 'stop') {
    const prior = await send('devserver', { id: d.id, action: 'state' })
    const result = await send(op, d)
    if (prior?.url) previews.serverStopped(d.id, prior.url)
    return result
  }
  if (op === 'devserver' && d.action === 'start') {
    const t = engine.state.tasks.find(t => t.id === d.id)
    if (!t?.cwd || t.archived) throw Error('请先打开任务工作区。')
    const answer = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['取消', '启动'], defaultId: 0, cancelId: 0,
      message: '允许在本任务中运行开发服务器？',
      detail: [t.cwd, 'package.json · ' + d.script, d.command, '会执行项目脚本和配置，请仅对可信工作区启用。'].join('\n'),
    })
    if (!answer.response) return false
  }
  if (op === 'revealFile' || op === 'openFile') {
    const path = await send('filePath', d)
    if (!path) return
    if (op === 'openFile') return openLocalFile(path)
    shell.showItemInFolder(path)
    return
  }
  if (op === 'pickReferences') {
    const result = await dialog.showOpenDialog(win, {
      title: '引用文件和文件夹',
      properties: ['openFile', 'openDirectory', 'multiSelections'],
    })
    return result.canceled ? [] : result.filePaths
  }
  if (op === 'add') {
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    return result.canceled ? null : send('add', { path: result.filePaths[0] })
  }
  if (op === 'reveal') {
    const path = await send('path', d)
    if (path) shell.showItemInFolder(path)
    return
  }
  if (op === 'pr') {
    const url = engine.state.tasks.find((t) => t.id === d.id)?.pr?.url
    if (url && url.startsWith('https://github.com/')) await shell.openExternal(url)
    return
  }
  if (!ops.has(op)) throw Error('不支持的操作')
  if (op === 'claudeLogin') {
    const r = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['取消', '确认'],
      defaultId: 0,
      cancelId: 0,
      message: '打开浏览器登录 Claude？登录成功后会更新本机 Claude Code 使用的账号。',
      detail: '如果已有可用的登录状态，可以直接新建任务。',
    })
    if (!r.response) return false
  }
  return send(op, d)
})
app.on('before-quit', () => {
  if (quitting) return
  quitting = true
  mobile?.close()
  speech?.cancel()
  previews?.dispose()
  magpie?.shutdown()
  engine?.shutdown()
})
app.once('will-quit', e => {
  const pending = pendingStops()
  if (!pending) return
  e.preventDefault()
  void pending.then(() => app.quit())
})
app.on('activate', () => { if (mobile?.resident && !quitting) show() })
app.on('second-instance', () => { if (engine && !quitting) show() })
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => app.quit())

app.whenReady().then(() => {
  if (!app.hasSingleInstanceLock() || quitting) return
  if (!app.isPackaged) app.dock?.setIcon(appIcon)
  const dir = app.getPath('userData')
  speech = new Speech(dir, () => magpie?.channel)
  mkdirSync(dir, { recursive: true })
  // Older versions can still own this database after their window has closed.
  lock = new DatabaseSync(join(dir, 'worker.lock.db'))
  try { lock.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE') }
  catch { throw Error('本地数据正在使用，请先退出其他版本的 abf。') }

  const browser = new PreviewAgent(({ key, id, grant, action }) => {
    void previews.perform(id, grant, action).then(
      result => browser.reply({ key, result }),
      e => browser.reply({ key, error: String(e.message || e).slice(0, 240) }),
    )
  })
  previews = new Previews(dir, id => engine.state.tasks.find(t => t.id === id), (id, grant) => {
    browser.setGrant({ id, grant })
    if (!quitting && win && !win.isDestroyed()) win.webContents.send('relay:preview', id, previews.access(id))
  })
  engine = new Engine(dir, root, process.execPath, state => {
    mobile?.changed()
    if (quitting || !win || win.isDestroyed()) return
    previews.sync()
    win.webContents.send('relay:state', state)
  }, browser, notifyCompletion)
  magpie = new MagpieRuntime(join(dir, 'magpie'), {
    channel: value => engine.setMagpieChannel(value),
    inUse: () => engine.magpieInUse() || speech.magpieInUse,
    editing: () => magpieEditing || magpieView.visible,
    closeView: closeMagpieView,
  })
  if (process.platform === 'darwin') {
    let blocker: number | undefined
    mobile = new MobileService(engine, vault(dir, safeStorage), !app.isPackaged, on => {
      if (on && blocker === undefined) blocker = powerSaveBlocker.start('prevent-app-suspension')
      if (!on && blocker !== undefined) { powerSaveBlocker.stop(blocker); blocker = undefined }
    })
  }
  const expireArchives = async () => {
    try { await engine.expireArchives() }
    catch (error) { console.warn('清理到期归档失败，将自动重试。', error) }
  }
  expireArchives()
  setInterval(expireArchives, 60000)
  show()
  engine.enhancementUpdates.start()
  void engine.detectRepositories().catch(() => {})
  const schedules = () => void tickSchedules(engine).catch(() => {})
  const repositories = () => {
    void pollGitHub(engine).catch(() => {})
    void pollIntake(engine).catch(() => {})
  }
  void magpie.startup().then(() => {
    if (quitting) return
    schedules()
    setInterval(schedules, 15000).unref()
  })
  repositories()
  setInterval(repositories, 60000).unref()
  setInterval(() => {
    if (!engine.state.gh || quitting) return
    for (const t of engine.state.tasks)
      if (!t.archived && !t.folded && t.cwd && t.pr?.state === 'OPEN' && ['review', 'done'].includes(t.phase) &&
          engine.state.projects.some(p => p.id === t.project && !p.removed))
        void engine.command('refresh', { id: t.id }).catch(() => {})
  }, 120000).unref()
}).catch(e => {
  dialog.showErrorBox('abf', e instanceof Error ? e.message : '无法打开本地数据。')
  app.quit()
})
