import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { fixture, finishHeld, mcp, until } from './agentFixture.mjs'
import { offline } from './offline.mjs'
import { agentConversation } from '../build/forks.js'

const requests = log => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
const adapter = ({ dir }, modes = true) => offline(dir, [
  '--record', join(dir, 'requests'), 'modern', '--fork', ...(modes ? ['--codex-modes'] : []),
])

test('full Codex forks inherit the source session once and resume their own thread', { timeout: 12000 }, async ctx => {
  const { e, lead, call, find, log } = await fixture(ctx, { workflow: { codexMode: 'read-only' } }, adapter)
  const args = { task_name: 'review', message: 'review code', agent_type: 'explorer', model: 'Fast', reasoning_effort: 'high' }
  assert.deepEqual(await call('spawn_agent', args), { task_name: '/root/review' })
  // The source must not advance past spawn before the fork takes its snapshot.
  assert.ok(requests(log).some(r => r.method === 'session/fork'))
  assert.match((await call('wait_agent')).messages[0], /local result/)
  const child = find('review')
  assert.equal(child.session, lead.session + '-fork')
  assert.equal(child.model, 'Fast')
  assert.equal(child.controls.find(c => c.kind === 'reasoning').value, 'high')
  assert.equal(child.forkContext, undefined)
  const fork = requests(log).find(r => r.method === 'session/fork')
  assert.equal(fork.params.sessionId, lead.session)
  assert.match(fork.params.systemPrompt.content[0].text, /You are \/root\/review/)
  const assignment = requests(log).at(-1).params.prompt[0].text
  assert.doesNotMatch(assignment, /hold-test/)
  assert.match(assignment, /You are \/root\/review\. Report to \/root\..*Your assigned role is explorer\./s)
  e.release(child.id)
  await call('followup_task', { target: 'review', message: 'fix' })
  assert.equal((await call('wait_agent')).timed_out, false)
  assert.equal(requests(log).filter(r => r.method === 'session/fork').length, 1)
  assert.equal(requests(log).find(r => r.method === 'session/load').params.sessionId, child.session)
  await call('spawn_agent', { task_name: 'isolated', message: 'review', fork_turns: 'none' })
  assert.equal((await call('wait_agent')).timed_out, false)
  assert.equal(requests(log).filter(r => r.method === 'session/new').length, 2)
  assert.doesNotMatch(requests(log).at(-1).params.prompt[0].text, /hold-test/)
})

test('a different channel receives visible context without opening the source session', { timeout: 12000 }, async ctx => {
  const { e, call, find, log } = await fixture(ctx, {}, async init => {
    adapter(init)
    const workerChannel = await init.e.command('codexChannels', {
      action: 'save', name: 'other', baseUrl: 'https://example.invalid/v1', apiKey: 'fixture',
    }, true)
    init.options.workflow = { workerChannel }
  })
  await call('spawn_agent', { task_name: 'other', message: 'review' })
  const child = find('other')
  await until(() => e.links.get(child.id)?.currentPrompt)
  finishHeld(e, child)
  assert.equal((await call('wait_agent')).timed_out, false)
  assert.equal(requests(log).some(r => r.method === 'session/fork'), false)
  assert.match(requests(log).at(-1).params.prompt[0].text, /user hold-test/)
})

test('an unconfirmed fork cannot receive a prompt', { timeout: 12000 }, async ctx => {
  const { call, find, log } = await fixture(ctx, { workflow: { codexMode: 'read-only' } }, init => adapter(init, false))
  await call('spawn_agent', { task_name: 'unsafe', message: 'review' })
  assert.match((await call('wait_agent')).messages[0], /无法确认 Codex 子任务权限/)
  assert.equal(find('unsafe').phase, 'failed')
  assert.equal(find('unsafe').session, undefined)
  assert.equal(requests(log).filter(r => r.method === 'session/prompt').length, 1)
})

test('nested fallback history follows the original fork boundary after follow-ups', () => {
  const root = { id: 'r', messages: [{ role: 'user', text: 'initial' }, { role: 'tool', text: 'local only' },
    { role: 'agent', text: 'later' }] }
  const child = { id: 'c', parent: 'r', agentFork: { end: 2 }, messages: [{ role: 'user', text: 'research' },
    { role: 'agent', text: 'findings' }] }
  const leaf = { parent: 'c', agentFork: { end: 2 }, messages: [{ role: 'user', text: 'verify' }] }
  assert.equal(agentConversation(leaf, [root, child]), 'user initial\nuser research\nagent findings\nuser verify')
  delete child.agentFork
  assert.doesNotMatch(agentConversation(leaf, [root, child]), /initial/)
})

test('restart keeps unread mail and paused worker identities without replaying work', { timeout: 15000 }, async ctx => {
  const { lead, call, find, log, restart } = await fixture(ctx, { workflow: { codexMode: 'read-only' } }, adapter)
  await call('spawn_agent', { task_name: 'owner', message: 'first' })
  await until(() => lead.teamReports?.[0]?.status === 'queued')
  const { id, session } = find('owner')
  await call('send_message', { target: 'owner', message: 'pending memo' })
  const count = requests(log).length
  const e = await restart()
  e.pump()
  assert.equal(e.jobs.size, 0)
  assert.equal(e.links.size, 0)
  assert.equal(requests(log).length, count)
  assert.equal(e.task(lead.id).teamReports[0].status, 'queued')
  await e.command('send', { id: lead.id, text: 'continue hold-test' }, true)
  await until(() => e.links.get(lead.id)?.currentPrompt)
  const active = mcp(ctx, e.links.get(lead.id).team.spec())
  assert.deepEqual((await active('list_agents')).agents.map(a => a.agent_name), ['/root'])
  await active('followup_task', { target: 'owner', message: 'second' })
  assert.match((await active('wait_agent')).messages[0], /Sender: \/root\/owner/)
  assert.equal(find('owner').id, id)
  const after = requests(log).slice(count)
  assert.deepEqual(after.filter(r => r.method === 'session/load').map(r => r.params.sessionId), [lead.session, session])
  const prompts = after.filter(r => r.method === 'session/prompt').map(r => r.params.prompt[0].text)
  assert.match(prompts[0], /FINAL_ANSWER.*local result/s)
  assert.match(prompts[1], /pending memo.*second/s)
  finishHeld(e, e.task(lead.id))
  await until(() => !e.jobs.size)
  assert.deepEqual(e.task(lead.id).teamReports.map(r => r.status), ['sent', 'sent'])
})
