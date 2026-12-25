// Use disposable packages at the same entry points as the two bundled adapters.
import { mkdirSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pendingStops } from '../build/children.js'

export function offline(dir, args = [], controls = []) {
  const root = join(dir, 'offline-app')
  for (const [id, name] of [['codex', 'codex-acp'], ['claude', 'claude-agent-acp']]) {
    const dist = join(root, 'node_modules', '@agentclientprotocol', name, 'dist')
    mkdirSync(dist, { recursive: true })
    const fixture = new URL(controls.includes(id) ? 'controls-agent.mjs' : 'fake.mjs', import.meta.url)
    writeFileSync(join(dist, 'index.js'), 'process.argv.push(...' + JSON.stringify(args) +
      ')\nvoid import(' + JSON.stringify(fixture.href) + ')\n')
  }
  return root
}

// Like Electron on quit, wait for adapter process trees to release their
// working directories before removing the fixture, especially on Windows.
export async function removeOffline(dir) {
  await pendingStops()
  await rm(dir, { recursive: true, force: true, maxRetries: 4 })
}
