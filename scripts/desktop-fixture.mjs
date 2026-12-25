import { existsSync, mkdirSync, cpSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import electron from 'electron'
import { _electron } from 'playwright-core'
import { offline } from '../tests/offline.mjs'

export async function launch(dir, env = {}, args = [], { notifications = false } = {}) {
  const root = offline(dir, args)
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'abf-test', type: 'module', main: 'build/main.js' }))
  cpSync('dist', join(root, 'dist'), { recursive: true })
  mkdirSync(join(root, 'build'), { recursive: true })
  for (const file of readdirSync('desktop').filter(name => /\.c?ts$/.test(name) && !name.endsWith('.d.ts'))) {
    const output = file.replace(/\.(c?)ts$/, '.$1js')
    cpSync(join('build', output), join(root, 'build', output))
  }
  for (const name of ['smol-toml', 'toml-eslint-parser', 'jsonc-parser', 'ignore', 'fflate', 'saxes', 'rtf-parser', 'unpdf', 'selfsigned', '@agentclientprotocol/sdk', 'codex-live-compact'])
    if (!existsSync(join(root, 'node_modules', name))) symlinkSync(resolve('node_modules', name), join(root, 'node_modules', name), 'dir')
  const app = await _electron.launch({
    executablePath: electron,
    args: [root],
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

export async function waitForPhase(page, phase = 'review') {
  const started = Date.now()
  while (true) {
    const tasks = await page.evaluate(async () => (await window.relay.call('state')).tasks)
    if (tasks.length && tasks.every(t => t.phase === phase)) return
    if (Date.now() - started > 12000) throw Error('Unexpected tasks: ' + JSON.stringify(tasks.map(t => [t.phase, t.error])))
    await new Promise(resolve => setTimeout(resolve, 40))
  }
}
