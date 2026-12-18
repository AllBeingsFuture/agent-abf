import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { Engine } from '../build/engine.js'

async function until(check) {
  for (let i = 0; i < 300 && !check(); i++) await wait(20)
  assert.ok(check())
}

async function fixture(ctx, compatible = true) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-steer-'))
  const e = new Engine(dir, process.cwd(), process.execPath, () => {})
  ctx.after(async () => {
    e.shutdown()
    await until(() => !e.jobs.size)
    e.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await e.command('adapter', { name: 'fixture', exe: process.execPath, args: [resolve('tests/fake.mjs'), compatible ? '--history' : ''] })
  const id = await e.command('chat', { agent: e.state.agents.at(-1).id, text: compatible ? 'steer-test' : 'hold-test' })
  const t = e.task(id)
  const call = (op, d) => e.command(op, { id, ...d }, true)
  await until(() => compatible ? !!t.steerTurn : !!t.session)
  const steer = d => call('steer', { text: 'adjust', turn: t.steerTurn, ...d })
  return { e, t, call, steer }
}

test('only the current live turn accepts steering, delayed acknowledgement precedes a queued prompt', async ctx => {
  const { e, t, call, steer } = await fixture(ctx)
  const turn = t.steerTurn
  for (const invalid of [{ turn: 'old' }, { text: '  ' }, { text: '/clear' }, { images: [{}] }])
    await assert.rejects(steer(invalid))
  await assert.rejects(e.command('steer', { id: t.id, turn, text: 'not from desktop' }))
  await call('draft', { action: 'save', text: 'adjust', version: 'before' })
  await call('send', { text: 'later' })
  const delivery = steer({ draftVersion: 'before' })
  await assert.rejects(steer({ text: 'duplicate' }))
  await call('draft', { action: 'save', text: 'keep', version: 'after' })
  assert.equal(await delivery, true)
  await until(() => !e.jobs.size)
  assert.equal(t.phase, 'review')
  assert.deepEqual(t.messages.filter(m => m.role === 'user').map(m => m.text), ['steer-test', 'adjust', 'later'])
  assert.equal(t.messages.filter(m => m.steered).length, 1)
  assert.equal(t.messages.filter(m => m.role === 'agent').length, 2)
  assert.equal(t.steerTurn, undefined)
  assert.equal((await call('draft', { action: 'load' })).text, 'keep')
  await assert.rejects(steer({ turn }))
})

test('adapter refusing to inject leaves a draft and never silently schedules a duplicate', async ctx => {
  const { e, t, call, steer } = await fixture(ctx)
  await call('draft', { action: 'save', version: 'current', text: 'late' })
  await assert.rejects(steer({ text: 'late', draftVersion: 'current' }), /结束/)
  assert.equal((await call('draft', { action: 'load' })).text, 'late')
  assert.equal(t.followups, undefined)
  assert.equal(t.messages.filter(m => m.role === 'user').length, 1)
  await call('stop')
  await until(() => !e.jobs.size)
  assert.equal(t.steerTurn, undefined)
  await assert.rejects(steer())
})

test('an adapter without steering still accepts the ordinary queue', async ctx => {
  const { e, t, call, steer } = await fixture(ctx, false)
  assert.equal(t.steerTurn, undefined)
  await assert.rejects(steer())
  await call('send', { text: 'later' })
  assert.equal(t.followups.length, 1)
  await call('stop')
  await until(() => !e.jobs.size)
})
