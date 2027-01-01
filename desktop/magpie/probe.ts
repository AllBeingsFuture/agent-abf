import childProcess from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { get, type IncomingMessage } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { magpiePage } from './viewPolicy.js'
import { MagpieWeb } from './web.js'

async function gatewayAddress() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  server.close()
  if (!address || typeof address === 'string' || address.port === 3425) throw Error()
  return '127.0.0.1:' + address.port
}

// Make direct requests with no redirects or shared cookies. Never surface a
// candidate's response body, headers or login URL in diagnostics.
async function read(url: string, signal: AbortSignal, cookie?: string, status = 200) {
  const headers = cookie ? { Cookie: cookie } : undefined
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(url, { signal, agent: false, headers }, resolve).on('error', reject)
  })
  let body = ''
  for await (const part of response.setEncoding('utf8')) {
    body += part
    if (body.length > 4 * 1024 * 1024) throw Error()
  }
  if (response.statusCode !== status) throw Error()
  return { body, type: response.headers['content-type'] ?? '' }
}

// The web listener can announce itself just before the gateway starts listening.
async function gatewayInfo(origin: string, signal: AbortSignal) {
  const deadline = performance.now() + 5000
  for (;;) {
    try {
      return JSON.parse((await read(origin, signal)).body)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ECONNREFUSED' || performance.now() + 80 >= deadline) throw error
      await delay(80, undefined, { signal })
    }
  }
}

export async function verifyBuild(file: string, revision: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const home = await mkdtemp(join(tmpdir(), 'abf-magpie-probe-'))
  const web = new MagpieWeb(() => {})
  const check = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  let phase = '命令行版本'
  try {
    const address = await gatewayAddress()
    const config = join(home, '.config')
    // Magpie normally discovers system apps and probes the login shell even
    // with a fresh HOME. Its own test sandbox redirects discovery into HOME.
    const env = {
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
      XDG_CONFIG_HOME: config, XDG_CACHE_HOME: join(home, '.cache'), XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_STATE_HOME: join(home, '.local', 'state'), TMPDIR: home, TMP: home, TEMP: home,
      PATH: join(home, 'bin'), SHELL: join(home, 'no-shell'), NO_COLOR: '1', DO_NOT_TRACK: '1',
      MAGPIE_ADDR: address, MAGPIE_TEST_SANDBOX: home, MAGPIE_NO_ACCOUNTS: '1', MAGPIE_NO_KEYCHAIN: '1',
      MAGPIE_NO_INSTALL: '1', MAGPIE_NO_SHORTCUT: '1', MAGPIE_NO_HANDOVER: '1',
    }
    const version = 'abf-' + revision
    check.throwIfAborted()
    const output = await new Promise<string>((resolve, reject) => {
      childProcess.execFile(file, ['--version'], {
        cwd: home, env, signal: check, windowsHide: true, killSignal: 'SIGKILL', timeout: 15_000, maxBuffer: 64 * 1024,
      }, (error, stdout) => error ? reject(error) : resolve(stdout.trim()))
    })
    if (/^magpie v?([a-z0-9.+_-]{1,80})$/im.exec(output)?.[1] !== version) throw Error()

    phase = '启动'
    await web.start({ file, source: 'managed', config: join(config, 'magpie'), native: undefined }, env, check)
    const page = web.url && magpiePage(web.url)
    const gateway = 'http://' + address
    if (!web.pid || !page || page.origin === gateway || page.origin === 'http://127.0.0.1:3425') throw Error()

    phase = '管理页认证'
    await read(page.origin, check, undefined, 401)
    const html = await read(page.origin, check, page.cookie + '=' + page.key)
    if (!/^text\/html\b/i.test(html.type) || !/<html\b/i.test(html.body) || !/magpie/i.test(html.body)) throw Error()

    phase = '网关身份和版本'
    const info = await gatewayInfo(gateway, check)
    // On Windows the child PID belongs to abf-job.exe, which owns the gateway.
    if (info.name !== 'magpie' || info.version !== version || info.serves !== 'web' ||
        !Number.isSafeInteger(info.pid) || info.pid <= 0 ||
        (process.platform !== 'win32' && info.pid !== web.pid)) throw Error()

    phase = '模型列表'
    const models = JSON.parse((await read(gateway + '/v1/models', check)).body)
    if (models.object !== 'list' || !Array.isArray(models.data) ||
        !models.data.every((m: { id?: unknown } | null) => typeof m?.id === 'string' && m.id.trim())) throw Error()

    phase = 'Codex 模型目录'
    const catalog = JSON.parse((await read(gateway + '/v1/codex/models?client_version=0.166.0', check)).body)
    if (!Array.isArray(catalog.models) ||
        !catalog.models.every((m: { slug?: unknown } | null) => typeof m?.slug === 'string' && m.slug.trim())) throw Error()
    check.throwIfAborted()
    if (!web.pid) throw Error()
  } catch {
    signal.throwIfAborted()
    throw Error('Magpie 新版本验证' + (check.aborted ? '超时' : '失败') + '（' + phase + '）。')
  } finally {
    try { await web.stop() } finally { await rm(home, { recursive: true, force: true, maxRetries: 3 }) }
  }
}
