import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../build/engine.js'
import { enhancementModels, enhancementInstructions, updateEnhancement } from '../build/modelEnhancement.js'
import { prompts } from '../build/prompts.js'
import { enhancementSource } from '../build/enhancementResources.js'
import { createHash } from 'node:crypto'
import { offline } from './offline.mjs'

const astra = 'gpt-6.3-astra'

test('catalog import keeps only distinct valid model IDs', () => {
  const modelIds = ({ releases }) => {
    const data = enhancementSource.parse({ schema_version: 1, updated_at: '2026-01-01',
      releases: releases?.map(r => ({ ...r, status: 'active', role: 'stable' })) })
    assert.ok(enhancementSource.valid(data))
    return Object.keys(data.models).sort()
  }
  const manifest = { releases: [
    { target_models: [astra, 'gpt-6.2-astra'], source_md_path: 'ignored' },
    { target_models: [astra] },
  ] }
  assert.deepEqual(modelIds(manifest), ['gpt-6.2-astra', astra])
  for (const releases of [null, [], [{}], [{ target_models: ['../../invalid'] }], [{ target_models: [42] }]])
    assert.throws(() => modelIds({ releases }))
})

test('catalog is replaced by Codex choices, retaining saved switches without name-based matches', () => {
  const state = { tasks: [] }
  assert.ok(enhancementModels(state).some(m => m.id === astra && m.name === 'GPT-6.3 Astra'))
  state.modelEnhancement = updateEnhancement(state, { model: astra, enabled: true })
  assert.equal(enhancementInstructions(state, 'codex', astra), undefined)
  state.modelEnhancement = updateEnhancement(state, { enabled: true })
  const other = JSON.stringify(['provider','other-model'])
  state.tasks = [
    { agent: 'claude', model: 'claude-only' },
    { agent: 'codex', models: [{ id: other, name: '6.3 Astra' }], model: other },
  ]
  assert.deepEqual(enhancementModels(state).map(m => m.id), [other, astra])
  state.tasks.push({ agent: 'codex', model: '6.3 Astra', models: [{ id: astra, name: 'Alias' }] })
  assert.equal(enhancementModels(state).length, 2)
  assert.equal(enhancementInstructions(state, 'codex', '6.3 Astra'), prompts.modelEnhancement)
  for (const id of ['gpt-6.2-astra', 'gpt-6.3-astra-preview', other])
    assert.equal(enhancementInstructions(state, 'codex', id), undefined)
  assert.equal(enhancementInstructions(state, 'claude', astra), undefined)
  assert.throws(() => updateEnhancement(state, { enabled: 'false' }))
  assert.throws(() => updateEnhancement(state, { model: 'unknown', enabled: true }))
})

function fixture(ctx, legacy = false) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-enhancement-'))
  const home = process.env.CODEX_HOME
  process.env.CODEX_HOME = dir
  const log = join(dir, 'requests')
  const root = offline(dir, ['--record', log, legacy ? 'legacy' : 'modern'])
  const open = () => new Engine(dir, root, process.execPath, () => {})
  let engine = open()
  function close() {
    engine.shutdown()
    engine.db.close()
  }
  ctx.after(() => {
    close()
    if (home === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = home
    rmSync(dir, { recursive: true, force: true })
  })
  const requests = () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  return {
    get engine() { return engine },
    restart() { close(); engine = open() },
    set: (enabled, model) => engine.command('modelEnhancement', { enabled, model }, true),
    requests,
    async run(data) {
      const id = await engine.command(data.id ? 'send' : 'chat', { agent: 'codex', text: 'hello', ...data })
      for (let n = 0; n < 200 && engine.jobs.size; n++) await delay(25)
      const task = engine.task(data.id ?? id)
      assert.equal(task.phase, 'review', task.error)
      const prompt = requests().findLast(x => x.method === 'session/prompt').params.prompt
      return { task, prompt }
    },
  }
}

test('master, individual switches, model changes and restarts affect only subsequent selected turns', async ctx => {
  const f = fixture(ctx)
  const { task, prompt } = await f.run({})
  const { id } = task
  assert.deepEqual(prompt, [{ type: 'text', text: 'hello' }])
  await assert.rejects(f.engine.command('modelEnhancement', { enabled: true }))
  await assert.rejects(f.set(true, 'unknown'), /模型不可用/)
  assert.equal(f.engine.state.modelEnhancement, undefined)
  await f.set(true)
  await f.set(true, astra)
  const request = (await f.run({ id })).prompt
  assert.deepEqual(request, [...prompt, { type: 'text', text: '\n\n' + prompts.modelEnhancement }])
  assert.equal(task.messages.findLast(m => m.role === 'user').text, 'hello')
  await f.engine.command('model', { id, model: 'Fast' })
  assert.deepEqual((await f.run({ id })).prompt, prompt)
  await f.set(true, 'Fast')
  await f.set(false)
  f.restart()
  assert.deepEqual(f.engine.state.modelEnhancement, { enabled: false, models: [astra, 'Fast'] })
  assert.deepEqual((await f.run({ id })).prompt, prompt)
  await f.set(true)
  assert.deepEqual((await f.run({ id })).prompt, request)
  await f.set(false, 'Fast')
  assert.deepEqual((await f.run({ id })).prompt, prompt)
  assert.deepEqual((await f.run({ agent: 'claude' })).prompt, prompt)
  assert.equal(f.requests().filter(r => r.method === 'session/new').length, 2)
})

