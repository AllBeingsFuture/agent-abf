import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { buildSource, goRequirement, repository, validRevision } from '../build/magpie/source.js'
import { desktopLauncher, publishBuild, retireBuild } from '../build/magpie/versions.js'
import { findMagpie, managedDesktop, managedFile, magpieEnv } from '../build/magpie/installation.js'
import { windowsOverlay } from '../build/magpie/desktop.js'

const a = 'a'.repeat(40), b = 'b'.repeat(40)
function workspace(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'abf magpie source ')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function add(file, contents) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, contents, { mode: 0o700 })
  return file
}

test('source installs use the official module, go directive and a full immutable commit', async () => {
  assert.equal(repository, 'https://github.com/yetone/magpie')
  assert.equal(goRequirement('module github.com/yetone/magpie\r\n\r\ngo 1.26.12\r\n'), '1.26.12')
  assert.throws(() => goRequirement('module github.com/another/magpie\ngo 1.26.12'))
  assert.throws(() => goRequirement('module github.com/yetone/magpie\ngo 1.26.0 -exec cmd'))
  assert.equal(validRevision(a), true)
  for (const invalid of ['main', 'a'.repeat(39), a + '0', '--help', '../' + a, null]) {
    assert.equal(validRevision(invalid), false)
    await assert.rejects(buildSource('', invalid, new AbortController().signal, () => assert.fail()), /提交无效/)
  }
})

test('a verified replacement can repair an incomplete install without removing the fallback', async t => {
  const dir = workspace(t), target = join(dir, 'versions', a)
  const staging = join(dir, 'build', 'app')
  add(join(target, 'LICENSE'), 'previous')
  add(managedFile(staging), 'updated')
  const fallback = add(managedFile(join(dir, 'versions', b)), 'fallback')
  await publishBuild(staging, target)
  assert.equal(readFileSync(findMagpie(dir, a).file, 'utf8'), 'updated')
  assert.equal(readFileSync(fallback, 'utf8'), 'fallback')
  await assert.rejects(publishBuild(join(dir, 'missing'), target))
  assert.equal(readFileSync(findMagpie(dir, a).file, 'utf8'), 'updated')
  await retireBuild(target)
  assert.equal(existsSync(target), false)
})

test('neither a refresh nor old-version cleanup may remove a portable profile or unknown file', async t => {
  const dir = workspace(t), output = join(dir, 'stage')
  add(managedFile(output), 'new')
  for (const [i, name] of ['.portable', 'data/settings.json', 'desktop/data/history', 'magpie.app/custom', 'user-file'].entries()) {
    const root = join(dir, 'versions', String(i))
    const keep = add(join(root, name), 'retain')
    await assert.rejects(publishBuild(output, root), /保留/)
    await retireBuild(root)
    assert.equal(readFileSync(keep, 'utf8'), 'retain')
  }
})

test('the macOS launcher alias follows the chosen desktop revision', { skip: process.platform !== 'darwin' }, t => {
  const dir = workspace(t)
  for (const version of [a, b, a]) {
    const file = add(managedFile(join(dir, 'versions', version), true), version)
    const app = findMagpie(dir, version)
    assert.equal(managedDesktop(app), true)
    assert.equal(realpathSync(desktopLauncher(dir, app)), file)
  }
})

test('the Windows overlay uses the upstream no-op handler without changing its source', async t => {
  const dir = workspace(t), tree = join(dir, 'source'), gui = join(tree, 'internal', 'gui')
  const windows = add(join(gui, 'scheme_windows.go'), 'default registration')
  add(join(gui, 'scheme_other.go'), '//go:build !windows && !linux\npackage gui\nfunc registerScheme() error { return nil }')
  const arg = await windowsOverlay(tree, dir)
  const { Replace } = JSON.parse(readFileSync(arg.slice('-overlay='.length), 'utf8'))
  assert.match(readFileSync(Replace[windows], 'utf8'), /^package gui/)
  assert.equal(readFileSync(windows, 'utf8'), 'default registration')
})

test('web and desktop launches drop inherited public bindings, credentials and feeds', t => {
  const keys = ['MAGPIE_ADDR', 'MAGPIE_UPDATE_FEED', 'MAGPIE_WEB_KEY', 'MAGPIE_WEB_URL', 'ABF_CODEX_API_KEY',
    'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY']
  for (const key of keys) {
    const original = process.env[key]
    process.env[key] = 'test-only'
    t.after(() => { if (original == null) delete process.env[key]; else process.env[key] = original })
  }
  const env = magpieEnv()
  for (const key of keys) assert.equal(env[key], undefined)
  assert.equal(env.MAGPIE_NO_INSTALL, '1')
  assert.equal(env.MAGPIE_NO_SHORTCUT, '1')
})
