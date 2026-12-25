import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import QRCode from 'qrcode'
import { config, relay } from '../relay-server/src/server.ts'
import { Engine } from '../build/engine.js'
import { MobileService } from '../build/mobile/service.js'
import { MobileAPI } from '../build/mobile/api.js'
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
  const engine = new Engine(dir, offline(dir, ['--echo-images'], ['codex']), process.execPath, ()=>mobile?.changed())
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
  const reads = []
  const handle = MobileAPI.prototype.handle
  t.mock.method(MobileAPI.prototype, 'handle', function (request) {
    if (request.op === 'task.get') reads.push(request)
    return handle.call(this, request)
  })
  let streamReads, pushedWithoutRead = false, toolReads, toolPushedWithoutRead = false
  const lines = createInterface({ input: result.child.stdout })
  lines.on('line', line => {
    const task = engine.state.tasks[0]
    if (line === 'stream-ready') {
      task.phase = 'running'
      task.messages.push({ role: 'agent', text: 'Live partial A' })
      engine.save()
    } else if (line === 'stream-first') {
      // Let the phase-transition refresh finish before testing the next chunk.
      setTimeout(() => {
        streamReads = reads.length
        task.messages.at(-1).text = 'Live partial B'
        engine.save()
      }, 200)
    } else if (line === 'stream-second') {
      pushedWithoutRead = reads.length === streamReads
      task.messages.push({role:'tool',toolKind:'execute',text:'git status --short · 执行中',output:'step 1'})
      // An earlier tool may keep producing output after a later reply starts.
      task.messages.push({role:'agent',text:'Checking the command output.'})
      engine.save()
    } else if (line === 'tool-first') {
      toolReads = reads.length
      task.messages.findLast(m => m.role === 'tool').output = 'step 2'
      engine.save()
    } else if (line === 'tool-output') {
      toolPushedWithoutRead = reads.length === toolReads
      task.messages.findLast(m => m.role === 'tool').text = 'git status --short · 完成'
      task.messages.at(-1).text = 'Live partial B complete'
      task.phase = 'review'
      engine.save()
    }
  })
  t.after(() => lines.close())
  result.child.stdin.end(qr+'\n')
  const timer = setInterval(async () => {
    const {pairing} = await status()
    if (pairing?.code && !pairing.approving) await mobile.local({action:'approve',code:pairing.code})
  }, 50)
  try {
    const {stdout} = await result
    assert.match(stdout, /Swift loopback passed/)
    assert.equal(pushedWithoutRead, true, 'partial text must arrive without another task.get')
    assert.equal(toolPushedWithoutRead, true, 'tool-only output must arrive without another task.get')
    assert.equal(engine.state.tasks.length,1)
    assert.equal(engine.state.tasks[0].messages.filter(m=>m.role==='user' && m.images?.length).length,2)
    assert.ok(engine.state.tasks[0].messages.filter(m => m.role === 'user' && m.text === 'Unconfirmed follow-up').length <= 1)
    assert.equal(engine.state.tasks[0].workflow.codexMode, 'agent-full-access')
  } catch (error) {
    assert.fail(error.stdout || error.message)
  } finally { clearInterval(timer) }
})
