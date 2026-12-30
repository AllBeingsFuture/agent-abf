import { existsSync, mkdirSync, cpSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { offline } from '../tests/offline.mjs'

export function checkWindowSize({ area, size }) {
  if (process.platform !== 'win32') return assert.deepEqual(size, [1030, 650])
  const width = Math.min(area.width - 16, 1180)
  const height = Math.min(area.height - 16, 780)
  assert.ok(size[0] <= area.width && size[1] <= area.height, 'Window must fit the work area')
  // A 125% display can add up to 5 DIP to the native frame at startup.
  assert.ok(Math.abs(size[0] - width) <= 8 && Math.abs(size[1] - height) <= 8)
}

export async function launch(dir, env = {}, args = [], { notifications = false, scaleFactor } = {}) {
  const root = offline(dir, args)
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'abf-test', type: 'module', main: 'build/main.js' }))
  cpSync('dist', join(root, 'dist'), { recursive: true })
  mkdirSync(join(root, 'build'), { recursive: true })
  for (const file of readdirSync('desktop', { recursive: true }).filter(name => /\.c?ts$/.test(name) && !name.endsWith('.d.ts'))) {
    const output = file.replace(/\.(c?)ts$/, '.$1js')
    cpSync(join('build', output), join(root, 'build', output))
  }
  cpSync('build/codex_agents.wasm', join(root, 'build/codex_agents.wasm'))
  if (process.platform === 'win32') cpSync('build/abf-job.exe', join(root, 'build/abf-job.exe'))
  for (const name of ['qrcode', 'ws', 'smol-toml', 'toml-eslint-parser', 'jsonc-parser', 'diff', 'ignore', 'fflate', 'saxes', 'rtf-parser', 'unpdf', 'selfsigned', '@agentclientprotocol/sdk', 'codex-live-compact'])
    if (!existsSync(join(root, 'node_modules', name))) symlinkSync(resolve('node_modules', name), join(root, 'node_modules', name), process.platform === 'win32' ? 'junction' : 'dir')
  const app = await _electron.launch({
    executablePath: electron,
    args: scaleFactor ? ['--force-device-scale-factor=' + scaleFactor, root] : [root],
    env: { ...process.env, ...env, RELAY_DATA: dir },
    timeout: 20000,
  })
  // Offline workflows can complete dozens of turns. Keep them off the user's desktop.
  if (!notifications) {
    const page = await app.firstWindow()
    await page.waitForFunction(() => !!window.relay)
    await page.evaluate(() => window.relay.call('notifications', { key: 'enabled', value: false }))
  }
  return app
}

// Workspace UI tests need a project, not a standalone chat.
export async function addFolder(app, page, dir) {
  const path = join(dir, 'sample')
  mkdirSync(path)
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, path)
  return page.evaluate(() => window.relay.call('add'))
}

export async function openProjectSession(page, project, title) {
  const group = page.locator('.projectGroup').filter({ has: page.locator('.projectName').getByText(project, { exact: true }) })
  const toggle = group.locator('.projectName')
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
  await group.locator('.sidebarSession').getByText(title, { exact: true }).click()
}

export async function waitForPhase(page, phase = 'review') {
  const started = Date.now()
  while (true) {
    const tasks = await page.evaluate(async () => (await window.relay.call('state')).tasks)
    if (tasks.length && tasks.every(t => t.phase === phase)) return
    if (Date.now() - started > 12000) throw Error('Unexpected tasks: ' + JSON.stringify(tasks.map(t => [t.phase, t.error])))
    await new Promise(resolve => setTimeout(resolve, 40))
  }
}
