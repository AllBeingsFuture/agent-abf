const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { app, shell } = require('electron')

function quote(value) {
  return value.replaceAll('$', '$$$$').replaceAll('"', '$\\"')
}

app.whenReady().then(() => {
  if (process.platform !== 'win32') {
    console.log('Shortcut migration checks run on Windows only.')
    return
  }
  assert.ok(process.env.ABF_MAKENSIS, 'Set ABF_MAKENSIS to the NSIS makensis.exe used by electron-builder')
  const dir = mkdtempSync(join(tmpdir(), 'abf-shortcut-test-'))
  try {
    const installed = join(dir, '安装目录 with spaces')
    const resources = join(installed, 'resources')
    mkdirSync(resources, { recursive: true })
    const icon = readFileSync('assets/abf.ico')
    const iconName = 'abf-' + createHash('sha256').update(icon).digest('hex').slice(0, 16) + '.ico'
    copyFileSync('assets/abf.ico', join(resources, iconName))
    const target = join(installed, 'abf.exe')
    writeFileSync(target, '')
    const details = {
      target, args: '--example="keep 中文"', cwd: installed,
      description: 'Keep shortcut settings', icon: process.execPath, iconIndex: 0,
      appUserModelId: 'local.abf.relay',
    }
    const desktop = join(dir, '桌面.lnk')
    const startMenu = join(dir, 'Start Menu.lnk')
    const missing = join(dir, 'Deleted by user.lnk')
    for (const path of [desktop, startMenu]) assert.equal(shell.writeShortcutLink(path, 'create', details), true)
    const unrelated = join(dir, 'Other app', 'abf.lnk')
    mkdirSync(join(dir, 'Other app'))
    assert.ok(shell.writeShortcutLink(unrelated, 'create', { ...details, target: process.execPath }))
    const original = readFileSync(unrelated)
    const before = shell.readShortcutLink(desktop)
    const output = join(dir, 'shortcut-migration.exe')
    const source = join(dir, 'test.nsi')
    writeFileSync(source, [
      'Unicode true', 'RequestExecutionLevel user', 'SilentInstall silent',
      '!define APP_EXECUTABLE_FILENAME "abf.exe"',
      'OutFile "' + quote(output) + '"',
      '!define ABF_SHORTCUT_ICON "' + iconName + '"',
      '!include "' + quote(resolve('scripts/windows-installer.nsh')) + '"',
      'Section', 'StrCpy $INSTDIR "' + quote(installed) + '"',
      ...[desktop, startMenu, missing, unrelated].map(path => '!insertmacro ABF_RefreshShortcutIcon "' + quote(path) + '"'),
      'SectionEnd', '',
    ].join('\n'))
    execFileSync(process.env.ABF_MAKENSIS, ['/V2', '/INPUTCHARSET', 'UTF8', source], { stdio: 'pipe' })
    for (let pass = 0; pass < 2; pass++) {
      execFileSync(output, [], { timeout: 20000, stdio: 'pipe' })
      for (const path of [desktop, startMenu]) assert.deepEqual(shell.readShortcutLink(path), {
        ...before, icon: join(resources, iconName), iconIndex: 0,
      })
      assert.ok(readFileSync(unrelated).equals(original), 'A different app with the same link name must not change')
      assert.equal(existsSync(missing), false, 'A deleted shortcut must stay deleted')
    }
    console.log('Native NSIS shortcut migration passed: desktop/start menu, repeated upgrade, Unicode/spaces, preserved target/arguments/cwd/AppUserModelID, deleted shortcuts stay deleted')
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}).then(() => app.exit(0), error => {
  console.error(error)
  if (error.stdout) console.error(error.stdout.toString())
  if (error.stderr) console.error(error.stderr.toString())
  app.exit(1)
})
