import { language, loadLanguage, nativeText, saveLanguage } from './nativeLanguage.js'
import { openHost, type HostClient } from './host.js'
import { Previews } from './preview.js'
import { devicePreview } from './device.js'
import { Resident } from './resident.js'
import { githubConfirmation } from './githubWrite.js'
import { Notification, app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdirSync } from 'node:fs'
import type { State } from './shared.js'
const root = app.getAppPath()
const index = join(root, 'dist', 'index.html')
const ops = new Set(
  'state usage notices forkOptions fork changes draft editQueue discover probe auth claudeLogin create adapter remove diff permission answer stop resume send fresh done launch model loadControls review refresh commit merge publish workflow config handoff teamAdd unqueue chat session manageProject fileList fileArtifacts fileRead fileSave cleanupTree schedule terminal issues extensions mobile notifications projectMemory sidechat competitionWinner compareAgain insights devserver localBranches reviewSettings setupSettings'.split(
    ' ',
  ),
)
let win: BrowserWindow | null = null
let worker: HostClient
let current: State
let resident: Resident
let previews: Previews
let restarting = false,
  quitting = false,
  finished = false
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
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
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
      if (process.platform !== 'darwin') { app.quit(); return }
      e.preventDefault()
      win?.hide()
    }
  })
  win.once('ready-to-show', () => win?.show())
  win.webContents.on('did-start-navigation', e => {
    if (e.isMainFrame && !e.isSameDocument) previews.dispose()
  })
  win.webContents.on('render-process-gone', () => previews.dispose())
  void win.loadFile(index)
}
function send(op: string, d?: any) {
  if (!worker?.pid) return Promise.reject(Error(nativeText('后台暂不可用，请重新打开应用。')))
  return worker.call(op, d)
}
const confirm: Record<string, string> = {
  claudeLogin: '打开浏览器登录 Claude？登录成功后会更新本机 Claude Code 使用的账号。',
  commit: '将此工作区内全部未忽略的更改提交到任务分支？请先在差异中检查文件，尤其是密钥和配置。',
  merge: '将任务分支合并到本地目标分支？分支已分叉时将生成合并提交。',
  publish: '推送任务分支到 origin 并在 GitHub 创建或更新 PR？PR 正文会包含 Agent 的最后一条回复。',
  cleanupTree: '清理已合并的工作区或未改动的 导入快照？分支和会话记录会保留。',
  adapter: '允许 abf 启动此本地程序？它拥有你当前账户的访问权限。只添加可信的 ACP 服务。',
}
ipcMain.handle('relay:call', async (e, op, d = {}) => {
  if (
    !win ||
    e.sender !== win.webContents ||
    e.senderFrame !== win.webContents.mainFrame ||
    fileURLToPath(e.senderFrame.url) !== index
  )
    throw Error(nativeText('无效窗口'))
  if (op === 'language') {
    if (d.value !== undefined && d.value !== language()) {
      saveLanguage(d.value)
      resident.refreshMenus()
    }
    return language()
  }
  if (op === 'preview') return previews.command(win, d)
  if (op === 'fileReferences') return send(op, { id: d.id })
  if (op === 'previewPull' || op === 'trackPull') return send(op, d)
  if (op === 'device') {
    const task = current.tasks.find(t => t.id === d.id)
    if (!task?.cwd || task.archived || task.role !== 'worker' || !win.isVisible())
      throw Error(nativeText('请在可见的执行任务中打开设备预览。'))
    return devicePreview(d)
  }
  if (op === 'previewAccess') return previews.access(d.id)
  if (op === 'resident') return resident.command(d)
  if (op === 'rewindHistory') return send(op, d)
  if (op === 'rewind') {
    const task = current.tasks.find(t => t.id === d.id)
    if (!task || task.updated !== d.updated || !task.rewindPoints?.some(p => p.index === d.index && p.token === d.token))
      throw Error(nativeText('会话已变化，请重新选择回退位置。'))
    const result = await dialog.showMessageBox(win, {
      type: 'warning', buttons: [nativeText('取消'), nativeText('回退会话')], defaultId: 0, cancelId: 0,
      message: nativeText('将 AG-') + task.seq + nativeText(' 回退到这条指令之前？'),
      detail: task.messages[d.index].text.slice(0, 200) + '\n\n' + nativeText('适配器将从当前上下文移除此轮及之后的对话。') +
        nativeText('abf 会保留本地记录。文件、Git 提交和外部操作不会撤销。回退后可重新编辑指令，不会自动发送。'),
    })
    return result.response === 1 && !quitting ? send(op, d) : false
  }
  if (op === 'restart') {
    if (quitting || restarting) return false
    const result = await dialog.showMessageBox(win, {
      type: 'question', buttons: [nativeText('取消'), nativeText('重新启动')], defaultId: 0, cancelId: 0,
      message: nativeText('重启 abf 并保留当前 ACP 会话？'),
      detail: nativeText('任务和待授权请求会保留。浏览器授权、手机共享、开发服务器、普通终端和侧聊将关闭。'),
    })
    if (!result.response) return false
    restarting = true
    app.relaunch()
    app.quit()
    return true
  }
  if (op === 'archiveWorkspaces') {
    if (d.action === 'preview') return send(op, d)
    if (d.action !== 'release' || !Array.isArray(d.ids) || !d.ids.length || d.ids.length > 50)
      throw Error(nativeText('请先选择要清理的工作区。'))
    const answer = await dialog.showMessageBox(win, {
      type: 'warning', buttons: [nativeText('取消'), nativeText('清理工作区')], defaultId: 0, cancelId: 0,
      message: nativeText('清理选中的 ') + d.ids.length + nativeText(' 个归档工作区？'),
      detail: nativeText('将重新检查 Git 状态，保留分支和会话记录。未合并、有本地文件或仍在使用的工作区会跳过。'),
    })
    return answer.response === 1 ? send(op, d) : false
  }
  if (op === 'github' || op === 'githubIntake' || op === 'history' || op === 'steer' || op === 'projectGroup')
    return send(op, d)
  if (op === 'githubRepos' && ['status', 'mine', 'search', 'resolve'].includes(d.action))
    return send(op, d)
  if (op === 'githubClone') {
    const repo = await send('githubRepos', { action: 'resolve', repo: d.repo })
    const result = await dialog.showOpenDialog(win, {
      title: nativeText('克隆 ') + repo + nativeText(' 到所选文件夹'), buttonLabel: nativeText('在此克隆'),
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
      ...githubConfirmation(d), type: 'warning', buttons: [nativeText('取消'), nativeText('确认')], defaultId: 0, cancelId: 0,
    })
    return answer.response === 1 ? send(op, d) : false
  }
  if (op === 'devserver' && d.action === 'stop') {
    const prior = await send('devserver', { id: d.id, action: 'state' })
    const result = await send(op, d)
    if (prior?.url) previews.serverStopped(d.id, prior.url)
    return result
  }
  if (op === 'devserver' && d.action === 'start') {
    const t = current.tasks.find(t => t.id === d.id)
    if (!t?.cwd || t.archived) throw Error(nativeText('请先打开任务工作区。'))
    const answer = await dialog.showMessageBox(win, {
      type: 'question', buttons: [nativeText('取消'), nativeText('启动')], defaultId: 0, cancelId: 0,
      message: nativeText('允许在本任务中运行开发服务器？'),
      detail: [t.cwd, 'package.json · ' + d.script, d.command, nativeText('会执行项目脚本和配置，请仅对可信工作区启用。')].join('\n'),
    })
    if (!answer.response) return false
  }
  if (op === 'revealFile') {
    const path = await send('filePath', d)
    if (path) shell.showItemInFolder(path)
    return
  }
  if (op === 'pickReferences') {
    const result = await dialog.showOpenDialog(win, {
      title: nativeText('引用文件和文件夹'),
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
  if (!ops.has(op)) throw Error(nativeText('不支持的操作'))
  if (Object.hasOwn(confirm, op)) {
    const t = current.tasks.find((x) => x.id === d.id)
    const r = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: [nativeText('取消'), nativeText('确认')],
      defaultId: 0,
      cancelId: 0,
      message: nativeText(confirm[op]),
      detail:
        op === 'claudeLogin'
          ? nativeText('如果已有可用的登录状态，可以直接新建任务。')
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
  previews?.dispose()
  // Only the service knows whether a just-accepted turn is still active.
  const keep = !resident.forceShutdown && resident.keep
  const exit = restarting || keep ? send('detach', { keep, onlyIfActive: !restarting }) : send('shutdown')
  void Promise.race([exit, new Promise((r) => setTimeout(r, 3000))])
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
app.whenReady().then(async () => {
  const dir = app.getPath('userData')
  mkdirSync(dir, { recursive: true })
  loadLanguage(dir)
  resident = new Resident(dir, show)
  previews = new Previews(dir, id => current?.tasks.find(t => t.id === id), (id, grant) => {
    if (worker?.pid) worker.postMessage({ previewGrant: { id, grant } })
    if (!quitting && win && !win.isDestroyed()) win.webContents.send('relay:preview', id, previews.access(id))
  })
  const onEvent = (m: any) => {
    if (m.previewRequest) {
      const { key, id, grant, action } = m.previewRequest
      void previews.perform(id, grant, action).then(
        result => worker.pid && worker.postMessage({ previewReply: { key, result } }),
        e => worker.pid && worker.postMessage({ previewReply: { key, error: String(e.message || e).slice(0, 240) } }),
      )
      return
    }
    if (m.state) {
      // Worker shutdown flushes a final snapshot. The window may already
      // have closed while a cancelled ACP request was settling.
      if (quitting) return
      if (current?.notifications && !quitting && Notification.isSupported()) {
        const before = new Set(current.notices?.map(n => n.id))
        for (const item of (m.state as State).notices ?? []) {
          if (before.has(item.id) || item.read) continue
          const t = (m.state as State).tasks.find(t => t.id === item.task)
          if (!t) continue
          const note = new Notification({ title: 'abf · ' + nativeText(item.label), body: t.title })
          note.on('click', () => {
            if (process.platform === 'darwin') app.show()
            show()
            const target = win!.webContents
            const focus = () => target.send('relay:notice', item.id)
            if (target.isLoadingMainFrame()) target.once('did-finish-load', focus)
            else focus()
          })
          note.show()
        }
      }
      current = m.state
      resident.runningTasks(!quitting && current.tasks.some(t => t.phase === 'running'))
      previews.sync()
      if (win && !win.isDestroyed()) win.webContents.send('relay:state', current)
      return
    }
  }
  const onClose = () => {
    resident.runningTasks(false)
    if (!quitting) {
      dialog.showErrorBox('abf', nativeText('本地后台已停止。未确认的指令不会自动重发，请重新打开应用核对。'))
      finished = true
      app.quit()
    }
  }
  try {
    worker = await openHost({ dir, root, kind: 'desktop' }, { onEvent, onClose })
    if (!resident.startHidden && !quitting) show()
  } catch (e) {
    dialog.showErrorBox('abf', e instanceof Error ? e.message : nativeText('无法启动本地后台。'))
    finished = true
    app.quit()
  }
})