test('activation matches the actual fallback model and does not disturb ACP commands or image positions', async ctx => {
  const f = fixture(ctx)
  await f.set(true)
  await f.set(true, astra)
  f.engine.state.chatModelDefaults = { codex: 'unavailable' }
  const image = { data: '/9j/AA==', preview: 'data:image/jpeg;base64,/9j/AA==' }
  const { task, prompt } = await f.run({ images: [image] })
  assert.equal(task.model, '6.3 Astra')
  assert.deepEqual(prompt.map(p => p.type), ['text', 'image', 'text'])
  assert.equal(prompt[1].data, image.data)
  assert.equal(prompt.at(-1).text.trim(), prompts.modelEnhancement)
  assert.equal((await f.run({ id: task.id, text: '/Users/example/project' })).prompt.length, 2)
  assert.deepEqual((await f.run({ id: task.id, text: '/tests' })).prompt, [{ type: 'text', text: '/tests' }])
})

test('legacy ACP keeps the original prefix once and does not persist enhancement in the session instructions', async ctx => {
  const f = fixture(ctx, true)
  await f.set(true)
  await f.set(true, astra)
  const { task, prompt } = await f.run({})
  assert.equal(prompt[0].text, prompts.chat + '\n\nhello')
  assert.equal(prompt[1].text.trim(), prompts.modelEnhancement)
  await f.set(false)
  assert.deepEqual((await f.run({ id: task.id })).prompt, [{ type: 'text', text: 'hello' }])
})

test('a verified resource switches local capabilities in a live ACP session without replacing user preferences', async ctx => {
  const f = fixture(ctx)
  let role = 'prerelease'
  let count = 0
  ctx.mock.method(globalThis, 'fetch', async (url, options) => {
    count++
    assert.equal(url, enhancementSource.url)
    assert.equal(options.redirect, 'error')
    const content = Buffer.from(JSON.stringify({
      schema_version: 1, updated_at: '2026-01-01',
      releases: [{ status: 'active', role, target_models: [astra, 'gpt-7-test'], prompt: 'ignored-instruction' }],
    }))
    const sha = createHash('sha1').update('blob ' + content.length + '\0').update(content).digest('hex')
    return Response.json({ encoding: 'base64', size: content.length, sha, content: content.toString('base64') })
  })
  const check = () => f.engine.command('enhancementUpdates', { action: 'check' }, true)
  await assert.rejects(f.engine.command('enhancementUpdates', { action: 'check' }))
  await assert.rejects(f.engine.command('enhancementUpdates', { action: 'automatic', enabled: 1 }, true))
  await assert.rejects(f.engine.command('enhancementUpdates', { action: 'replace' }, true))
  assert.equal(count, 0)
  await f.set(true)
  await f.set(true, astra)
  const { task, prompt } = await f.run({})
  await check()
  const id = task.id
  assert.ok(enhancementModels(f.engine.state).some(m => m.id === 'gpt-7-test'))
  assert.equal(enhancementInstructions(f.engine.state, 'codex', 'gpt-7-test'), undefined)
  const enhanced = (await f.run({ id })).prompt
  assert.equal(enhanced[1].text.trim(), prompts.modelEnhancement + ' ' + prompts.checkCompatibility)
  assert.ok(!JSON.stringify(f.engine.state).includes('ignored-instruction'))
  role = 'stable'
  await check()
  assert.deepEqual((await f.run({ id })).prompt, prompt)
  assert.equal(f.requests().filter(r => r.method === 'session/new').length, 1)
  await f.engine.command('enhancementUpdates', { action: 'automatic', enabled: false }, true)
  f.restart()
  assert.equal(f.engine.state.enhancementUpdates.automatic, false)
  assert.equal(f.engine.state.enhancementUpdates.current.data.models[astra], 'verify')
  f.engine.state.enhancementUpdates.current.checksum = 'damaged'
  f.engine.save()
  f.restart()
  assert.equal(f.engine.state.enhancementUpdates.result, 'recovered')
  assert.deepEqual((await f.run({ id })).prompt, enhanced)
  assert.deepEqual(f.engine.state.modelEnhancement, { enabled: true, models: [astra] })
  assert.equal(count, 2)
})
