// Exercise both full NSIS installers and the old uninstaller, never the user's installation.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { tmpdir } = require('node:os')
const product = 'AbfUpgradeFixture'
const executable = product + '.exe'
const icon = 'abf-fixture.ico'

// Replace only the storage destinations in a private copy of builder's pinned templates.
// The install/keep/recreate decisions, old uninstaller and Shell Link COM calls are real.
function isolate(dir) {
  const util = require('app-builder-lib/out/targets/nsis/nsisUtil.js')
  const templates = join(dir, 'templates')
  cpSync(util.nsisTemplatesDir, templates, { recursive: true })
  const root = dir.replaceAll('$', '$$$$')
  const ini = '"' + root + '\\user.ini"'
  for (const name of readdirSync(templates, { recursive: true })) {
    if (!/\.ns[hi]$/i.test(name) || name.endsWith('FileAssociation.nsh')) continue
    const file = join(templates, name)
    const script = readFileSync(file, 'utf8')
      .replace(/\$(DESKTOP|SMPROGRAMS|LocalAppData|APPDATA|PROGRAMFILES64|PROGRAMFILES)\b/gi, (_, key) => root + '\\' + key)
      .replace(/!define KF_FLAG_CREATE 0x00008000/, '!define KF_FLAG_CREATE 0')
      .replace(/ReadRegStr (\S+) (HKLM|HKEY_LOCAL_MACHINE) /gi, (_, v) => `ReadINIStr ${v} "${root}\\machine.ini" `)
      .replace(/ReadRegStr (\S+) (HKCU|HKEY_CURRENT_USER|SHELL_CONTEXT) /gi, (_, v) => `ReadINIStr ${v} ${ini} `)
      .replace(/WriteReg(?:Str|DWORD) SHELL_CONTEXT /gi, () => `WriteINIStr ${ini} `)
      .replace(/DeleteRegKey SHELL_CONTEXT /gi, () => `DeleteINISec ${ini} `)
    assert.doesNotMatch(script, /^\s*(?:WriteReg|ReadReg|DeleteReg)/im, 'Unexpected registry access in ' + name)
    writeFileSync(file, script)
  }
  util.nsisTemplatesDir = templates
}

async function buildFixture(dir, version, upgrade) {
  const { Platform, Arch, build } = require('electron-builder')
  const projectDir = join(dir, version)
  const payload = join(projectDir, 'app')
  const output = join(projectDir, 'out')
  mkdirSync(join(payload, 'resources'), { recursive: true })
  writeFileSync(join(projectDir, 'package.json'), JSON.stringify({ name: 'abf-upgrade-fixture', productName: product, version,
    description: 'Shortcut upgrade test', author: 'abf' }))
  writeFileSync(join(payload, executable), version)
  writeFileSync(join(payload, version + '.txt'), version)
  if (upgrade) copyFileSync('assets/abf.ico', join(payload, 'resources', icon))
  const include = join(projectDir, 'fixture.nsh')
  // Fail closed before executing any installer section unless the isolated templates were loaded.
  writeFileSync(include, [
    '!macro customInit', '  !ifndef ABF_TEST_ONLY', '    !error "Missing fixture templates"', '  !endif',
    '  StrCpy $INSTDIR "' + join(dir, 'installed').replaceAll('$', '$$$$') + '"', '!macroend',
    '!define ABF_SHORTCUT_ICON "' + icon + '"', upgrade ? readFileSync('scripts/windows-installer.nsh', 'utf8') : '',
  ].join('\n'))
  await build({ projectDir, prepackaged: payload, targets: Platform.WINDOWS.createTarget('nsis', Arch.x64), publish: 'never',
    config: { appId: 'local.abf.upgradefixture', directories: { output }, electronVersion: require('../package.json').devDependencies.electron,
      win: { icon: resolve('assets/abf.ico') }, nsis: { include, oneClick: false, allowToChangeInstallationDirectory: true,
        runAfterFinish: false, artifactName: 'abf-fixture-setup.exe' } } })
}

