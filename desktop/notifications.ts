import { Notification, shell } from 'electron'
import childProcess from 'node:child_process'

// Keep recent notifications alive so clicks still reach the app.
const banners = new Set<Notification>()

function playSound() {
  if (process.platform !== 'darwin') return shell.beep()
  try {
    childProcess.execFile('/usr/bin/afplay', ['/System/Library/Sounds/Glass.aiff'], { timeout: 5000 }, error => {
      if (error) shell.beep()
    })
  } catch {
    shell.beep()
  }
}

export async function sendNotification(title: string, body: string, sound: boolean, activate: () => void) {
  // Play once, independently of notification permissions and banner presentation.
  if (sound) playSound()
  let timer: NodeJS.Timeout | undefined
  let pending: Notification | undefined
  try {
    if (!Notification.isSupported()) return false
    const banner = new Notification({ title, body, silent: true })
    banner.once('click', activate)
    banner.once('close', () => banners.delete(banner))
    pending = banner
    banners.add(banner)
    if (banners.size > 50) banners.delete(banners.values().next().value!)
    return await new Promise<boolean>((resolve, reject) => {
      // A missing OS callback must not leave the settings test pending forever.
      timer = setTimeout(() => resolve(false), 5000)
      banner.once('show', () => { pending = undefined; resolve(true) })
      banner.once('failed', (_, error) => reject(error))
      banner.show()
    })
  } catch (error) {
    console.warn('任务通知发送失败', error)
    return false
  } finally {
    clearTimeout(timer)
    if (pending) banners.delete(pending)
  }
}
