import { packager } from '@electron/packager'
import { execFileSync } from 'node:child_process'
import { resolve, join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { globSync, createReadStream, readFileSync, readdirSync } from 'node:fs'

// Use an already verified Mac runtime offline. Fall back to Packager's normal download.
async function cachedElectron() {
  const installed = resolve('node_modules/electron')
  const { version } = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))
  const checksums = JSON.parse(readFileSync(join(installed, 'checksums.json'), 'utf8'))
  const file = 'electron-v' + version + '-darwin-arm64.zip'
  for (const zip of globSync(join(homedir(), 'Library/Caches/electron/*', file))) {
    const hash = createHash('sha256')
    for await (const data of createReadStream(zip)) hash.update(data)
    if (hash.digest('hex') === checksums[file]) return dirname(zip)
  }
}

// Developer builds may also contain local profiles, caches and test fixtures.
// Only package compiler outputs for the current sources.
const expected = globSync('*.{ts,cts}', { cwd: 'desktop' })
  .filter(file => !file.endsWith('.d.ts'))
  .map(file => file.replace(/\.(c?)ts$/, '.$1js'))
  .sort()
const allowed = expected.map(file => file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
const [dir] = await packager({
  dir: process.cwd(),
  name: 'abf',
  appBundleId: 'local.abf.relay',
  extendInfo: { NSMicrophoneUsageDescription: 'abf 使用麦克风录制语音，录音结束后交给所选语音服务转写为草稿。' },
  out: resolve(process.env.ABF_PACKAGE_OUT || 'release'),
  platform: 'darwin',
  arch: 'arm64',
  overwrite: true,
  asar: false,
  prune: true,
  electronZipDir: process.env.ELECTRON_ZIP_DIR || await cachedElectron(),
  icon: resolve('assets/abf.icns'),
  ignore: [
    /^\/(?!(?:(?:node_modules|dist|build)(?:\/|$)|package\.json$))/,
    new RegExp('^/build/(?!(?:' + allowed + ')$)'),
  ],
})
const app = join(dir, 'abf.app')
const build = join(app, 'Contents/Resources/app/build')
if (JSON.stringify(readdirSync(build).sort()) !== JSON.stringify(expected))
  throw Error('Packaged backend is incomplete or contains unexpected files')
execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
console.log(app)
