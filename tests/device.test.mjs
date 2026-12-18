import test from 'node:test'
import assert from 'node:assert/strict'
import { devicePreview, parseDevices } from '../build/device.js'

const id = '230aed39-68e3-4ffd-8878-3715973daa15'
const ios = JSON.stringify({ devices: {
  'com.apple.CoreSimulator.SimRuntime.iOS-18-4': [
    { udid: id, state: 'Booted', name: 'iPhone' }, { udid: id, state: 'Shutdown', name: 'off' },
    { udid: id, state: 'Booted', name: 'invalid', isAvailable: false },
    { udid: 'booted', state: 'Booted', name: 'all' },
  ], 'com.apple.CoreSimulator.SimRuntime.watchOS-11-2': [{ udid: id, state: 'Booted', name: 'watch' }],
} })
const android = 'List of devices attached\nemulator-5554 device product:sdk model:Pixel_7\nemulator-5556 offline\nphysical device\n127.0.0.1:5555 device\n'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5+nv8AAAAASUVORK5CYII=', 'base64')

test('lists only booted iOS and connected Android emulators, each platform fails independently', async () => {
  assert.deepEqual(parseDevices('ios', ios), [{ platform: 'ios', name: 'iPhone · iOS 18.4', serial: id }])
  const result = await devicePreview({ action: 'list' }, async platform => {
    if (platform === 'android') return Buffer.from(android)
    throw Error('no Xcode')
  })
  assert.deepEqual(result, { notes: ['no Xcode'], devices: [
    { platform: 'android', serial: 'emulator-5554', name: 'Pixel 7 · emulator-5554' },
  ] })
})

test('validates the selected device again, pins the screenshot target and rejects invalid bytes', async () => {
  const calls = []
  const fake = async (platform, args) => {
    calls.push(args)
    if (args[0] === 'list') return Buffer.from(ios)
    if (args[0] === 'devices') return Buffer.from(android)
    return png
  }
  const d = { action: 'capture', platform: 'android', serial: 'emulator-5554' }
  for (const serial of ['-a', id, 'emulator-5556', 'device', '127.0.0.1:5555'])
    await assert.rejects(devicePreview({ ...d, serial }, fake))
  assert.ok(calls.every(args => args[0] === 'devices'))
  assert.deepEqual(await devicePreview(d, fake), png)
  assert.deepEqual(calls.at(-1), ['-s', 'emulator-5554', 'exec-out', 'screencap', '-p'])
  assert.deepEqual(await devicePreview({ ...d, platform: 'ios', serial: id }, fake), png)
  assert.deepEqual(calls.at(-1), ['io', id, 'screenshot', '--type=png', '-'])
  await assert.rejects(devicePreview(d, async (_, args) => Buffer.from(args[0] === 'devices' ? android : 'not PNG')), /PNG/)
  const huge = Buffer.from(png)
  huge.writeUInt32BE(100000, 16)
  await assert.rejects(devicePreview(d, async (_, args) => args[0] === 'devices' ? Buffer.from(android) : huge), /尺寸/)
})
