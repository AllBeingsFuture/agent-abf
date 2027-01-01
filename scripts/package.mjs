import { copyMemoryAssets } from './bundle-mempalace.mjs'
import { packager } from '@electron/packager'
import { execFileSync, execSync, spawnSync } from 'node:child_process'
import { resolve, join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import {
  copyFileSync, cpSync, globSync, createReadStream, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'

// Use an already verified Mac runtime offline. Fall back to Packager's normal download.
async function cachedElectron() {
  const installed = resolve('node_modules/electron')
  const { version } = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))
  const checksums = JSON.parse(readFileSync(join(installed, 'checksums.json'), 'utf8'))
  const file = 'electron-v' + version + '-darwin-arm64.zip'
  for (const zip of globSync(join(homedir(), 'Library/Caches/electron/*', file))) {
    const hash = createHash('sha256')
    for await (const data of createReadStream(zip)) hash.update(data)
    if (hash.digest('hex') === checksums[file]) return dirname(zip)
  }
}

// Developer builds may also contain local profiles, caches and test fixtures.
// Only package compiler outputs for the current sources.
const backendDirs = ['mobile', 'magpie']
const expected = globSync(['*.{ts,cts}', ...backendDirs.map(dir => dir + '/*.ts')], { cwd: 'desktop' })
  .filter(file => !file.endsWith('.d.ts'))
  .map(file => file.replace(/\.(c?)ts$/, '.$1js'))
  .concat(['codex_agents.wasm', 'codex-agents.LICENSE', 'codex-agents.NOTICE'])
  .sort()
