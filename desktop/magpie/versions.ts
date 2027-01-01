import { existsSync, lstatSync, realpathSync, renameSync, symlinkSync, unlinkSync } from 'node:fs'
import { lstat, readdir, rename, rm } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { managedFile, type Installation } from './installation.js'

// A user may have made a copy portable after installation. Never move or
// delete data/, .portable, links, or anything else we didn't put here.
const files = new Set([
  'magpie', 'magpie.exe', 'LICENSE', 'THIRD_PARTY_NOTICES', 'desktop/magpie.exe',
  'magpie.app/Contents/Info.plist', 'magpie.app/Contents/MacOS/magpie',
  'magpie.app/Contents/_CodeSignature/CodeResources', 'magpie.app/Contents/Resources/magpie.icns',
  'magpie.app/Contents/Resources/Assets.car', 'magpie.app/Contents/Resources/THIRD_PARTY_NOTICES',
])
const folders = new Set([...files].flatMap(path => path.split('/').slice(1).map((_, i) => path.split('/').slice(0, i + 1).join('/'))))

async function onlyBuild(dir: string, prefix = ''): Promise<boolean> {
  if (!(await lstat(dir)).isDirectory()) return false
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = prefix + entry.name
    if (entry.isFile() && files.has(name)) continue
    if (entry.isDirectory() && folders.has(name) && await onlyBuild(join(dir, entry.name), name + '/')) continue
    return false
  }
  return true
}

export async function publishBuild(output: string, destination: string) {
  if (!existsSync(destination)) return rename(output, destination)
  if (!await onlyBuild(destination)) throw Error('Magpie 版本目录含有其他数据，已保留原目录并停止替换。')
  // Repair an incomplete build only after its replacement has passed the
  // isolated probe. If publication fails, restore the old version in place.
  const backup = destination + '.replaced-' + Date.now()
  await rename(destination, backup)
  try { await rename(output, destination) } catch (error) {
    await rename(backup, destination)
    throw error
  }
  await retireBuild(backup)
}

export async function retireBuild(dir: string) {
  try { if (await onlyBuild(dir)) await rm(dir, { recursive: true, force: true }) } catch { /* Best effort. */ }
}

// Magpie can record MAGPIE_EXECUTABLE in a login item or CLI shortcut. Give
// it a stable path on macOS instead of a version that will be retired.
export function desktopLauncher(dir: string, app: Installation) {
  if (process.platform !== 'darwin' || app.source !== 'managed' || !app.native) return
  const root = realpathSync(dir)
  const target = relative(root, join(app.native, '..'))
  if (!target.startsWith('versions' + sep) || managedFile(join(root, target), true) !== app.file) return
  const link = join(root, 'current')
  const file = managedFile(link, true)
  try {
    if (existsSync(file) && realpathSync(file) === app.file) return file
    if (existsSync(link) && !lstatSync(link).isSymbolicLink()) return
    const temp = link + '-' + process.pid
    symlinkSync(target, temp)
    try { renameSync(temp, link) } catch (e) { unlinkSync(temp); throw e }
    return file
  } catch { /* The standalone executable still works without a stable alias. */ }
}
