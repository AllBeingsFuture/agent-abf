import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import electron from 'electron'
import { compactStatus, prepareCompact } from '../build/liveCompact.js'
import { launch, openProjectSession, waitForPhase } from './desktop-fixture.mjs'

if (process.platform !== 'win32') process.exit(0)
const dir = mkdtempSync(join(tmpdir(), 'abf-win-用量 '))
const env = { HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, CODEX_HOME: dir, CODEX_CONFIG: '{}' }
const settings = { enabled: true, preset: 'latest' }
const scaleFactor = Number(process.env.ABF_WINDOWS_SCALE) || 1
const app = await launch(dir, env, ['--workspace-edits', '--report-usage'], { scaleFactor })
try {
  // Use the bundled hook and the same session id as the offline adapter.
  const runtime = prepareCompact(electron, env, settings)
  const hook = JSON.parse(runtime.config).hooks.PreToolUse[0].hooks[0].command
  const options = { cwd: dir, encoding: 'utf8', timeout: 15000, env: { ...process.env, ...env } }
  writeFileSync(join(dir, 'output.log'), '导航栏测试通过\n'.repeat(4000))
  const input = JSON.stringify({ cwd: dir, session_id: 'test', hook_event_name: 'PreToolUse',
    permission_mode: 'bypassPermissions', tool_name: 'Bash', tool_input: { command: "[Console]::Write([IO.File]::ReadAllText('output.log'))" } })
  const result = JSON.parse(execFileSync('cmd.exe', ['/d', '/s', '/c', hook], { ...options, input }))
  const command = result.hookSpecificOutput.updatedInput.command
  const preview = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], options)
  assert.match(preview, /\[shadow:ingress:/)
  const status = () => compactStatus(runtime, 'test')
  assert.ok(status().estimatedTokens > 0)

  const page = await app.firstWindow()
  assert.equal(await page.evaluate(() => devicePixelRatio), scaleFactor)
  page.setDefaultTimeout(8000)
  const call = (op, data) => page.evaluate(([op, data]) => window.relay.call(op, data), [op, data])
  const resize = (width, height) => app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width, height])
  const folder = join(dir, '桌面客户端')
  mkdirSync(folder)
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, folder)
  await resize(1180, 930)
  const project = await call('add')
  await call('liveCompact', settings)
  await call('create', { project, agent: 'codex', title: '导航栏验证', text: '整理导航栏的改动和验证结果。' })
  await waitForPhase(page)
  await openProjectSession(page, '桌面客户端', '导航栏验证')
  await page.locator('.replyCode').waitFor()
  const bar = page.getByRole('group', { name: '会话用量' })
  const usage = await bar.innerText()
  for (const value of ['tok/s', '缓存命中 75%', '19%', '约省 ']) assert.ok(usage.includes(value), usage)
  async function check(name) {
    await page.mouse.move(600, 100)
    assert.ok(await bar.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().bottom <= innerHeight))
    if (process.env.ABF_UI_DIR) await page.screenshot({ path: join(process.env.ABF_UI_DIR, name + '.png'), scale: 'css', animations: 'disabled' })
  }
  await check('usage-full')
  assert.doesNotMatch(usage, /归档|暂停|128K/)
  const details = page.locator('#usageDetails:popover-open')
  async function checkDetails(name) {
    await bar.getByRole('button').click()
    await details.waitFor()
    assert.ok(await details.evaluate(el => {
      const r = el.getBoundingClientRect()
      return r.top > 0 && r.left >= 0 && r.right <= innerWidth && r.bottom < document.querySelector('.usageBar').getBoundingClientRect().top
    }))
    const text = await details.innerText()
    for (const metric of ['24.2K / 128K tok', '缓存命中', '75%', '累计预计节省', '已归档', '归档输出缩减', '1 次']) assert.ok(text.includes(metric), text)
    await check(name)
    await page.keyboard.press('Escape')
    await details.waitFor({ state: 'hidden' })
  }
  await checkDetails('usage-detail')
  async function setPaused(paused) {
    await page.getByRole('button', { name: '管理会话 导航栏验证' }).click()
    await page.locator('.projectMenu:popover-open').getByText((paused ? '暂停' : '恢复') + '工具输出压缩').click()
    await bar.getByText('压缩已暂停').waitFor({ state: paused ? 'visible' : 'hidden' })
    assert.equal(status().frozen, paused)
  }
  await setPaused(true)
  await setPaused(false)
  await resize(1030, 680)
  await page.getByTitle('打开侧聊').click()
  await page.waitForFunction(() => document.querySelector('.usageBar').clientWidth < 540)
  await check('usage-narrow')
  assert.equal(await bar.innerText(), '19%')
  await checkDetails('usage-narrow-detail')
  console.log('Windows usage details, menu pause/resume and narrow layout OK:', usage.replaceAll('\n', ' '))
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
}
