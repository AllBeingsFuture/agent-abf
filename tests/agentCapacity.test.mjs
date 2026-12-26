import assert from 'node:assert/strict'
import { unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { finishHeld, fixture, until } from './agentFixture.mjs'

const workers = n => '[agents]\nmax_concurrent_threads_per_session = ' + n + '\n'
const threads = n => '[features.multi_agent_v2]\nmax_concurrent_threads_per_session = ' + n + '\n'
const waits = (min, value, max) => '[features.multi_agent_v2]\n' +
  'min_wait_timeout_ms = ' + min + '\ndefault_wait_timeout_ms = ' + value + '\nmax_wait_timeout_ms = ' + max + '\n'

async function configured(ctx, initial) {
  let file
  const write = text => writeFileSync(file, text)
  const { e, call, find } = await fixture(ctx, {}, ({ e, dir }) => {
    const previous = process.env.CODEX_HOME
    process.env.CODEX_HOME = dir
    ctx.after(() => {
      if (previous === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = previous
    })
    file = join(dir, 'config.toml')
    write(initial)
    e.maxWorkers = undefined // Release the fixed limit installed by the shared fixture.
  })
  const spawn = (task_name, message = 'hold-test') => call('spawn_agent', { task_name, message, fork_turns: 'none' })
  return { e, call, find, spawn, write, file }
}

test('live agent limits grow and shrink without interrupting workers or stranding zero-capacity turns', { timeout: 15000 }, async ctx => {
  const { e, call, find, spawn, write, file } = await configured(ctx, workers(1))
  await spawn('one')
  await assert.rejects(spawn('two'), /limit reached/)
  write(workers(1) + threads(4))
  await Promise.all([spawn('two'), spawn('three')])
  const team = ['one', 'two', 'three'].map(find)
  const prompting = t => e.links.get(t.id)?.currentPrompt
  await until(() => team.every(prompting))

  write(workers(1) + threads(2))
  await assert.rejects(spawn('extra'), /limit reached/)
  assert.ok(team.every(prompting))
  for (const t of team) finishHeld(e, t)
  await until(() => team.every(t => t.phase === 'review' && !e.jobs.has(t.id)))
  await spawn('replacement')
  const replacement = find('replacement')
  await until(() => prompting(replacement))
  assert.ok(team.every(t => !e.hasLiveSession(t)))

  write(threads(1))
  finishHeld(e, replacement)
  await until(() => replacement.phase === 'review')
  await assert.rejects(spawn('disabled'), /limit reached/)
  await assert.rejects(call('followup_task', { target: 'one', message: 'retry' }), /limit reached/)
  await e.command('send', { id: team[0].id, text: 'manual retry' }, true)
  await until(() => team[0].phase === 'failed')
  assert.match(team[0].error, /并发/)
  unlinkSync(file)
  await call('followup_task', { target: 'one', message: 'hold-test' })
  await until(() => prompting(team[0]))
  assert.equal(e.maxWorkers, 3)
})

test('simultaneous follow-ups to loaded workers drain after a limit reduction', { timeout: 15000 }, async ctx => {
  const { e, find, spawn, write } = await configured(ctx, workers(2))
  await Promise.all([spawn('one', 'review'), spawn('two', 'review')])
  const members = [find('one'), find('two')]
  const idle = t => t.phase === 'review' && !e.jobs.has(t.id)
  const prompting = t => e.links.get(t.id)?.currentPrompt
  await until(() => members.every(idle))
  assert.ok(members.every(t => e.hasLiveSession(t)))
  write(workers(1))
  await Promise.all(members.map(t => e.command('send', { id: t.id, text: 'hold-test' }, true)))
  await until(() => members.some(prompting))
  const first = members.find(prompting)
  const next = members.find(t => t !== first)
  assert.equal(next.phase, 'queued')
  assert.equal(e.hasLiveSession(next), false)
  finishHeld(e, first)
  await until(() => prompting(next))
  assert.equal(e.hasLiveSession(first), false)
  finishHeld(e, next)
  await until(() => members.every(idle))
})

test('a pending session reload reserves its slot before the provider returns a session', { timeout: 15000 }, async ctx => {
  const { e, find, spawn, write } = await configured(ctx, workers(2))
  await Promise.all([spawn('first', 'review'), spawn('second', 'review')])
  const members = [find('first'), find('second')]
  await until(() => members.every(t => t.phase === 'review' && !e.jobs.has(t.id)))
  for (const t of members) e.release(t.id)
  write(workers(1))
  const outcomes = await Promise.allSettled(members.map(t => e.connect(t, true)))
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 1)
  const rejected = outcomes.findIndex(o => o.status === 'rejected')
  assert.match(outcomes[rejected].reason.message, /并发/)
  await e.connect(members[rejected], true)
  assert.equal(e.hasLiveSession(members[rejected]), true)
  assert.equal(e.hasLiveSession(members[1 - rejected]), false)
})

test('each wait uses one valid timeout snapshot, including the result after a live edit', { timeout: 10000 }, async ctx => {
  const { e, call, write } = await configured(ctx, waits(5, 15, 25))
  const durations = []
  const end = Promise.withResolvers()
  e.waits.wait = (_id, ms) => {
    durations.push(ms)
    return end.promise
  }
  const first = call('wait_agent', { timeout_ms: 1 })
  await until(() => durations.length === 1)
  write(waits(0, 0, 20))
  await call('list_agents')
  end.resolve('TimedOut')
  assert.match((await first).message, /minimum of 5ms/)
  await call('wait_agent')
  await assert.rejects(call('wait_agent', { timeout_ms: 21 }), /at most 20/)
  write(waits(12, 10, 20))
  await call('wait_agent')
  write(waits(1, 8, 30))
  await call('wait_agent')
  assert.deepEqual(durations, [5, 0, 0, 8])
})