function check(dir) {
  const { shell } = require('electron')
  const run = (version, ...args) => execFileSync(join(dir, version, 'out', 'abf-fixture-setup.exe'), ['/S', '/currentuser', ...args],
    { timeout: 30000, windowsHide: true, cwd: dir })
  const installed = join(dir, 'installed')
  const desktop = join(dir, 'DESKTOP', product + '.lnk')
  const start = join(dir, 'SMPROGRAMS', product + '.lnk')
  run('1.0.0')
  assert.equal(shell.readShortcutLink(desktop).target, join(installed, executable))
  assert.ok(shell.writeShortcutLink(desktop, 'update', { args: '--keep="用户 参数"', cwd: dir,
    description: 'Custom shortcut', appUserModelId: 'local.abf.custom' }))
  const before = shell.readShortcutLink(desktop)
  assert.ok(existsSync(start))
  rmSync(start)
  run('2.0.0') // manual reinstall: intentionally no --updated
  assert.ok(!existsSync(join(installed, '1.0.0.txt')), 'Old uninstaller must have removed the old payload')
  assert.equal(readFileSync(join(installed, executable), 'utf8'), '2.0.0')
  assert.deepEqual(shell.readShortcutLink(desktop), { ...before, icon: join(installed, 'resources', icon), iconIndex: 0 })
  assert.ok(!existsSync(start), 'Deleted Start menu shortcut was recreated')
  assert.ok(shell.writeShortcutLink(desktop, 'update', { icon: process.execPath, iconIndex: 0 }))
  const skipped = readFileSync(desktop)
  run('2.0.0', '--no-desktop-shortcut')
  assert.ok(readFileSync(desktop).equals(skipped), 'Opted-out desktop link changed')
  rmSync(desktop)
  assert.ok(shell.writeShortcutLink(start, 'create', { target: process.execPath }))
  const unrelated = readFileSync(start)
  run('2.0.0')
  assert.ok(!existsSync(desktop), 'Deleted desktop shortcut was recreated')
  assert.ok(readFileSync(start).equals(unrelated), 'Unrelated shortcut changed')
  // Final uninstall is different from the keep-shortcuts upgrade path.
  assert.ok(shell.writeShortcutLink(desktop, 'create', { target: join(installed, executable), args: '--custom', cwd: dir }))
  const uninstaller = readdirSync(installed).find(name => /^Uninstall.*\.exe$/i.test(name))
  assert.ok(uninstaller)
  const data = join(dir, 'APPDATA', product)
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'sample'), 'preserved')
  execFileSync(join(installed, uninstaller), ['/S', '/currentuser'], { windowsHide: true, cwd: dir, timeout: 30000 })
  // NSIS relaunches its uninstaller in a temporary directory.
  const wait = new Int32Array(new SharedArrayBuffer(4))
  for (let n = 0; n < 150 && (existsSync(join(installed, executable)) || existsSync(desktop)); n++)
    Atomics.wait(wait, 0, 0, 100)
  assert.ok(!existsSync(join(installed, executable)))
  assert.ok(!existsSync(desktop), 'Owned shortcut was not removed')
  assert.ok(readFileSync(start).equals(unrelated), 'Unrelated shortcut was removed or changed')
  assert.equal(readFileSync(join(data, 'sample'), 'utf8'), 'preserved')
  console.log('NSIS upgrade, reinstall, deleted links, opt-out, final uninstall and shortcut ownership passed')
}

async function main() {
  if (process.platform !== 'win32') return
  const dir = mkdtempSync(join(tmpdir(), 'abf-nsis-upgrade-'))
  try {
    for (const folder of ['DESKTOP', 'SMPROGRAMS']) mkdirSync(join(dir, folder))
    isolate(dir)
    const common = join(dir, 'templates', 'common.nsh')
    writeFileSync(common, '!define ABF_TEST_ONLY\n' + readFileSync(common, 'utf8'))
    await buildFixture(dir, '1.0.0', false)
    await buildFixture(dir, '2.0.0', true)
    execFileSync(require('electron'), [__filename, dir, '--user-data-dir=' + join(dir, 'profile')], { stdio: 'inherit', timeout: 135000 })
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
if (process.versions.electron) {
  const { app } = require('electron')
  app.whenReady().then(() => check(process.argv[2])).then(() => app.exit(0), error => { console.error(error); app.exit(1) })
} else main().catch(error => {
  console.error(error)
  // The builder's process exit hooks can reset exitCode after a failed child assertion.
  process.exit(1)
})
