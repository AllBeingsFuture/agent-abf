import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, open, readdir, realpath, rename, rm } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const windows = process.platform === 'win32'
const binary = windows ? 'go.exe' : 'go'
const os = windows ? 'windows' : process.platform
const arch = process.arch === 'x64' ? 'amd64' : process.arch
const archiveLimit = 256 * 1024 * 1024
const catalog = 'https://go.dev/dl/?mode=json'
type Version = [number, number, number]
type Progress = (received: number, total: number) => void
interface Archive { version: string; numbers: Version; filename: string; size: number; sha256: string }

function parse(version: string): Version | undefined {
  const parts = /^(\d{1,6})\.(\d{1,6})(?:\.(\d{1,6}))?$/.exec(version)
  if (parts) return [+parts[1], +parts[2], +(parts[3] ?? 0)]
}

function compare(a: Version, b: Version) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

// Prevent version probes from selecting another toolchain or inheriting workspace settings.
async function installed(path: string, home: string, signal: AbortSignal, managedRoot?: string) {
  signal.throwIfAborted()
  if (!existsSync(path)) return
  try {
    const file = await realpath(path)
    // System Go is often symlinked. Private toolchains should contain their own executable.
    if (managedRoot && file !== join(await realpath(managedRoot), relative(managedRoot, path))) return
    const { stdout } = await execute(file, ['version'], {
      cwd: dirname(file), signal, timeout: 5000, maxBuffer: 4096, windowsHide: true,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home,
        XDG_CONFIG_HOME: home, APPDATA: home, LOCALAPPDATA: home,
        GOENV: 'off', GOWORK: 'off', GOTOOLCHAIN: 'local',
      },
    })
    signal.throwIfAborted()
    const match = /^go version go([\d.]+) \w+\/\w+$/.exec(stdout.trim())
    const version = match && parse(match[1])
    if (version) return { file, version }
  } catch {
    signal.throwIfAborted()
  }
}

function systemPaths() {
  const dirs = (process.env.PATH ?? '').split(delimiter)
  if (windows) dirs.push(join(process.env.ProgramFiles || 'C:\\Program Files', 'Go', 'bin'))
  else dirs.push('/usr/local/go/bin', '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin')
  return new Set(dirs.filter(p => isAbsolute(p) && resolve(p) !== process.cwd() && !/[\\/]node_modules[\\/]/i.test(p)))
}

async function read(url: string, signal: AbortSignal, limit: number, write: (chunk: Uint8Array) => void | Promise<void>) {
  signal.throwIfAborted()
  const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' })
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel()
    throw Error('Go 下载失败 (HTTP ' + response.status + ')')
  }
  const reader = response.body.getReader()
  let received = 0
  try {
    if (Number(response.headers.get('content-length')) > limit) throw Error('Go 下载文件过大')
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      signal.throwIfAborted()
      received += value.length
      if (received > limit) throw Error('Go 下载文件过大')
      await write(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function choose(required: Version, signal: AbortSignal): Promise<Archive> {
  const chunks: Uint8Array[] = []
  await read(catalog, AbortSignal.any([signal, AbortSignal.timeout(20_000)]), 1024 * 1024, chunk => { chunks.push(chunk) })
  const list: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!Array.isArray(list)) throw Error('Go 官方版本清单无效')
  const candidates: Archive[] = []
  for (const release of list) {
    if (release?.stable !== true || typeof release.version !== 'string' || !release.version.startsWith('go') || !Array.isArray(release.files)) continue
    const version = parse(release.version.slice(2))
    if (!version || compare(version, required) < 0) continue
    const filename = release.version + '.' + os + '-' + arch + (windows ? '.zip' : '.tar.gz')
    for (const file of release.files) {
      if (file?.kind !== 'archive' || file.os !== os || file.arch !== arch || file.version !== release.version || file.filename !== filename ||
          typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(file.sha256) || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > archiveLimit) continue
      candidates.push({ version: release.version, numbers: version, filename, size: file.size, sha256: file.sha256.toLowerCase() })
    }
  }
  const preferred = (v: Version) => Number(v[0] === required[0] && v[1] === required[1])
  candidates.sort((a, b) => preferred(b.numbers) - preferred(a.numbers) || compare(b.numbers, a.numbers))
  if (!candidates.length) throw Error('Go 官方清单中没有适用于 ' + os + '/' + arch + ' 的兼容稳定版')
  return candidates[0]
}

async function download(archive: Archive, path: string, signal: AbortSignal, progress: Progress) {
  const handle = await open(path, 'wx', 0o600)
  try {
    const hash = createHash('sha256')
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)])
    let received = 0, last = 0
    // go.dev/dl/<filename> redirects here. Build the exact official URL and reject any further redirects.
    await read('https://dl.google.com/go/' + archive.filename, deadline, archive.size, async chunk => {
      await handle.writeFile(chunk)
      hash.update(chunk)
      received += chunk.length
      if (received === archive.size || Date.now() - last >= 100) {
        last = Date.now()
        progress(received, archive.size)
      }
    })
    deadline.throwIfAborted()
    if (received !== archive.size || hash.digest('hex') !== archive.sha256) throw Error('Go 文件大小或 SHA-256 校验失败')
  } finally {
    await handle.close()
  }
}

