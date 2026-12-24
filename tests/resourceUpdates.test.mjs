import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { ResourceUpdater } from '../build/resourceUpdates.js'
import { enhancementSource } from '../build/enhancementResources.js'

const model = 'gpt-6.3-astra'
function manifest(role = 'prerelease', updated_at = '2026-01-01') {
  return { schema_version: 1, updated_at,
    releases: [{ status: 'active', role, target_models: [model] }] }
}
function envelope(data) {
  const bytes = Buffer.from(JSON.stringify(data))
  const sha = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
  return { encoding: 'base64', content: bytes.toString('base64'), size: bytes.length, sha }
}
function setup(ctx) {
  const env = {
    state: {}, enabled: true, calls: [], commits: 0,
    fetch: () => Response.json(envelope(manifest())),
  }
  ctx.mock.method(globalThis, 'fetch', (url, options) => {
    env.calls.push({ url, ...options })
    return env.fetch()
  })
  env.service = new ResourceUpdater(enhancementSource, () => env.state, value => {
    if (env.diskFull) throw Error('disk full')
    env.commits++
    env.state = value
  }, () => env.enabled)
  ctx.after(() => env.service.stop())
  return env
}

test('catalog restricts capabilities, ignores historical entries, prefers stable over preview regardless of order', () => {
  const { releases } = manifest()
  releases.push({ ...releases[0], role: 'stable-default', extra: 'untrusted' },
    { ...releases[0], status: 'historical', target_models: ['gpt-1'] },
    { ...releases[0], role: 'specialized', target_models: ['gpt-2'] })
  for (const list of [releases, releases.toReversed()]) {
    const data = enhancementSource.parse({ ...manifest(), releases: list })
    assert.deepEqual(data, { updated: '2026-01-01', models: { [model]: 'verify' } })
  }
})

test('coalesces manual requests, conditionally revalidates and preserves both slots across identical results', async ctx => {
  const e = setup(ctx)
  await Promise.all([e.service.check(), e.service.check()])
  assert.equal(e.calls.length, 1)
  assert.equal(e.state.result, 'updated')
  const first = e.state.current
  e.fetch = () => Response.json(envelope(manifest('stable')))
  await e.service.check()
  assert.equal(e.calls[1].headers['If-None-Match'], '"' + first.revision + '"')
  assert.equal(e.calls[1].credentials, 'omit')
  assert.equal(e.state.previous, first)
  const second = e.state.current
  await e.service.check()
  assert.equal(e.state.result, 'current')
  e.fetch = () => new Response(null, { status: 304 })
  await e.service.check()
  assert.deepEqual(e.state.current, second)
  assert.equal(e.state.previous, first)
  assert.equal(e.state.result, 'current')
  e.fetch = () => Response.json(envelope(manifest('stable', '2026-01-02')))
  await e.service.check()
  assert.notEqual(e.state.current.revision, second.revision)
  assert.equal(e.state.result, 'current')
  assert.equal(e.state.previous, first)
})

test('offline, missing, malformed, oversized, stale and incompatible updates leave good data intact', async ctx => {
  const e = setup(ctx)
  await e.service.check()
  const good = e.state.current
  const invalid = [
    { ...manifest(), releases: [...manifest().releases, ...manifest('unknown-role').releases] },
    { ...manifest(), schema_version: 2 }, manifest('stable', '2025-12-31'), manifest('stable', '2099-01-01'),
    manifest('stable', '2026-02-30'), manifest('unrecognized'), { ...manifest(), releases: [] },
    { ...manifest(), releases: [{ ...manifest().releases[0], target_models: ['../a'] }] },
    { ...manifest(), releases: [{ ...manifest().releases[0],
      target_models: Array.from({length: 129}, (_, i) => 'gpt-' + i) }] },
  ]
  const valid = envelope(manifest())
  for (const response of [
    ...invalid.map(data => Response.json(envelope(data))),
    Response.json({ ...valid, sha: '1'.repeat(40) }),
    Response.json({ ...valid, size: valid.size - 1 }),
    Response.json({ ...valid, encoding: 'text' }),
    new Response('{'), new Response('x'.repeat(524289)),
    new Response('{}', { headers: { 'Content-Length': '1000000' } }),
  ]) {
    e.fetch = () => response
    await e.service.check()
    assert.equal(e.state.result, 'incompatible')
    assert.equal(e.state.current, good)
  }
  for (const response of [new Response('', { status: 404 }), new Response('', { status: 403 }), null]) {
    e.fetch = () => response ?? Promise.reject(Error('offline'))
    await e.service.check()
    assert.equal(e.state.result, 'failed')
    assert.equal(e.state.current, good)
  }
})

test('recovery discards bad backups and goes back to bundled settings when both slots are corrupt', async ctx => {
  const e = setup(ctx)
  await e.service.check()
  const first = e.state.current
  e.state.previous = { ...first, checksum: 'bad' }
  e.service.recover()
  assert.equal(e.state.current, first)
  assert.equal(e.state.previous, undefined)
  e.state.previous = { ...first, data: {} }
  e.state.current = { ...first, checksum: '' }
  e.service.recover()
  assert.equal(e.state.current, undefined)
  assert.equal(e.state.previous, undefined)
  assert.equal(e.state.result, 'recovered')
})

test('automatic scheduling honors both switches, cadence and backoff; manual checks are independent', async ctx => {
  const e = setup(ctx)
  e.enabled = false
  e.service.start()
  assert.equal(e.calls.length, 0)
  e.service.setAutomatic(false)
  e.enabled = true
  e.service.poll()
  assert.equal(e.calls.length, 0)
  await e.service.check()
  assert.equal(e.state.automatic, false)
  e.service.setAutomatic(true)
  assert.equal(e.calls.length, 1)
  e.state.checkedAt -= 6 * 3600000
  e.fetch = () => Promise.reject(Error('offline'))
  e.service.poll()
  assert.equal(e.calls.length, 2)
  await e.service.check()
  e.service.poll()
  assert.equal(e.calls.length, 2)
  e.state.checkedAt -= 3600000
  e.service.poll()
  assert.equal(e.calls.length, 3)
  await e.service.check()
})

test('a late automatic response cannot overwrite a newer check after cancellation or shutdown', async ctx => {
  const e = setup(ctx)
  let finish
  e.fetch = () => new Promise(resolve => { finish = resolve })
  e.service.start()
  e.service.setAutomatic(false)
  assert.equal(e.calls[0].signal.aborted, true)
  e.fetch = () => Response.json(envelope(manifest('stable')))
  await e.service.check()
  const active = e.state.current
  finish(Response.json(envelope(manifest())))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(e.state.current, active)
  const pending = e.service.check()
  e.service.stop()
  await pending
  assert.equal(e.calls.at(-1).signal.aborted, true)
  assert.equal(e.commits, 2)
})

test('disk errors do not replace the active resource and do not lock future checks', async ctx => {
  const e = setup(ctx)
  await e.service.check()
  const saved = e.state
  e.diskFull = true
  e.fetch = () => Response.json(envelope(manifest('stable')))
  await assert.rejects(e.service.check(), /disk full/)
  assert.equal(e.state, saved)
  e.diskFull = false
  await e.service.check()
  assert.equal(e.state.previous, saved.current)
})
