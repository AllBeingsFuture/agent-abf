import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { channel, relayURL, random, maxPlain } from '../build/mobile/protocol.js'
import { MobileAPI } from '../build/mobile/api.js'

const vectors = JSON.parse(readFileSync('protocol/mobile/v1/vectors.json'))
const examples = JSON.parse(readFileSync('protocol/mobile/v1/examples.json'))
test('both directions match the shared v1 fixtures, reject reordered, stale and modified records', () => {
  const v = vectors
  const make = (side, h = v.H) => channel(v, h, v.P, side)
  for (const { name, frames } of v.directions) {
    const [from, to] = name.split('-to-')
    const sender = make(from), receiver = make(to)
    assert.throws(() => receiver.open(frames[1].payload))
    for (const { plain, payload } of frames) {
      assert.equal(sender.seal(JSON.parse(plain)), payload)
      const b = Buffer.from(payload, 'base64url')
      b[8] ^= 1
      assert.throws(() => receiver.open(b.toString('base64url')))
      assert.deepEqual(receiver.open(payload), JSON.parse(plain))
      assert.throws(() => receiver.open(payload))
    }
    assert.throws(() => make(to, random(32)).open(frames[0].payload))
    assert.throws(() => sender.seal({ text: 'x'.repeat(maxPlain) }))
  }
  assert.equal(examples.pair[0].code, '031426')
})
test('relay URL restrictions', () => {
  const loop = 'ws://127.0.0.1:8787/v1/relay'
  assert.equal(relayURL(loop, true), loop)
  for (const url of [loop, 'ws://test/v1/relay', 'wss://user@relay/v1/relay', 'wss://relay/v1/relay?',
    'wss://relay/v1/relay#', examples.qr.url]) assert.throws(() => relayURL(url, false))
})
test('business projection, access checks, duplicate writes and response limits', async () => {
  const project = { id: 'p', name: 'project', path: '/private' }
  const t = { id: 't', seq: 1, title: 'title', project: 'p', agent: 'codex', role: 'worker', phase: 'review',
    messages: [...Array(40).fill({role: 'user', text: '测'.repeat(3000)}), {role:'tool', text:'SECRET'}],
    workflow: { codexMode: 'agent-full-access' }, questions: [], updated: 1 }
  const calls = []
  const state = { projects: [project, {id:'x',name:'other'}],
    tasks: [t, { ...t, id:'archived', archived:true }, { ...t, id:'child', parent:'t' }, { ...t, id:'other', project:'x' }] }
  const api = new MobileAPI({ state, mobileBusy: () => false, command: async (...args) => { calls.push(args); return 'id' } },
    { grants: {p:'view'}, limit:'agent-full-access' })
  const call = (op, args, id=crypto.randomUUID()) => api.handle({ type:'request', id, op, args })
  assert.equal((await call('tasks.list',{projectId:'p'})).data.tasks.length,1)
  const detail = await call('task.get',{taskId:'t'})
  assert.ok(detail.data.nextBefore > 0)
  assert.ok(detail.data.messages.every(m => m.truncated && !m.text.includes('�') && Buffer.byteLength(m.text) <= 8192))
  assert.ok(!JSON.stringify(detail).includes('SECRET') && Buffer.byteLength(JSON.stringify(detail)) < maxPlain)
  for (const taskId of ['child','archived','other']) assert.equal((await call('task.stop',{taskId})).error.code,'not_found')
  const args = { projectId:'p',text:'hello' }
  assert.equal((await call('task.create',args)).error.code,'forbidden')
  api.policy.grants.p = 'control'
  assert.equal((await call('task.send',{taskId:'t',text:'hello'})).error.code,'forbidden')
  assert.equal((await call('task.create',{...args,workflow:{}})).error.code,'invalid_request')
  assert.equal((await call('task.create',{...args,text:'x'.repeat(12001)})).error.code,'too_large')
  for (const workflow of [{executor:'claude'}, {setupCommand:'test'}, {testCommand:'test'}]) {
    project.workflow = workflow
    assert.equal((await call('task.create',args)).error.code,'forbidden')
  }
  delete project.workflow
  assert.equal(calls.length,0)
  const id = crypto.randomUUID()
  const results = await Promise.all([call('task.create',args,id), call('task.create',args,id)])
  assert.ok(results.every(r => r.ok))
  assert.equal((await call('task.create',{...args,text:'other'},id)).error.code,'invalid_request')
  assert.equal((await call('task.create',{text:args.text,projectId:'p'},id)).ok,true)
  api.policy.grants.p = 'view'
  assert.equal((await call('task.create',args,id)).error.code,'forbidden')
  assert.equal(calls.length,1)
  assert.equal(calls[0].length,2)
  assert.equal(calls[0][1].workflow.codexMode,'agent-full-access')
})
