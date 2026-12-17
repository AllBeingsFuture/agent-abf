import { packager } from '@electron/packager'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'
const [dir] = await packager({
  dir: process.cwd(),
  name: 'abf',
  appBundleId: 'local.abf.relay',
  out: resolve('release'),
  platform: 'darwin',
  arch: 'arm64',
  overwrite: true,
  asar: false,
  prune: true,
  electronZipDir: process.env.ELECTRON_ZIP_DIR || undefined,
  icon: resolve('assets/relay.icns'),
  ignore: [
    /^\/(?:src|desktop|tests|assets|scripts|release|\.git)(?:\/|$)/,
    /^\/(?:index\.html|[^/]*\.md|[^/]*\.ts|[^/]*\.mjs|tsconfig.*|package-lock\.json)$/,
  ],
})
const app = join(dir, 'abf.app')
execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
console.log(app)
