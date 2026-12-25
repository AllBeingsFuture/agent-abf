import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import QRCode from 'qrcode'
import { config, relay } from '../relay-server/src/server.ts'
import { Engine } from '../build/engine.js'
import { MobileService } from '../build/mobile/service.js'
import { random } from '../build/mobile/protocol.js'
import { offline } from './offline.mjs'

test('Swift URLSession + CryptoKit client connects to the actual desktop and relay', {
  skip: process.platform !== 'darwin', timeout: 90000,
}, async t => {
  const dir = mkdtempSync(resolve('build/mobile-swift-'))
  const bin = join(dir, 'probe')
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  await promisify(execFile)('swiftc', ['-D','DEBUG','-module-cache-path',resolve('build/SwiftCache'),
    'ios/abfMobile/Client.swift','ios/abfMobile/Protocol.swift','ios/Integration/ClientProbe.swift','-o',bin])
  const token = random(32), server = relay(config({HOST_TOKEN:token}))
  server.server.listen(0, '127.0.0.1')
  await once(server.server,'listening')
  const url = 'ws://127.0.0.1:' + server.server.address().port + '/v1/relay'
  process.env.GIT_CEILING_DIRECTORIES = dir
  const path = join(dir,'project')
  mkdirSync(path)
  let mobile, qr
  const engine = new Engine(dir, offline(dir, [], ['codex']), process.execPath, ()=>mobile?.changed())
  t.after(async () => {
    mobile?.close(); server.close(); engine.shutdown()
    await delay(100)
    engine.db.close()
  })
  const id = await engine.command('add',{path})
  mobile = new MobileService(engine, { read:()=>{}, save:()=>{} }, true, ()=>{})
  const original = QRCode.toDataURL
  t.mock.method(QRCode,'toDataURL',(data,options) => { qr=data; return original(data,options) })
  await mobile.local({action:'enabled',value:true})
  await mobile.local({action:'configure',url,token})
  await mobile.local({action:'grant',id,value:'control'})
  await mobile.local({action:'pair'})
  const status = () => mobile.local({action:'status'})
  for (let i=0; i<100 && !(await status()).pairing?.qr; i++) await delay(25)
  assert.ok((await status()).pairing?.qr)
  // A network interruption before the phone joins must not require another scan.
  server.server.once('upgrade', (_request, socket) => socket.destroy())
  const result = promisify(execFile)(bin, [], { timeout:40000 })
  result.child.stdin.end(qr+'\n')
  const timer = setInterval(async () => {
    const {pairing} = await status()
    if (pairing?.code && !pairing.approving) await mobile.local({action:'approve',code:pairing.code})
  }, 50)
  try {
    const {stdout} = await result
    assert.match(stdout, /Swift loopback passed/)
    assert.equal(engine.state.tasks.length,1)
    assert.ok(engine.state.tasks[0].messages.filter(m => m.role === 'user' && m.text === 'Unconfirmed follow-up').length <= 1)
    assert.equal(engine.state.tasks[0].workflow.codexMode, 'agent-full-access')
  } catch (error) {
    assert.fail(error.stdout || error.message)
  } finally { clearInterval(timer) }
})
