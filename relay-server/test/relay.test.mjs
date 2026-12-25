import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import WebSocket from 'ws'
import { config, relay } from '../build/server.js'

const id = () => randomBytes(16).toString('base64url')
const token = randomBytes(32).toString('base64url')
async function setup(t) {
  const r = relay(config({ HOST_TOKEN: token, MAX_FRAME_BYTES: '512' }))
  r.server.listen(0, '127.0.0.1')
  await once(r.server, 'listening')
  t.after(r.close)
  const base = '127.0.0.1:' + r.server.address().port
  async function connect(room, credential, type = credential ? 'host' : 'join') {
    const ws = new WebSocket('ws://' + base + '/v1/relay', {
      headers: credential ? { authorization: 'Bearer ' + credential } : {}
    })
    const messages = [], waiting = []
    ws.on('message', raw => {
      const m = JSON.parse(raw)
      waiting.length ? waiting.shift()(m) : messages.push(m)
    })
    ws.next = () => messages.length ? Promise.resolve(messages.shift()) : new Promise(resolve => waiting.push(resolve))
    ws.data = (payload, extra) => ws.send(JSON.stringify({ v: 1, type: 'data', payload, ...extra }))
    await once(ws, 'open')
    ws.send(JSON.stringify({ v: 1, type, room }))
    return ws
  }
  return { base, connect }
}

test('settings reject missing, placeholder and short tokens', () => {
  for (const HOST_TOKEN of ['', 'example', 'a'.repeat(50), id()]) assert.throws(() => config({ HOST_TOKEN }))
  assert.throws(() => config({ HOST_TOKEN: token, IDLE_SECONDS: '10' }))
})

test('health, registration, two isolated pairs, reconnect and teardown', { timeout: 5000 }, async t => {
  const { base, connect } = await setup(t)
  assert.deepEqual(await (await fetch('http://' + base + '/healthz')).json(), { ok: true })
  const a = id(), b = id()
  await assert.rejects(connect(a, 'bad'), /401/)
  assert.equal((await (await connect(a, null, 'host')).next()).code, 'unauthorized')
  assert.equal((await (await connect(a)).next()).code, 'offline')
  const ha = await connect(a, token), hb = await connect(b, token)
  assert.equal((await (await connect(a, token)).next()).code, 'busy')
  const pa = await connect(a), pb = await connect(b)
  assert.equal((await (await connect(b)).next()).code, 'busy')
  for (const s of [ha, hb, pa, pb]) {
    assert.equal((await s.next()).type, 'ready')
    assert.equal((await s.next()).online, true)
  }
  ha.data('YQ')
  hb.data('Yg')
  assert.equal((await pa.next()).payload, 'YQ')
  assert.equal((await pb.next()).payload, 'Yg')
  pa.data('YQ', { room: b })
  assert.equal((await pa.next()).code, 'bad_frame')
  assert.equal((await ha.next()).online, false)
  const again = await connect(a)
  assert.equal((await ha.next()).online, true)
  again.data('Yw')
  assert.equal((await ha.next()).payload, 'Yw')
  hb.terminate()
  assert.equal((await pb.next()).code, 'offline')
  ha.send('x'.repeat(513))
  assert.equal((await once(ha, 'close'))[0], 1009)
})

test('per-room rate limit', { timeout: 5000 }, async t => {
  const { connect } = await setup(t)
  const room = id(), host = await connect(room, token)
  await connect(room)
  await host.next()
  await host.next()
  for (let n = 0; n < 250; n++) host.data('YQ')
  assert.equal((await host.next()).code, 'rate_limited')
})

test('first frame deadline, unsupported versions and strict input shape', {timeout:8000}, async t => {
  const { base } = await setup(t)
  const url = 'ws://' + base + '/v1/relay'
  const ws = new WebSocket(url)
  await once(ws,'open')
  const idle = once(ws, 'message')
  for (const [frame,code] of [
    [{v:2,type:'join',room:id()},'unsupported_version'],
    [{v:1,type:'join',room:'invalid'},'bad_frame'],
    [{v:1,type:'join',room:id(),other:'unexpected'},'bad_frame']
  ]) {
    const client = new WebSocket(url)
    await once(client,'open')
    client.send(JSON.stringify(frame))
    assert.equal(JSON.parse((await once(client,'message'))[0]).code,code)
  }
  assert.equal(JSON.parse((await idle)[0]).code,'bad_frame')
})

test('slow peer is dropped at the send buffer limit', {timeout:5000}, async t => {
  const { connect } = await setup(t)
  const room = id(), host = await connect(room,token)
  const phone = await connect(room)
  for (const client of [host,phone]) { await client.next(); await client.next() }
  // Deterministically model a backlogged server-side socket without filling OS buffers.
  const original = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'bufferedAmount')
  Object.defineProperty(WebSocket.prototype, 'bufferedAmount', { ...original, get() {
    return this._isServer ? 2048 : original.get.call(this)
  } })
  try {
    const closed = once(phone,'close')
    host.data('YQ')
    await closed
  } finally { Object.defineProperty(WebSocket.prototype,'bufferedAmount',original) }
})
