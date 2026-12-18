import { nativeText } from './nativeLanguage.js'
import { app, Menu, nativeImage, powerMonitor, powerSaveBlocker, Tray } from 'electron'
import { TaskAwake } from './awake.js'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Command = { action?: 'resident' | 'login' | 'awake' | 'keep'; enabled?: boolean }

export class Resident {
  private file: string
  private keepFile: string
  keep: boolean
  forceShutdown = false
  private awakeFile: string
  private awake: boolean
  private running = false
  private awakeControl = new TaskAwake(powerSaveBlocker)
  private tray?: Tray
  private canLogin = app.isPackaged && process.platform === 'darwin'
  readonly startHidden: boolean

  constructor(dir: string, private show: () => void) {
    this.file = join(dir, 'menu-bar.enabled')
    this.keepFile = join(dir, 'keep-jobs.enabled')
    this.keep = existsSync(this.keepFile)
    this.awakeFile = join(dir, 'task-awake.enabled')
    this.awake = existsSync(this.awakeFile)
    this.configure(existsSync(this.file))
    this.startHidden = !!this.tray && !!this.login()?.wasOpenedAtLogin
    const quit = () => this.fullExit()
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, quit)
    powerMonitor.on('shutdown', quit)
    const update = () => this.power()
    powerMonitor.on('on-battery', update)
    powerMonitor.on('on-ac', update)
    powerMonitor.on('thermal-state-change', update)
    powerMonitor.on('resume', update)
    app.once('will-quit', () => {
      this.awakeControl.sync(false, false, false, '')
      this.tray?.destroy()
    })
  }

  runningTasks(active: boolean) {
    if (this.running === active) return
    this.running = active
    this.power()
  }

  private power() {
    try {
      this.awakeControl.sync(this.awake, this.running, powerMonitor.isOnBatteryPower(),
        process.platform === 'darwin' ? powerMonitor.getCurrentThermalState() : 'unknown')
    } catch {
      this.awakeControl.sync(false, false, false, '')
      if (this.awake) this.awakeControl.status = 'unavailable'
    }
  }

  private login() {
    if (this.canLogin) {
      try {
        return app.getLoginItemSettings()
      } catch {
        // System service unavailable. Menu bar mode is independent of login.
      }
    }
  }

  private fullExit() {
    this.forceShutdown = true
    app.quit()
  }

  refreshMenus() {
    this.configure(!!this.tray)
  }

  private configure(enabled: boolean) {
    if (process.platform !== 'darwin') {
      Menu.setApplicationMenu(null)
      return
    }
    const exit = { label: nativeText('暂停任务并退出 abf'), click: () => this.fullExit() }
    if (enabled) {
      const tray = this.tray ?? new Tray(nativeImage.createEmpty())
      tray.setTitle('abf')
      tray.setToolTip(nativeText('abf · 后台运行中'))
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: nativeText('打开 abf'), click: () => { app.show(); this.show() } },
        { type: 'separator' },
        exit,
      ]))
      this.tray = tray
    } else if (!enabled && this.tray) {
      this.tray.destroy()
      this.tray = undefined
    }
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      enabled || this.keep ? {
        label: app.name,
        submenu: [
          { role: 'about' }, { type: 'separator' }, { role: 'services' }, { type: 'separator' },
          { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' },
          { label: enabled ? nativeText('转入后台') : nativeText('保留任务并退出 abf'), accelerator: 'Command+Q',
            click: () => enabled ? app.hide() : app.quit() },
          exit,
        ],
      } : { role: 'appMenu' },
      { role: 'editMenu' },
      { role: 'windowMenu' },
    ]))
  }

  command({ action, enabled }: Command = {}) {
    if (action !== undefined) {
      if (typeof enabled !== 'boolean') throw Error(nativeText('无效的运行设置。'))
      if (action === 'resident' && process.platform === 'darwin') {
        if (enabled) writeFileSync(this.file, '', { mode: 0o600 })
        else rmSync(this.file, { force: true })
        this.configure(enabled)
      } else if (action === 'keep') {
        if (enabled) writeFileSync(this.keepFile, '', { mode: 0o600 })
        else rmSync(this.keepFile, { force: true })
        this.keep = enabled
        this.configure(!!this.tray)
      } else if (action === 'awake') {
        if (enabled) writeFileSync(this.awakeFile, '', { mode: 0o600 })
        else rmSync(this.awakeFile, { force: true })
        this.awake = enabled
        this.power()
      } else if (action === 'login' && this.canLogin) {
        app.setLoginItemSettings({ openAtLogin: enabled })
      } else throw Error(nativeText('此运行设置不可用。'))
    }
    const login = this.login()
    const approval = login?.status === 'requires-approval'
    if (action === 'login' && !approval && login?.openAtLogin !== enabled)
      throw Error(nativeText('未能修改登录项，请在 Mac 系统设置中检查。'))
    return {
      resident: !!this.tray,
      keep: this.keep,
      awake: this.awake,
      awakeStatus: this.awakeControl.status,
      loginAvailable: !!login,
      login: !!login?.openAtLogin || approval,
      approval,
    }
  }
}
