import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// Both the local web service and the optional native window come from the
// same executable. Use the project's unpacked, production assets so building
// does not need to run any of the upstream generators or install scripts.
type Run = (program: string, args: string[]) => Promise<unknown>

export async function macBundle(tree: string, file: string, run: Run) {
  const contents = dirname(dirname(file))
  const bundle = dirname(contents)
  const resources = join(contents, 'Resources')
  const darwin = join(tree, 'build', 'darwin')
  await mkdir(resources)
  for (const name of ['Assets.car', 'magpie.icns']) await copyFile(join(darwin, name), join(resources, name))
  await copyFile(join(tree, 'THIRD_PARTY_NOTICES'), join(resources, 'THIRD_PARTY_NOTICES'))
  const plist = join(contents, 'Info.plist')
  await copyFile(join(darwin, 'Info.plist'), plist)
  // This bundle isn't the system installation. Don't claim its identity,
  // login domains or magpie:// links. The actual version is the full SHA
  // embedded in main.version, not a fabricated upstream release number.
  for (const [key, value] of Object.entries({
    CFBundleIdentifier: 'local.abf.relay.magpie', CFBundleDisplayName: 'Magpie (abf)',
    CFBundleVersion: '1', CFBundleShortVersionString: '1.0',
  })) await run('/usr/bin/plutil', ['-replace', key, '-string', value, plist])
  await run('/usr/bin/plutil', ['-remove', 'CFBundleURLTypes', plist])
  await run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', bundle])
  await run('/usr/bin/codesign', ['--verify', '--strict', bundle])
}

// On Windows the native GUI would register every version-specific program
// path as the user's magpie:// handler on startup. Reuse Magpie's own no-op
// implementation for hosts where the OS manages that scheme, via a Go
// overlay confined to this build. Keep the checked-out sources untouched.
export async function windowsOverlay(tree: string, stage: string) {
  const gui = join(tree, 'internal', 'gui')
  const file = join(stage, 'scheme.go')
  const other = await readFile(join(gui, 'scheme_other.go'), 'utf8')
  if (!other.includes('func registerScheme() error { return nil }')) throw Error('Magpie 桌面协议注册方式已变化。')
  await writeFile(file, other.replace(/^\/\/go:build [^\n]+\n/, ''))
  const overlay = join(stage, 'desktop.json')
  await writeFile(overlay, JSON.stringify({ Replace: { [join(gui, 'scheme_windows.go')]: file } }))
  return '-overlay=' + overlay
}