export async function goToolchain(dir: string, required: string, signal: AbortSignal, progress: Progress): Promise<string> {
  const minimum = parse(required)
  if (!minimum) throw Error('go.mod 中的 Go 版本无效')
  signal.throwIfAborted()
  const cache = resolve(dir, 'toolchain')
  const home = resolve(dir, 'cache', 'home')
  for (const folder of systemPaths()) {
    const go = await installed(join(folder, binary), home, signal)
    if (go && compare(go.version, minimum) >= 0) return go.file
  }
  await mkdir(cache, { recursive: true, mode: 0o700 })
  const cached = (await readdir(cache, { withFileTypes: true })).flatMap(entry => {
    const version = entry.isDirectory() && entry.name.startsWith('go') && parse(entry.name.slice(2))
    return version ? [{ name: entry.name, version }] : []
  }).sort((a, b) => compare(b.version, a.version))
  for (const entry of cached) {
    if (compare(entry.version, minimum) < 0) continue
    const go = await installed(join(cache, entry.name, 'bin', binary), home, signal, cache)
    if (go && compare(go.version, entry.version) === 0) return go.file
  }
  const archive = await choose(minimum, signal)
  const stage = await mkdtemp(join(cache, '.install-'))
  try {
    const path = join(stage, archive.filename)
    await download(archive, path, signal, progress)
    const tar = windows ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') :
      existsSync('/usr/bin/tar') ? '/usr/bin/tar' : '/bin/tar'
    await execute(tar, ['-xf', path, '-C', stage], {
      cwd: stage, signal, timeout: 180_000, windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, PATH: windows ? dirname(tar) : '/usr/bin:/bin' },
    })
    const extracted = join(stage, 'go')
    const go = await installed(join(extracted, 'bin', binary), home, signal, stage)
    if (!go || compare(go.version, archive.numbers) !== 0) throw Error('Go 解压后的版本校验失败')
    const destination = join(cache, archive.version)
    signal.throwIfAborted()
    if (existsSync(destination)) {
      const current = await installed(join(destination, 'bin', binary), home, signal, cache)
      if (current && compare(current.version, go.version) === 0) return current.file
      await rename(destination, join(stage, 'replaced'))
    }
    await rename(extracted, destination)
    // Retain at most one previous Go install. Never remove unrelated cache entries.
    for (const old of cached.filter(entry => entry.name !== archive.version).slice(1)) {
      await rm(join(cache, old.name), { recursive: true, force: true }).catch(() => {})
    }
    return await realpath(join(destination, 'bin', binary))
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}
