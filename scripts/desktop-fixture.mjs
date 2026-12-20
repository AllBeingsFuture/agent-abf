import { existsSync, mkdirSync, cpSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright-core'
import { offline } from '../tests/offline.mjs'

export async function launch(dir, env = {}, args = []) {
  const root = offline(dir, args)
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'abf-test', type: 'module', main: 'build/main.js' }))
  cpSync('dist', join(root, 'dist'), { recursive: true })
  mkdirSync(join(root, 'build'), { recursive: true })
  for (const file of readdirSync('desktop').filter(name => /\.c?ts$/.test(name) && !name.endsWith('.d.ts'))) {
    const output = file.replace(/\.(c?)ts$/, '.$1js')
    cpSync(join('build', output), join(root, 'build', output))
  }
  for (const name of ['smol-toml', 'toml-eslint-parser', 'jsonc-parser', '@agentclientprotocol/sdk'])
    if (!existsSync(join(root, 'node_modules', name))) symlinkSync(resolve('node_modules', name), join(root, 'node_modules', name), 'dir')
  return _electron.launch({
    executablePath: resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [root],
    env: { ...process.env, ...env, RELAY_DATA: dir },
    timeout: 20000,
  })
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
