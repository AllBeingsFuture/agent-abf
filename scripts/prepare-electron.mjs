import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import electron from 'electron'

// Electron's linker signature doesn't cover the app bundle. macOS rejects
// notifications from this runtime even when Notification.isSupported() is true.
const bundle = resolve('node_modules/electron/dist/Electron.app')
if (process.platform === 'darwin' && !process.env.ELECTRON_OVERRIDE_DIST_PATH &&
    electron === resolve(bundle, 'Contents/MacOS/Electron') && realpathSync(bundle) === bundle) {
  const signature = spawnSync('codesign', ['--display', '--verbose=2', bundle], { encoding: 'utf8' })
  if (signature.stderr?.includes('linker-signed') &&
      spawnSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'inherit' }).status !== 0)
    console.warn('Could not sign the development runtime. macOS notifications may be unavailable.')
}
