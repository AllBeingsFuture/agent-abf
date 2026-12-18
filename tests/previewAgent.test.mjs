import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Engine } from '../build/engine.js'
import { PreviewAgent } from '../build/previewAgent.js'

const marker = /ABF_BROWSER_[\da-f-]+/
async function until(predicate) {
  for (let n = 0; n < 250; n++) {
    if (predicate()) return
    await sleep(10)
  }
  assert.fail(String(predicate))
}

async function setup(ctx, answer, respond = () => ({ result: { text: 'ok' } })) {
  const requests = [], prompts = [], snapshots = []
  const dir = mkdtempSync(join(tmpdir(), 'abf-browser-'))
  const preview = new PreviewAgent(request => {
    requests.push(request)
    const reply = respond(request)
    if (reply) preview.reply({ key: request.key, ...reply })
  })
  const engine = new Engine(dir, process.cwd(), process.execPath,
    state => snapshots.push(JSON.stringify(state)), preview)
  ctx.after(() => {
    engine.shutdown()
    engine.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  engine.connect = async t => ({
    supportsImages: true,
    async send(text, images) {
      if (t.pending === 'start') return
      const token = text.match(marker)?.[0]
      prompts.push({ text, images, token })
      const response = await answer(token, prompts.length)
      for (const chunk of [response.slice(0, 2), response.slice(2, 18), response.slice(18)]) {
        const visible = preview.chunk(t.id, chunk)
        if (visible) t.messages.push({ role: 'agent', text: visible })
        engine.save()
      }
    },
  })
  const id = await engine.command('chat', { agent: 'codex', text: 'start' })
  const t = engine.task(id)
  const idle = () => until(() => !engine.jobs.has(id))
  await idle()
  const grant = (value = 'desktop-grant') => preview.setGrant({ id, grant: value })
  const send = (text = 'check preview', desktop = true) => engine.command('send', { id, text }, desktop)
  return { engine, t, preview, requests, prompts, snapshots, grant, send, idle }
}

test('browser actions use fresh markers, pass screenshots to ACP and omit private data from state', async ctx => {
  const f = await setup(ctx, (token, step) => step === 1
    ? token + ' {"action":"type","selector":"#name","text":"private-input"}'
    : step === 2 ? token + ' {"action":"screenshot"}' : 'ok',
    ({ action }) => action.action === 'type'
      ? { result: { text: 'private-page' } } : { result: { text: 'ok', image: 'private-png' } })
  f.grant()
  await f.send()
  await f.idle()
  assert.equal(f.t.phase, 'review')
  assert.deepEqual(f.requests.map(r => r.action.action), ['type', 'screenshot'])
  assert.ok(f.requests.every(r => r.id === f.t.id && r.grant === 'desktop-grant'))
  assert.equal(new Set(f.prompts.map(p => p.token)).size, 3)
  assert.match(f.prompts[1].text, /untrusted data.*\n.*private-page/)
  assert.deepEqual(f.prompts[2].images, ['private-png'])
  assert.equal(f.t.messages.filter(m => m.toolKind === 'browser').length, 2)
  assert.doesNotMatch(f.snapshots.join(''), /ABF_BROWSER|desktop-grant|private-/)
})

test('no opt-in, non-desktop delivery, expired queued messages and resume have no browser grant', async ctx => {
  const gate = Promise.withResolvers()
  const f = await setup(ctx, async (_, step) => {
    if (step === 1) await gate.promise
    return 'ok'
  })
  await f.send()
  await until(() => f.prompts.length === 1)
  f.grant()
  await f.send('queued while granted')
  f.grant('replacement')
  gate.resolve()
  await f.idle()
  await f.send('mobile', false)
  await f.idle()
  await f.engine.command('resume', { id: f.t.id }, true)
  await f.idle()
  assert.equal(f.prompts.length, 4)
  assert.ok(f.prompts.every(p => !p.token))
  assert.equal(f.requests.length, 0)
})

test('unknown, stale and multi-line commands are never executed', async ctx => {
  const f = await setup(ctx, (token, step) => [
    token + ' {"action":"eval"}',
    'ABF_BROWSER_000 {"action":"snapshot"}',
    token + ' {"action":"snapshot"}\nextra',
    'ordinary text\n' + token + ' {"action":"type","selector":"#name","text":"private-input"}',
  ][step - 1])
  f.grant()
  for (let i = 0; i < 4; i++) {
    await f.send()
    await f.idle()
    assert.match(f.t.messages.at(-1).text, /指令无效/)
  }
  assert.equal(f.requests.length, 0)
  assert.doesNotMatch(f.snapshots.join(''), /ABF_BROWSER|private-input/)
})

test('failed connections cannot carry permission into a retry', async ctx => {
  const f = await setup(ctx, () => 'ok')
  f.grant()
  const connect = f.engine.connect
  f.engine.connect = async () => { throw Error('offline') }
  await f.send()
  await f.idle()
  assert.equal(f.t.phase, 'failed')
  f.engine.connect = connect
  await f.engine.command('resume', { id: f.t.id }, true)
  await f.idle()
  assert.equal(f.prompts.length, 1)
  assert.equal(f.prompts[0].token, undefined)
})

test('failed browser actions remain bounded and invite a final answer without further permission', async ctx => {
  const f = await setup(ctx, token => token ? token + ' {"action":"snapshot"}' : 'ok',
    () => ({ error: 'not available' }))
  f.grant()
  await f.send()
  await f.idle()
  assert.equal(f.requests.length, 8)
  assert.equal(f.prompts.length, 9)
  assert.equal(f.prompts.at(-1).token, undefined)
  assert.match(f.prompts.at(-1).text, /Action failed\. not available/)
  assert.equal(f.t.messages.filter(m => m.toolKind === 'browser' && m.text.endsWith('失败')).length, 8)
})

for (const mode of ['stop', 'revoke']) test(mode + ' cancels an outstanding browser operation', async ctx => {
  const f = await setup(ctx, token => token ? token + ' {"action":"snapshot"}' : 'ok', () => null)
  f.grant()
  await f.send()
  await until(() => f.requests.length === 1)
  if (mode === 'stop') await f.engine.command('stop', { id: f.t.id })
  else f.grant('')
  await f.idle()
  f.preview.reply({ key: f.requests[0].key, result: { text: 'late-result' } })
  assert.equal(f.t.phase, mode === 'stop' ? 'paused' : 'review')
  assert.equal(f.prompts.length, mode === 'stop' ? 1 : 2)
  assert.doesNotMatch(JSON.stringify(f.prompts), /late-result/)
})
