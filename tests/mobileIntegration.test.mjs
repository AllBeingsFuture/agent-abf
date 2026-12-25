import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import QRCode from 'qrcode'
import WebSocket from 'ws'
import { config, relay } from '../relay-server/src/server.ts'
import { Engine } from '../build/engine.js'
import { MobileService } from '../build/mobile/service.js'
import { channel, random } from '../build/mobile/protocol.js'
import { offline } from './offline.mjs'

async function until(check) {
  for (let n = 0; n < 250; n++) {
    const result = await check()
    if (result) return result
    await delay(20)
  }
  assert.fail('Timed out: ' + String(check))
}

async function phone(url, auth) {
  const ws = new WebSocket(url)
  const queue = [], events = []
  ws.on('message', raw => queue.push(JSON.parse(raw)))
  const next = () => until(() => queue.shift())
  await once(ws, 'open')
  ws.send(JSON.stringify({ v:1, type:'join', room:auth.room }))
  const ready = await next()
  if (ready.type === 'error') return ready
  assert.equal(ready.type,'ready')
  assert.equal((await next()).online,true)
  const h = (await next()).payload, p = random(32)
  const wire = channel(auth, h, p, 'ios')
  const frame = payload => ws.send(JSON.stringify({ v:1, type:'data', payload }))
  const send = message => frame(wire.seal(message))
  const receive = async () => wire.open((await next()).payload)
  frame(p)
  send({ type:'confirm' })
  assert.deepEqual(await receive(),{type:'confirm'})
  return { ws, send, receive, events, async call(op,args,id = crypto.randomUUID()) {
    send({type:'request', id, op, args})
    while (true) {
      const m = await receive()
      if (m.type === 'event') { events.push(m); continue }
      assert.equal(m.id,id)
      return m
    }
  } }
}