const allowed = [...backendDirs, ...expected].map(file => file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
const bundleId = 'local.abf.relay'

async function buildApp(stage) {
  // Node rejects copying the project into its own release/ directory, even
  // with ignore rules. Keep the input and Electron's staging tree as siblings.
  const input = join(stage, 'input')
  mkdirSync(input)
  for (const name of ['package.json', 'LICENSE', 'node_modules', 'build', 'dist'])
    symlinkSync(resolve(name), join(input, name))
  const [dir] = await packager({
    dir: input,
    derefSymlinks: true,
    name: 'abf',
    appBundleId: bundleId,
    extendInfo: { NSMicrophoneUsageDescription: 'abf 使用麦克风录制语音，录音结束后交给所选语音服务转写为草稿。' },
    out: stage,
    // Keep the Electron template and intermediate bundles inside our own cleanup boundary.
    tmpdir: stage,
    platform: 'darwin',
    arch: 'arm64',
    asar: false,
    prune: true,
    electronZipDir: process.env.ELECTRON_ZIP_DIR || await cachedElectron(),
    icon: resolve('assets/abf.icns'),
    ignore: [
      /^\/(?!(?:(?:node_modules|dist|build)(?:\/|$)|package\.json$|LICENSE$))/,
      new RegExp('^/build/(?!(?:' + allowed + ')$)'),
    ],
  })
  const app = join(dir, 'abf.app')
  const build = join(app, 'Contents/Resources/app/build')
  const files = readdirSync(build, { recursive: true }).filter(file => !backendDirs.includes(file))
  if (JSON.stringify(files.sort()) !== JSON.stringify(expected))
    throw Error('Packaged backend is incomplete or contains unexpected files')
  await copyMemoryAssets(build)
  // Installer makes the app root-owned. Private source modes must not hide assets.
  execFileSync('chmod', ['-R', 'a+rX,go-w', app], { stdio: 'inherit' })
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
  return app
}

function buildInstaller(app, stage) {
  // Keep Packager's other files out of /Applications.
  const root = join(stage, 'payload')
  mkdirSync(root)
  renameSync(app, join(root, 'abf.app'))

  // A development copy may be running from another location. Never relocate
  // to it, and replace the whole installed bundle even on same-version rebuilds.
  const components = join(stage, 'components.plist')
  execFileSync('plutil', ['-convert', 'xml1', '-o', components, '--', '-'], {
    input: JSON.stringify([{
      RootRelativeBundlePath: 'abf.app',
      BundleIsRelocatable: false,
      BundleIsVersionChecked: false,
      BundleHasStrictIdentifier: true,
      BundleOverwriteAction: 'upgrade',
    }]),
  })

  const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
  const id = `${bundleId}.pkg`
  execFileSync('pkgbuild', [
    '--root', root, '--component-plist', components,
    '--identifier', id, '--version', version, '--install-location', '/Applications',
    join(stage, 'app.pkg'),
  ], { stdio: 'inherit' })

  const distribution = join(stage, 'Distribution.xml')
  writeFileSync(distribution, `<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
  <title>abf</title>
  <options customize="never" require-scripts="false" hostArchitectures="arm64"/>
  <domains enable_anywhere="false" enable_currentUserHome="false" enable_localSystem="true"/>
  <choices-outline><line choice="abf"/></choices-outline>
  <choice id="abf" visible="false"><pkg-ref id="${id}"/></choice>
  <pkg-ref id="${id}"><must-close><app id="${bundleId}"/></must-close></pkg-ref>
  <pkg-ref id="${id}">#app.pkg</pkg-ref>
</installer-gui-script>
`)
  const pkg = join(stage, 'abf.pkg')
  execFileSync('productbuild', [
    '--distribution', distribution, '--package-path', stage, pkg,
  ], { stdio: 'inherit' })
  return pkg
}

async function buildWindowsInstaller(stage, filename) {
  const { Arch, Platform, build } = await import('electron-builder')
  const input = join(stage, 'input')
  const output = join(stage, 'out')
  for (const dir of backendDirs) mkdirSync(join(input, 'build', dir), { recursive: true })
  for (const file of expected) copyFileSync(join('build', file), join(input, 'build', file))
  const launcher = join(input, 'build/abf-job.exe')
  if (process.platform === 'win32') copyFileSync('build/abf-job.exe', launcher)
  else execFileSync('mcs', ['-platform:x64', '-optimize+', '-out:' + launcher, 'desktop/WindowsJob.cs'], { stdio: 'inherit' })
  cpSync('dist', join(input, 'dist'), { recursive: true })
  await copyMemoryAssets(join(input, 'build'))
  mkdirSync(join(input, 'assets'))
  copyFileSync('assets/abf.ico', join(input, 'assets', 'abf.ico'))
  // A new icon path avoids Explorer reusing an older EXE icon after an upgrade.
  const shortcutIcon = 'abf-' + createHash('sha256').update(readFileSync('assets/abf.ico')).digest('hex').slice(0, 16) + '.ico'
  const installerInclude = join(input, 'assets', 'installer.nsh')
  writeFileSync(installerInclude, '!define ABF_SHORTCUT_ICON "' + shortcutIcon + '"\n' +
    readFileSync('scripts/windows-installer.nsh', 'utf8'))
  for (const file of ['package.json', 'package-lock.json', 'LICENSE']) copyFileSync(file, join(input, file))
  // The bundled agents need Windows binaries even when packaging on macOS.
  execSync('npm ci --omit=dev --os=win32 --cpu=x64 --ignore-scripts --prefer-offline --no-audit --no-fund', {
    cwd: input, stdio: 'inherit',
  })
  await build({
    projectDir: input,
    targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
    publish: 'never',
    config: {
      appId: bundleId,
      directories: { output, buildResources: 'assets' },
      electronVersion: JSON.parse(readFileSync('package.json', 'utf8')).devDependencies.electron,
      asar: false,
      extraResources: [{ from: join(input, 'assets', 'abf.ico'), to: shortcutIcon }],
      win: { icon: join(input, 'assets', 'abf.ico') },
      nsis: {
        include: installerInclude,
        installerIcon: join(input, 'assets', 'abf.ico'),
        uninstallerIcon: join(input, 'assets', 'abf.ico'),
        installerHeaderIcon: join(input, 'assets', 'abf.ico'),
        artifactName: filename,
        oneClick: false,
        allowToChangeInstallationDirectory: true,
      },
    },
  })
  return join(output, filename)
}

const windows = process.platform === 'win32' || process.argv.includes('--win')
const output = resolve(process.env.ABF_PACKAGE_OUT || 'release')
const filename = windows ? 'abf-Setup.exe' : 'abf.pkg'
const installer = join(output, filename)
mkdirSync(output, { recursive: true })
const stage = mkdtempSync(join(output, '.abf-'))
const cleanup = () => rmSync(stage, { recursive: true, force: true, maxRetries: 3 })
// finally covers exceptions, not the default action of these signals.
for (const [signal, status] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) {
  process.once(signal, () => {
    cleanup()
    process.exit(status)
  })
}
try {
  const built = windows
    ? await buildWindowsInstaller(stage, filename)
    : buildInstaller(await buildApp(stage), stage)
  // Publish only the finished installer, leaving the previous one intact on failure.
  renameSync(built, installer)
} finally {
  cleanup()
}

console.log(installer)
if (windows) {
  if (process.argv.includes('--install') || process.argv.includes('--open'))
    execFileSync(installer, [], { stdio: 'inherit' })
} else if (process.argv.includes('--install')) {
  // The command-line installer has no interactive must-close dialog. Never force quit.
  const running = spawnSync('/usr/bin/pgrep', ['-x', 'abf'])
  if (running.status === 0) throw Error('Quit abf before installing the update.')
  if (running.status !== 1) throw running.error ?? Error('Cannot check whether abf is running.')
  // Elevate only the system installer, never npm, the build or the application.
  execFileSync('/usr/bin/sudo', ['/usr/sbin/installer', '-pkg', installer, '-target', '/'], {
    stdio: 'inherit',
  })
  const installed = '/Applications/abf.app'
  for (const file of ['build/main.js', 'dist/index.html']) {
    if (!readFileSync(join(installed, 'Contents/Resources/app', file)).equals(readFileSync(file)))
      throw Error('Installed abf does not match this build: ' + file)
  }
  console.log('Installed ' + installed)
} else if (process.argv.includes('--open')) {
  execFileSync('open', ['-b', 'com.apple.installer', installer], { stdio: 'inherit' })
}
