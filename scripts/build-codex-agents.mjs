// Ship one portable Rust build. End users and Windows packagers need no Rust installation.
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const cwd = 'native/codex-agents'
const target = 'wasm32-unknown-unknown'
const binary = 'codex_agents.wasm'
if (process.argv.includes('--compile')) {
  execFileSync('cargo', ['build', '--release', '--target', target, '--locked'], { cwd, stdio: 'inherit' })
  copyFileSync(join(cwd, 'target', target, 'release', binary), join(cwd, binary))
  chmodSync(join(cwd, binary), 0o644)
}
mkdirSync('build', { recursive: true })
copyFileSync(join(cwd, binary), join('build', binary))
for (const file of ['LICENSE', 'NOTICE']) copyFileSync(join(cwd, file), join('build', 'codex-agents.' + file))