test('real local relay + isolated Engine: pair, task lifecycle, resync, restart and revoke', { timeout: 30000 }, async t => {
  const token = random(32)
  let server = relay(config({HOST_TOKEN:token}))
  server.server.listen(0,'127.0.0.1')
  await once(server.server,'listening')
  const url = 'ws://127.0.0.1:' + server.server.address().port + '/v1/relay'
  const dir = mkdtempSync(resolve('build/mobile-test-'))
  const root = offline(dir)
  // Add the requested Codex mode to the existing offline form fixture.
  const fixture = readFileSync('tests/fake.mjs','utf8').replace("settings.mode = 'write'", "settings.mode = 'write'\nsettings.mode = process.env.INITIAL_AGENT_MODE")
    .replace("['plan', 'write']", "['read-only', 'workspace-write', 'agent-full-access']")
  writeFileSync(join(root,'node_modules/@agentclientprotocol/codex-acp/package.json'),'{"type":"module"}')
  writeFileSync(join(root,'node_modules/@agentclientprotocol/codex-acp/dist/index.js'),fixture)
  let mobile, saved, qr, power
  const store = { read:()=>saved, save:c=>{ saved=structuredClone(c) } }
  const original = QRCode.toDataURL
  t.mock.method(QRCode,'toDataURL',(data,options) => { qr=JSON.parse(data); return original(data,options) })
  const engine = new Engine(dir,root,process.execPath,()=>mobile?.changed())
  t.after(async () => {
    mobile?.close(); engine.shutdown(); server.close()
    await delay(100)
    engine.db.close(); rmSync(dir,{ recursive:true,force:true })
  })
  process.env.GIT_CEILING_DIRECTORIES = dir
  const projectPath = join(dir,'project')
  mkdirSync(projectPath)
  const projectId = await engine.command('add',{path:projectPath})
  const start = () => new MobileService(engine,store,true,on=>{power=on})
  mobile = start()
  const local = (action='status', args={}) => mobile.local({action,...args})
  assert.equal((await local()).enabled,false)
  await local('enabled',{value:true})
  await local('configure',{url,token})
  await local('test',{url})
  await local('grant',{id:projectId,value:'control'})
  await local('awake',{value:true})
  assert.equal(power,true)
  const pair = async () => {
    await local('pair')
    await until(async () => (await local()).pairing?.qr)
    assert.ok(!JSON.stringify(qr).includes(token))
    return phone(url,qr)
  }
  const first = await pair()
  const old = qr
  first.send({type:'request',id:crypto.randomUUID(),op:'projects.list',args:{}})
  await until(async () => !(await local()).pairing)
  assert.equal((await phone(url,old)).code,'offline')
  const refused = await pair()
  refused.send({type:'pair.request',deviceName:'Rejected phone',code:'000001'})
  await until(async () => (await local()).pairing?.code === '000001')
  const refusedQR = qr
  await local('cancel')
  await until(()=>refused.ws.readyState===WebSocket.CLOSED)
  assert.equal((await phone(url,refusedQR)).code,'offline')
  assert.equal(saved.device,undefined)
  const temporary = await pair()
  temporary.send({type:'pair.request',deviceName:'Test phone',code:'031426'})
  await until(async () => (await local()).pairing?.code === '031426')
  assert.equal((await local()).authenticated,false)
  await local('approve',{code:'031426'})
  const grant = await temporary.receive()
  assert.equal(grant.type,'pair.grant')
  // Drop the Mac's first connection to the permanent room after approval.
  server.server.once('upgrade', (_request, socket) => socket.destroy())
  temporary.send({type:'pair.saved'})
  await until(()=>temporary.ws.readyState===WebSocket.CLOSED)
  await until(async () => (await local()).pairing?.approving && (await local()).connected)
  assert.equal(saved.device,undefined)
  // The phone can also lose connectivity before completing authentication.
  const interrupted = new WebSocket(url)
  const hello = new Promise(resolve => interrupted.on('message', raw => {
    if (JSON.parse(raw).type === 'data') resolve()
  }))
  await once(interrupted,'open')
  interrupted.send(JSON.stringify({v:1,type:'join',room:grant.room}))
  await hello
  interrupted.close()
  await once(interrupted,'close')
  assert.equal(saved.device,undefined)
  const client = await phone(url,grant)
  await until(async () => (await local()).authenticated)
  assert.equal((await client.call('projects.list',{})).data.projects[0].id,projectId)
  const args = {projectId,text:'question-test'}
  const id = crypto.randomUUID()
  const {taskId} = (await client.call('task.create',args,id)).data
  assert.equal((await client.call('task.create',args,id)).data.taskId,taskId)
  assert.equal(engine.state.tasks.length,1)
  const task = engine.task(taskId)
  await until(() => task.phase === 'waiting' || task.error)
  assert.equal(task.phase,'waiting',task.error)
  assert.equal(task.controls.find(c=>c.kind==='mode').value,'agent-full-access')
  const detail = (await client.call('task.get',{taskId})).data
  assert.equal(detail.questions.length,1)
  const answer = {taskId,questionId:detail.questions[0].id,action:'accept',content:{approach:'grid',platforms:['iOS'],count:4,enabled:true}}
  assert.equal((await client.call('task.answer',{...answer,content:{}})).error.code,'invalid_request')
  assert.ok((await client.call('task.answer',answer)).ok)
  assert.equal((await client.call('task.answer',answer)).error.code,'stale_question')
  await until(()=>task.phase==='review')
  assert.equal((await client.call('task.send',{taskId,text:'question-test'})).data.status,'accepted')
  await until(()=>task.phase==='waiting')
  await local('grant',{id:projectId,value:'view'})
  assert.equal((await client.call('task.stop',{taskId})).error.code,'forbidden')
  assert.ok(client.events.some(e=>e.name==='projects.changed'))
  await local('grant',{id:projectId,value:'control'})
  assert.ok((await client.call('task.stop',{taskId})).ok)
  assert.equal(task.phase,'paused')
  assert.ok(!JSON.stringify(engine.state).includes(grant.secret))
  mobile.close()
  assert.equal(power,false)
  await until(()=>client.ws.readyState === WebSocket.CLOSED)
  mobile = start()
  await until(async () => (await local()).connected)
  const restored = await phone(url,grant)
  assert.equal((await restored.call('tasks.list',{projectId})).data.tasks.length,1)
  const port = server.server.address().port
  server.close()
  await until(()=>restored.ws.readyState===WebSocket.CLOSED)
  await until(async () => !(await local()).connected)
  server = relay(config({HOST_TOKEN:token}))
  server.server.listen(port, '127.0.0.1')
  await once(server.server,'listening')
  await until(async () => (await local()).connected)
  const rejoined = await phone(url,grant)
  assert.equal((await rejoined.call('tasks.list',{projectId})).data.tasks[0].id,taskId)
  await rejoined.call('task.get',{taskId})
  const other = engine.create(projectId,'codex','Second','')
  await engine.command('session',{id:taskId,action:'archive'},true)
  await until(async () => {
    await rejoined.call('task.get',{taskId:other.id})
    return rejoined.events.some(event => event.name === 'tasks.changed' &&
      event.taskIds.includes(taskId) && event.taskIds.includes(other.id))
  })
  await local('revoke')
  await until(()=>rejoined.ws.readyState===WebSocket.CLOSED)
  assert.equal((await phone(url,grant)).code,'offline')
  assert.equal(saved.device,undefined)
  await local('enabled',{value:false})
  assert.equal(power,false)
})
