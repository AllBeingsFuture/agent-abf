import { capturePreview } from './preview.js'
import { Notification, app, BrowserWindow, dialog, ipcMain, shell, utilityProcess, Menu } from 'electron'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdirSync } from 'node:fs'
import type { State } from './shared.js'
const root = app.getAppPath()
const index = join(root, 'dist', 'index.html')
const ops = new Set(
  'state discover probe auth claudeLogin create adapter remove diff permission stop resume send fresh done launch model loadControls review refresh commit merge publish workflow config handoff teamAdd unqueue chat session manageProject fileList fileArtifacts fileRead fileSave cleanupTree schedule terminal issues extensions mobile notifications'.split(
    ' ',
  ),
)
let win: BrowserWindow | null = null
let worker: Electron.UtilityProcess
let current: State
let serial = 0,
  quitting = false,
  finished = false
const callbacks = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
app.setName('abf')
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
    width: 1030,
    height: 650,
    center: true,
    minWidth: 1030,
    minHeight: 650,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 19, y: 20 },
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
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_a, _b, cb) => cb(false))
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault()
      win?.hide()
    }
  })
  win.once('ready-to-show', () => win?.show())
  void win.loadFile(index)
}
function send(op: string, d?: any) {
  return new Promise<any>((resolve, reject) => {
    if (!worker?.pid) {
      reject(Error('后台暂不可用，请重新打开应用。'))
      return
    }
    const key = ++serial
    callbacks.set(key, { resolve, reject })
    worker.postMessage({ key, op, d })
  })
}
const confirm: Record<string, string> = {
  claudeLogin: '打开浏览器登录 Claude？登录成功后会更新本机 Claude Code 使用的账号。',
  commit: '将此工作区内全部未忽略的更改提交到任务分支？请先在差异中检查文件，尤其是密钥和配置。',
  merge: '将任务分支合并到本地目标分支？分支已分叉时将生成合并提交。',
  publish: '推送任务分支到 origin 并在 GitHub 创建或更新 PR？PR 正文会包含 Agent 的最后一条回复。',
  cleanupTree: '清理已合并的工作区？分支和会话记录会保留。',
  adapter: '允许 abf 启动此本地程序？它拥有你当前账户的访问权限。只添加可信的 ACP 服务。',
}
ipcMain.handle('relay:call', async (e, op, d = {}) => {
  if (
    !win ||
    e.sender !== win.webContents ||
    e.senderFrame !== win.webContents.mainFrame ||
    fileURLToPath(e.senderFrame.url) !== index
  )
    throw Error('无效窗口')
  if (op === 'capturePreview') return capturePreview(win, d.rect)
  if (op === 'revealFile') {
    const path = await send('filePath', d)
    if (path) shell.showItemInFolder(path)
    return
  }
  if (op === 'pickReferences') {
    const result = await dialog.showOpenDialog(win, {
      title: '引用文件和文件夹',
      properties: ['openFile', 'openDirectory', 'multiSelections'],
    })
    return result.canceled ? [] : result.filePaths
  }
  if (op === 'add' || op === 'pick') {
    const result = await dialog.showOpenDialog(win, {
      properties: op === 'add' ? ['openDirectory'] : ['openFile'],
    })
    if (result.canceled) return null
    return op === 'add' ? send('add', { path: result.filePaths[0] }) : result.filePaths[0]
  }
  if (op === 'reveal') {
    const path = await send('path', d)
    if (path) shell.showItemInFolder(path)
    return
  }
  if (op === 'pr') {
    const url = current.tasks.find((t) => t.id === d.id)?.pr?.url
    if (url && url.startsWith('https://github.com/')) await shell.openExternal(url)
    return
  }
  if (!ops.has(op)) throw Error('不支持的操作')
  if (Object.hasOwn(confirm, op)) {
    const t = current.tasks.find((x) => x.id === d.id)
    const r = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['取消', '确认'],
      defaultId: 0,
      cancelId: 0,
      message: confirm[op],
      detail:
        op === 'claudeLogin'
          ? '如果已有可用的登录状态，可以直接新建任务。'
          : op === 'adapter'
            ? d.exe + ' ' + d.args.join(' ')
            : [t?.title, t?.branch + ' → ' + t?.base, t?.cwd].join('\n'),
    })
    if (!r.response) return false
  }
  return send(op, d)
})
app.on('before-quit', (e) => {
  if (finished || !worker?.pid) return
  e.preventDefault()
  if (quitting) return
  quitting = true
  void Promise.race([send('shutdown'), new Promise((r) => setTimeout(r, 3000))])
    .catch(() => {})
    .finally(() => {
      finished = true
      app.quit()
    })
})
app.on('second-instance', () => show())
app.on('activate', () => {
  if (current) show()
})
app.whenReady().then(() => {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]),
  )
  worker = utilityProcess.fork(join(root, 'build', 'service.js'), [dir, root, process.execPath], {
    serviceName: 'abf ACP',
  })
  worker.on('message', (m) => {
    if (m.ready) {
      show()
      return
    }
    if (m.state) {
      if (current?.notifications && !quitting && Notification.isSupported()) {
        const before = new Map(current.tasks.map(t => [t.id, t.phase]))
        for (const t of (m.state as State).tasks) {
          if (!before.has(t.id) || before.get(t.id) === t.phase || t.archived) continue
          const labels: Record<string, string> = { waiting: '需要授权', failed: '执行失败', plan: '计划待确认', review: '等待验收', done: '任务完成' }
          const label = labels[t.phase]
          if (!label) continue
          const note = new Notification({ title: 'abf · ' + label, body: t.title })
          note.on('click', show)
          note.show()
        }
      }
      current = m.state
      win?.webContents.send('relay:state', current)
      return
    }
    const cb = callbacks.get(m.key)
    callbacks.delete(m.key)
    if (m.error) cb?.reject(new Error(m.error))
    else cb?.resolve(m.result)
  })
  worker.on('exit', () => {
    for (const cb of callbacks.values()) cb.reject(Error('后台连接已断开'))
    callbacks.clear()
    if (!quitting) {
      dialog.showErrorBox('abf', '本地后台已停止，请重新打开应用。')
      finished = true
      app.quit()
    }
  })
})
