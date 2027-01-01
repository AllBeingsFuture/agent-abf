import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Engine } from '../build/engine.js'
import { tickSchedules } from '../build/schedules.js'
import { until } from './agentFixture.mjs'
import { offline, removeOffline } from './offline.mjs'

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-schedule-team-'))
  const home = process.env.CODEX_HOME
  process.env.CODEX_HOME = dir
  const e = new Engine(dir, offline(dir), process.execPath, () => {})
  e.state.projects.push({ id: 'p', name: 'local', path: dir, base: '' })
  e.state.memPalace.enabled = false
  e.maxWorkers = 2
  t.after(async () => {
    if (home == null) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = home
    e.shutdown()
    await until(() => !e.jobs.size)
    e.db.close()
    await removeOffline(dir)
  })

  // Hold each prompt until the test replies or the engine cancels its link.
  const prompts = []
  e.connect = async task => {
    const { promise, resolve } = Promise.withResolvers()
    task.session = task.id
    const link = {
      session: task.session, conn: new AbortController(), cancel: resolve, close() { this.conn.abort() },
      send(text) {
        prompts.push({ task, text, reply(body) {
          task.messages.push({ role: 'agent', text: body })
          resolve()
        } })
        return promise
      },
    }
    e.links.set(task.id, link)
    return link
  }
  const next = async () => {
    await until(() => prompts.length || !e.jobs.size)
    assert.ok(prompts.length, e.state.tasks.find(task => task.error)?.error || 'Expected a prompt')
    return prompts.shift()
  }
  const save = data => e.command('schedule', { action: 'save', project: 'p', title: 'Audit', text: 'Review changes',
    day: -1, time: '09:00', continueLast: true, ...data }, true)
  const spawn = (lead, provider) => e.collaborate(lead, 'spawn_agent', {
    task_name: 'review', message: 'Check results', fork_turns: 'none', worker_provider: provider,
  }, new AbortController().signal)
  return { e, save, next, spawn }
}

test('a report loop waits for its Codex worker and uses only the lead summary to schedule another round', async t => {
  const { e, save, next, spawn } = setup(t)
  await save({ agent: 'codex', auto: true, readOnly: true, loop: { intervalMinutes: 1, stopWhen: 'All checks pass' } })
  const item = e.state.schedules[0]
  // Existing schedules can retain a non-default channel.
  item.channel = await e.command('codexChannels', {
    action: 'save', name: 'offline', baseUrl: 'https://example.invalid/', apiKey: 'offline',
  }, true)
  await tickSchedules(e, item.next)
  const lead = await next()
  assert.equal(lead.task.auto, true)
  assert.equal(lead.task.agentPath, '/root')
  assert.equal(lead.task.workflow.executor, 'codex')
  assert.equal(lead.task.workflow.workerChannel, item.channel)
  await assert.rejects(spawn(lead.task, 'claude'), /Unavailable/)
  await spawn(lead.task)
  const worker = await next()
  assert.equal(worker.task.parent, lead.task.id)
  for (const task of [lead.task, worker.task]) {
    assert.equal(task.agent, 'codex')
    assert.equal(task.scheduleId, item.id)
    assert.equal(task.workflow.channel, item.channel)
    assert.equal(task.workflow.codexMode, 'read-only')
  }
  const stillWaiting = async () => {
    await tickSchedules(e, Date.now() + 120_000)
    assert.equal(item.enabled, true)
    assert.equal(item.loopRuns, 1)
    assert.equal(item.loopFinishedAt, undefined)
    assert.equal(item.next, 0)
  }
  lead.reply('Delegated.\n[[ABF_LOOP_STOP]]')
  await until(() => !e.jobs.has(lead.task.id))
  assert.equal(lead.task.phase, 'team')
  await stillWaiting()
  worker.reply('Worker evidence.\n[[ABF_LOOP_STOP]]')
  const summary = await next()
  assert.equal(summary.task.id, lead.task.id)
  assert.match(summary.text, /Worker evidence/)
  assert.match(summary.text, /All checks pass/)
  await stillWaiting()
  summary.reply('One check left.\n[[ABF_LOOP_CONTINUE]]')
  await until(() => !e.jobs.size)
  assert.equal(item.next, item.loopFinishedAt + 60_000)
  e.busy.add(worker.task.id)
  await tickSchedules(e, item.next)
  assert.equal(item.loopRuns, 1)
  e.busy.delete(worker.task.id)
  lead.task.teamInbox = [{ id: 'note', sender: worker.task.seq, text: 'FYI', passive: true }]
  await tickSchedules(e, item.next)
  const second = await next()
  assert.equal(second.task.id, lead.task.id)
  assert.equal(item.loopRuns, 2)
  second.reply('Verified.\n[[ABF_LOOP_STOP]]')
  await until(() => !e.jobs.size)
  assert.equal(item.enabled, false)
})

test('stopping a loop cancels a running Claude worker while its lead waits', async t => {
  const { e, save, next, spawn } = setup(t)
  const id = await save({ agent: 'claude', auto: true, loop: { intervalMinutes: 0 } })
  const item = e.state.schedules[0]
  await tickSchedules(e, item.next)
  const lead = await next()
  assert.equal(lead.task.agent, 'claude')
  assert.equal(lead.task.workflow.executor, 'claude')
  await spawn(lead.task)
  const worker = await next()
  assert.equal(worker.task.agent, 'claude')
  lead.reply('Waiting for the worker.')
  await until(() => lead.task.phase === 'team')
  await e.command('schedule', { action: 'stop', id }, true)
  await until(() => !e.jobs.size)
  assert.equal(lead.task.phase, 'paused')
  assert.equal(worker.task.phase, 'paused')
  await tickSchedules(e, Date.now() + 60_000)
  assert.equal(item.enabled, false)
  assert.equal(item.history.length, 1)
})

test('calendar schedules isolate single and team sessions and restrict only multi-agent reports to Codex', async t => {
  const { e, save, next } = setup(t)
  const report = { agent: 'claude', readOnly: true }
  await assert.rejects(save({ ...report, auto: true }), /Codex/)
  await assert.rejects(save({ ...report, auto: true, loop: { intervalMinutes: 0 } }), /Codex/)
  const id = await save(report)
  const run = async auto => {
    await save({ id, agent: 'claude', auto })
    await tickSchedules(e, e.state.schedules[0].next)
    const turn = await next()
    turn.reply('Complete.')
    await until(() => !e.jobs.size)
    return turn.task
  }
  const single = await run()
  const team = await run(true)
  assert.equal(team.agentPath, '/root')
  assert.notEqual(team.id, single.id)
  assert.equal((await run(true)).id, team.id)
  const plain = await run(false)
  assert.notEqual(plain.id, team.id)
  assert.equal(plain.agentPath, undefined)
})
