// Run after npm run build. Stage npm ci --omit=dev --ignore-scripts --os=<os>
// --cpu=<cpu> --libc=glibc in a separate directory with both package manifests.
// Pass its path, the Electron platform, and the architecture as arguments.
import { packager } from '@electron/packager'
import { resolve, join } from 'node:path'
import { cpSync, existsSync, globSync, mkdirSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const [, , stage, platform, arch] = process.argv
if (!stage || !['linux', 'darwin', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch))
  throw Error('Expected a staging directory, platform and architecture')
const native = join(stage, 'node_modules')
for (const name of ['@openai/codex', '@anthropic-ai/claude-agent-sdk']) {
  if (!existsSync(join(native, name + '-' + platform + '-' + arch, 'package.json')))
    throw Error('Missing native package for ' + name)
}
const dir = join(stage, 'input')
mkdirSync(dir)
cpSync('package.json', join(dir, 'package.json'))
cpSync(native, join(dir, 'node_modules'), { recursive: true, verbatimSymlinks: true })
cpSync('dist', join(dir, 'dist'), { recursive: true })
mkdirSync(join(dir, 'build'))
for (const source of globSync('*.{ts,cts}', { cwd: 'desktop' })) {
  if (source.endsWith('.d.ts')) continue
  const file = source.replace(/\.(c?)ts$/, '.$1js')
  cpSync(join('build', file), join(dir, 'build', file))
}
const [out] = await packager({
  dir, name: 'abf', appBundleId: 'local.abf.relay', platform, arch,
  out: resolve(process.env.ABF_PACKAGE_OUT || 'release'),
  electronVersion: JSON.parse(readFileSync('package.json')).devDependencies.electron,
  electronZipDir: process.env.ELECTRON_ZIP_DIR,
  prune: false, asar: false,
  icon: platform === 'darwin' ? resolve('assets/relay.icns') : process.env.ABF_ICON,
})
if (platform === 'darwin') {
  const app = join(out, 'abf.app')
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app])
  execFileSync('codesign', ['--verify', '--deep', '--strict', app])
}
console.log(out)
