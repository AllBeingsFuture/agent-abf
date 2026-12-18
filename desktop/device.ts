import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { macPath } from './discovery.js'

import type { Device, DeviceList } from './shared.js'
type Platform = Device['platform']
type Run = (platform: Platform, args: string[]) => Promise<Buffer>
const exec = promisify(execFile)
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const serial = /^emulator-[0-9]{4,5}$/
const names = { ios: 'iOS Simulator', android: 'Android Emulator' }

// The Xcode simctl wrapper can run first-launch installation itself. Only use
// an already installed CoreSimulator runtime, never bootstrap Xcode on a scan.
function executable(platform: Platform) {
  const paths = platform === 'ios' ? [
    '/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Resources/bin/simctl',
    '/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/Resources/bin/simctl',
  ] : [
    ...[process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(homedir(), 'Library/Android/sdk')]
      .flatMap(p => p && isAbsolute(p) ? [join(p, 'platform-tools/adb')] : []),
    ...macPath().split(':').map(dir => join(dir, 'adb')),
  ]
  return paths.find(path => {
    try { accessSync(path, constants.X_OK); return statSync(path).isFile() } catch { return false }
  })
}
const run: Run = async (platform, args) => {
  const file = executable(platform)
  if (!file) throw Error(platform === 'ios' ? '请先在 Xcode 中完成 iOS 模拟器安装。'
    : '未找到 adb，请安装 Android SDK Platform Tools。')
  const env = { ...process.env, PATH: macPath() }
  for (const key of ['ADB_SERVER_SOCKET', 'ANDROID_ADB_SERVER_ADDRESS', 'ANDROID_ADB_SERVER_PORT',
    'ANDROID_SERIAL', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE']) delete (env as NodeJS.ProcessEnv)[key]
  try {
    const { stdout } = await exec(file, args, { cwd: homedir(), env, timeout: 10000,
      maxBuffer: 20 * 1024 * 1024, encoding: 'buffer', killSignal: 'SIGKILL' })
    return stdout
  } catch { throw Error(names[platform] + ' 连接失败，请检查开发工具和模拟器状态。') }
}

export function parseDevices(platform: Platform, text: string): Device[] {
  const devices: Device[] = []
  if (platform === 'ios') {
    const groups = JSON.parse(text).devices
    for (const [runtime, rows] of Object.entries(groups)) {
      if (!/\.iOS-[0-9-]+$/.test(runtime) || !Array.isArray(rows)) continue
      for (const row of rows) {
        if (row?.state !== 'Booted' || row.isAvailable === false || !uuid.test(row.udid) || typeof row.name !== 'string') continue
        const version = runtime.split('.iOS-').pop()?.replaceAll('-', '.')
        devices.push({ platform, serial: row.udid, name: row.name.replace(/[\r\n]/g, '').slice(0, 80) + ' · iOS ' + version })
      }
    }
  } else {
    for (const line of text.split(/\r?\n/)) {
      const [id, status, ...properties] = line.trim().split(/\s+/)
      if (!serial.test(id) || status !== 'device') continue
      const model = properties.find(p => p.startsWith('model:'))?.slice(6, 86).replaceAll('_', ' ')
      devices.push({ platform, serial: id, name: (model || 'Android') + ' · ' + id })
    }
  }
  return devices.slice(0, 24)
}

export async function devicePreview(d: { action: string; platform?: Platform; serial?: string }, execute: Run = run) {
  async function list(platform: Platform) {
    const raw = await execute(platform, platform === 'ios' ? ['list', 'devices', 'booted', '--json'] : ['devices', '-l'])
    try { return parseDevices(platform, raw.toString()) }
    catch { throw Error(names[platform] + ' 未返回有效设备列表。') }
  }
  if (d.action === 'list') {
    if (d.platform !== undefined && d.platform !== 'ios' && d.platform !== 'android') throw Error('未知设备平台。')
    const rows = await Promise.allSettled(d.platform ? [list(d.platform)] : [list('ios'), list('android')])
    return { devices: rows.flatMap(r => r.status === 'fulfilled' ? r.value : []),
      notes: rows.flatMap(r => r.status === 'rejected' ? [r.reason.message] : []) } satisfies DeviceList
  }
  const { platform, serial: id } = d
  if (d.action !== 'capture' || (platform !== 'ios' && platform !== 'android') || typeof id !== 'string' ||
      !(platform === 'ios' ? uuid : serial).test(id)) throw Error('请选择本机模拟器。')
  if (!(await list(platform)).some(x => x.serial === id)) throw Error('模拟器已断开，请重新查找。')
  const data = await execute(platform, platform === 'ios' ? ['io', id, 'screenshot', '--type=png', '-']
    : ['-s', id, 'exec-out', 'screencap', '-p'])
  if (data.length < 33 || data.length > 20 * 1024 * 1024 ||
      !data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) || data.toString('ascii', 12, 16) !== 'IHDR')
    throw Error('未收到有效 PNG 截图。')
  const width = data.readUInt32BE(16), height = data.readUInt32BE(20)
  if (!width || !height || width > 8192 || height > 8192 || width * height > 24000000)
    throw Error('截图尺寸无效或过大。')
  return data
}
