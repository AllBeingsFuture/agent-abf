import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fixture, mcp, until, finishHeld } from './agentFixture.mjs'

const spawn = (call, task_name, message = 'hold-test') =>
  call('spawn_agent', { task_name, message, fork_turns: 'none' })
const session = (e, task, action) => e.command('session', { id: task.id, action }, true)
const prompting = (e, task) => e.links.get(task.id)?.currentPrompt

test('继续 after a team stop sends unfinished work back to the same owners exactly once', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find, log } = await fixture(ctx)
  await spawn(call, 'finished', 'inspect')
  await call('wait_agent')
  await spawn(call, 'unread', 'verify')
  await until(() => lead.teamReports.length === 2)
  await spawn(call, 'stopped')
  await spawn(call, 'first')
  await spawn(call, 'second')
  const [finished, stopped, first, second] = ['finished', 'stopped', 'first', 'second'].map(find)
  await until(() => [stopped, first, second].every(t => prompting(e, t)))
  e.stopTask(stopped)
  e.stopTask(lead)
  await until(() => !e.jobs.size)
  assert.deepEqual(lead.teamReports.map(r => r.status), ['sent', 'cancelled'])
  const before = readFileSync(log, 'utf8').length
  await e.command('send', { id: lead.id, text: '继续' }, true)
  await until(() => lead.phase === 'review' && !e.jobs.size)
  assert.deepEqual(lead.teamLog.map(m => m.to), [first.seq, second.seq])
  assert.ok(lead.teamLog.every(m => m.from === lead.seq && m.status === 'sent'))
  assert.deepEqual(lead.teamReports.map(r => r.from).sort(), [finished.seq, find('unread').seq, first.seq, second.seq].sort())
  assert.ok(lead.teamReports.every(r => r.status === 'sent'))
  assert.equal(stopped.phase, 'paused')
  assert.equal(e.state.tasks.length, 6)
  const requests = readFileSync(log, 'utf8').slice(before).trim().split('\n').map(line => JSON.parse(line))
  const prompts = requests.filter(r => r.method === 'session/prompt').map(r => r.params.prompt[0].text)
  assert.equal(requests.filter(r => r.method === 'session/load').length, 3)
  const coordinator = prompts.find(text => text.endsWith('继续'))
  assert.match(coordinator, /Sender: \/root\/unread/)
  assert.doesNotMatch(coordinator, /Sender: \/root\/finished/)
  assert.match(coordinator, /\/root\/first/)
  assert.match(coordinator, /\/root\/second/)
  for (const worker of [first, second]) {
    assert.equal(prompts.filter(text => text.includes('Message Type: NEW_TASK\nTask name: ' + worker.agentPath + '\n')).length, 1)
  }
})

test('continuing before the first worker prompt restores its scope without replaying queued work', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find, log } = await fixture(ctx)
  const gate = Promise.withResolvers()
  const prepare = e.memPalace.prepare.bind(e.memPalace)
  let preparing = false
  e.memPalace.prepare = async (t, ...args) => {
    if (t.parent) {
      preparing = true
      await gate.promise
    }
    return prepare(t, ...args)
  }
  try {
    await spawn(call, 'worker', 'Inspect the model picker')
    await until(() => preparing)
    await call('followup_task', { target: 'worker', message: 'cancelled-followup' })
    e.stopTask(lead)
  } finally {
    gate.resolve()
  }
  await until(() => !e.jobs.size)
  await e.command('send', { id: lead.id, text: '继续' }, true)
  await until(() => lead.phase === 'review' && !e.jobs.size)
  assert.equal(find('worker').phase, 'review')
  assert.deepEqual(lead.teamLog.map(m => m.status), ['cancelled', 'sent'])
  const requests = readFileSync(log, 'utf8')
  assert.match(requests, /Inspect the model picker/)
  assert.doesNotMatch(requests, /cancelled-followup/)
})

test('restarting stays idle until explicit continuation and preserves the original reporting chain', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find, restart } = await fixture(ctx)
  await spawn(call, 'owner')
  const owner = find('owner')
  await until(() => prompting(e, owner))
  const nested = mcp(ctx, e.links.get(owner.id).team.spec())
  await spawn(nested, 'leaf')
  const leaf = find('owner/leaf')
  await until(() => prompting(e, leaf))
  const next = await restart()
  next.maxWorkers = 2
  next.pump()
  assert.equal(next.jobs.size, 0)
  const root = next.task(lead.id)
  assert.deepEqual(root.teamLog, [])
  await next.command('send', { id: root.id, text: 'Continue!' }, true)
  await until(() => root.phase === 'review' && !next.jobs.size)
  assert.deepEqual(root.teamLog.map(m => [m.from, m.to]), [[lead.seq, owner.seq], [owner.seq, leaf.seq]])
  assert.deepEqual(root.teamReports.map(r => r.from), [owner.seq])
  assert.deepEqual(next.task(owner.id).teamReports.map(r => r.from), [leaf.seq])
})

test('a changed request discards the interrupted assignment, including for later continuation', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find } = await fixture(ctx)
  await spawn(call, 'old')
  const worker = find('old')
  await until(() => prompting(e, worker))
  e.stopTask(lead)
  await until(() => !e.jobs.size)
  for (const text of ['继续，但不要派发任务', '继续']) {
    await e.command('send', { id: lead.id, text }, true)
    await until(() => lead.phase === 'review' && !e.jobs.size)
    assert.equal(worker.phase, 'paused')
    assert.deepEqual(lead.teamLog, [])
  }
})

test('automatic continuation honors reduced permissions and worker limits', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find, log } = await fixture(ctx)
  for (const name of ['restricted', 'available', 'extra']) await spawn(call, name)
  const [restricted, available, extra] = ['restricted', 'available', 'extra'].map(find)
  await until(() => [restricted, available, extra].every(t => prompting(e, t)))
  e.stopTask(lead)
  await until(() => !e.jobs.size)
  restricted.workflow.codexMode = 'agent-full-access'
  e.maxWorkers = 1
  await e.command('send', { id: lead.id, text: '继续。' }, true)
  await until(() => lead.phase === 'review' && !e.jobs.size)
  assert.deepEqual(lead.teamLog.map(m => m.to), [available.seq])
  assert.equal(restricted.phase, 'paused')
  assert.equal(extra.phase, 'paused')
  assert.match(readFileSync(log, 'utf8'), /could not resume \/root\/restricted, \/root\/extra/)
})

for (const action of ['interrupt_agent', 'stop', 'dispatcher failure']) {
  test(action + ' cancels a follow-up before the interrupted turn unwinds', { timeout: 15000 }, async ctx => {
    const { e, lead, call, find, log } = await fixture(ctx)
    const gate = Promise.withResolvers()
    const prepare = e.memPalace.prepare.bind(e.memPalace)
    let blocked = false
    e.memPalace.prepare = async (task, ...args) => {
      if (task.parent && !blocked) {
        blocked = true
        await gate.promise
      }
      return prepare(task, ...args)
    }
    const target = 'worker'
    try {
      await spawn(call, target, 'read')
      await until(() => blocked)
      await call('interrupt_agent', { target })
      await call('followup_task', { target, message: 'cancelled-followup' })
      assert.equal(find(target).teamInbox[0].text, 'cancelled-followup')
      if (action === 'interrupt_agent') {
        assert.equal((await call(action, { target })).previous_status, 'running')
      } else if (action === 'stop') {
        e.stopTask(lead)
      } else {
        e.links.get(lead.id).close()
        await until(() => lead.phase === 'failed')
      }
    } finally {
      gate.resolve()
    }
    const worker = find(target)
    await until(() => !e.jobs.has(worker.id))
    assert.equal(worker.phase, 'paused')
    assert.equal(worker.teamInbox, undefined)
    assert.equal(lead.teamLog.at(-1).status, 'cancelled')
    assert.doesNotMatch(readFileSync(log, 'utf8'), /cancelled-followup/)
    if (action === 'interrupt_agent') {
      await call('followup_task', { target, message: 'new assignment' })
      await call('wait_agent')
      assert.equal(lead.teamReports.at(-1).from, worker.seq)
    }
  })
}

test('a failed dispatcher cancels pending work without blocking its parent or holding a slot', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find, log } = await fixture(ctx)
  await spawn(call, 'owner')
  const owner = find('owner')
  await until(() => prompting(e, owner))
  const nested = mcp(ctx, e.links.get(owner.id).team.spec())
  await spawn(nested, 'leaf')
  await until(() => prompting(e, find('owner/leaf')))
  await call('send_message', { target: 'owner', message: 'keep-note' })
  await call('followup_task', { target: 'owner', message: 'obsolete-work' })
  e.links.get(owner.id).close()
  assert.match((await call('wait_agent')).messages[0], /Agent errored/)
  await until(() => e.jobs.size === 1)
  assert.equal(owner.phase, 'failed')
  assert.equal(find('owner/leaf').phase, 'paused')
  assert.deepEqual(owner.teamInbox.map(m => m.text), ['keep-note'])
  assert.deepEqual(lead.teamLog.map(m => m.status), ['queued', 'cancelled'])
  e.maxWorkers = 1
  await spawn(call, 'replacement', 'inspect')
  await call('wait_agent')
  finishHeld(e, lead)
  await until(() => !e.jobs.size && lead.phase === 'review')
  assert.doesNotMatch(readFileSync(log, 'utf8'), /obsolete-work/)
})

for (const failure of ['disconnect', 'restart']) {
  test(`mail in a starting prompt survives a ${failure} without replaying stale work`, { timeout: 15000 }, async ctx => {
    const { e, lead, call, find, log, restart } = await fixture(ctx)
    await spawn(call, 'receiver', 'first')
    await call('wait_agent')
    const worker = find('receiver')
    const connect = e.connect.bind(e)
    const gate = Promise.withResolvers()
    let blocked = false
    e.connect = async (task, ...args) => {
      if (task === worker && !blocked) {
        blocked = true
        await gate.promise
        throw Error('lost connection before prompt')
      }
      return connect(task, ...args)
    }
    let reopening
    try {
      await call('send_message', { target: 'receiver', message: 'before-disconnect' })
      await call('followup_task', { target: 'receiver', message: 'stale-work' })
      await until(() => blocked)
      await call('send_message', { target: 'receiver', message: 'later-note' })
      assert.deepEqual(lead.teamLog.map(m => m.status), ['queued', 'queued', 'queued'])
      if (failure === 'restart') reopening = restart()
    } finally {
      gate.resolve()
    }
    const engine = reopening ? await reopening : e
    let active = call
    const root = engine.task(lead.id)
    if (reopening) {
      assert.equal(engine.jobs.size, 0)
      await engine.command('send', { id: root.id, text: 'hold-test' }, true)
      await until(() => prompting(engine, root))
      active = mcp(ctx, engine.links.get(root.id).team.spec())
    } else {
      assert.match((await call('wait_agent')).messages[0], /lost connection before prompt/)
    }
    assert.deepEqual(root.teamLog.map(m => m.status), ['queued', 'cancelled', 'queued'])
    await active('followup_task', { target: 'receiver', message: 'new-work' })
    assert.match((await active('wait_agent')).messages[0], /local result/)
    const requests = readFileSync(log, 'utf8')
    assert.match(requests, /before-disconnect.*later-note.*new-work/)
    assert.doesNotMatch(requests, /stale-work/)
    assert.equal(requests.split('before-disconnect').length, 2)
    assert.deepEqual(root.teamLog.map(m => m.status), ['sent', 'cancelled', 'sent', 'sent'])
  })
}

test('wait_agent keeps the JSON status separate from fallback MCP mail', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find } = await fixture(ctx)
  await spawn(call, 'worker')
  const worker = find('worker')
  await until(() => prompting(e, worker))
  const waiting = call('wait_agent', {}, { raw: true })
  await until(() => e.waits.waits.has(lead.id))
  finishHeld(e, worker)
  const { content } = await waiting
  assert.deepEqual(content.map(block => block.type), ['text', 'text'])
  assert.deepEqual(JSON.parse(content[0].text), { message: 'Wait completed.', timed_out: false })
  assert.match(content[1].text, /FINAL_ANSWER.*Sender: \/root\/worker.*local result/s)
  assert.equal(lead.teamReports[0].status, 'sent')
})

test('wait_agent does not block on or repeat a live report awaiting ACP confirmation', { timeout: 15000 }, async ctx => {
  const { e, lead, call } = await fixture(ctx, { text: 'steer-test' })
  const gate = Promise.withResolvers()
  const sent = []
  e.links.get(lead.id).steer = async text => {
    sent.push(text)
    return gate.promise
  }
  try {
    await spawn(call, 'worker', 'inspect')
    await until(() => sent.length === 1)
    const { content } = await call('wait_agent', {}, { raw: true })
    assert.equal(content.length, 1)
    assert.deepEqual(JSON.parse(content[0].text), { message: 'Wait completed.', timed_out: false })
    assert.equal(lead.teamReports[0].status, 'queued')
    assert.match(sent[0], /FINAL_ANSWER.*Sender: \/root\/worker/s)
  } finally {
    gate.resolve(true)
  }
  await until(() => lead.teamReports[0].status === 'sent')
  assert.equal(sent.length, 1)
})

test('a report consumed by wait_agent is omitted from the next live delivery', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find } = await fixture(ctx, { text: 'steer-test' })
  await spawn(call, 'alpha')
  await spawn(call, 'beta')
  const alpha = find('alpha'), beta = find('beta')
  await until(() => prompting(e, alpha) && prompting(e, beta))
  const sender = mcp(ctx, e.links.get(alpha.id).team.spec())
  const link = e.links.get(lead.id)
  const steer = link.steer.bind(link)
  const gate = Promise.withResolvers()
  const sent = []
  link.steer = async (text, images) => {
    sent.push(text)
    return sent.length === 1 ? gate.promise : steer(text, images)
  }
  try {
    await sender('send_message', { target: '/root', message: 'progress' })
    await until(() => sent.length === 1)
    finishHeld(e, alpha)
    await until(() => lead.teamReports.length === 1)
  } finally {
    gate.resolve(false)
  }
  const reply = await call('wait_agent')
  assert.equal(reply.messages.filter(text => /FINAL_ANSWER.*Sender: \/root\/alpha/s.test(text)).length, 1)
  finishHeld(e, beta)
  await until(() => lead.teamReports[1]?.status === 'sent')
  assert.equal(sent.length, 2)
  assert.match(sent[1], /Sender: \/root\/beta/)
  assert.doesNotMatch(sent[1], /Sender: \/root\/alpha/)
})

test('a tool interruption leaves descendants running and queues their results for the same owner', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find, log } = await fixture(ctx)
  await spawn(call, 'owner')
  const owner = find('owner')
  await until(() => prompting(e, owner))
  const parent = mcp(ctx, e.links.get(owner.id).team.spec())
  await spawn(parent, 'leaf')
  const leaf = find('owner/leaf')
  await until(() => prompting(e, leaf))
  await call('interrupt_agent', { target: 'owner' })
  await until(() => !e.jobs.has(owner.id))
  assert.equal(owner.phase, 'paused')
  assert.ok(prompting(e, leaf))
  finishHeld(e, lead)
  await until(() => !e.jobs.has(lead.id))
  assert.equal(lead.phase, 'team')
  finishHeld(e, leaf)
  await until(() => lead.phase === 'review' && !e.jobs.size)
  assert.deepEqual(owner.teamReports.map(r => [r.senderPath, r.status]), [['/root/owner/leaf', 'queued']])
  assert.equal(lead.teamReports.length, 0)
  await e.command('send', { id: lead.id, text: 'hold-test' }, true)
  await until(() => prompting(e, lead))
  await call('send_message', { target: 'owner', message: 'context-only' })
  assert.equal(owner.phase, 'paused')
  assert.equal(e.jobs.has(owner.id), false)
  await call('followup_task', { target: 'owner', message: 'verify' })
  const result = await call('wait_agent')
  assert.match(result.messages[0], /Sender: \/root\/owner\n/)
  assert.equal(owner.teamReports[0].status, 'sent')
  const text = readFileSync(log, 'utf8')
  assert.equal(text.split('Sender: /root/owner/leaf').length, 2)
  assert.equal(text.split('context-only').length, 2)
})

test('a late steer acknowledgement cannot consume an interrupted owner’s unread result', { timeout: 15000 }, async ctx => {
  const { e, call, find, log } = await fixture(ctx, { text: 'steer-test' })
  await spawn(call, 'owner', 'steer-test')
  const owner = find('owner')
  await until(() => prompting(e, owner))
  const link = e.links.get(owner.id)
  const parent = mcp(ctx, link.team.spec())
  const gate = Promise.withResolvers()
  let attempted = false
  link.steer = async () => {
    attempted = true
    return gate.promise
  }
  try {
    await spawn(parent, 'leaf', 'review')
    await until(() => attempted)
    await call('interrupt_agent', { target: 'owner' })
  } finally {
    gate.resolve(true)
  }
  await until(() => !e.jobs.has(owner.id))
  assert.equal(owner.teamReports[0].status, 'queued')
  await call('followup_task', { target: 'owner', message: 'resume' })
  await until(() => owner.phase === 'review')
  assert.equal(owner.teamReports[0].status, 'sent')
  assert.equal(readFileSync(log, 'utf8').split('Sender: /root/owner/leaf').length, 2)
})

test('restoring a reused path fails without displacing the live worker', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find } = await fixture(ctx)
  await spawn(call, 'review', 'first')
  await call('wait_agent')
  const original = find('review')
  await session(e, original, 'archive')
  await spawn(call, 'review', 'second')
  await call('wait_agent')
  const current = find('review')
  assert.notEqual(current.id, original.id)
  await assert.rejects(session(e, original, 'restore'), /同名成员.*\/root\/review/)
  assert.equal(original.archived, true)
  assert.equal(original.cwd, '')
  assert.deepEqual((await call('list_agents')).agents.map(a => a.agent_name), ['/root', '/root/review'])
  await call('followup_task', { target: 'review', message: 'verify' })
  await call('wait_agent')
  assert.equal(lead.teamReports.at(-1).from, current.seq)
  await session(e, current, 'archive')
  await session(e, original, 'restore')
  assert.equal(original.cwd, lead.cwd)
  await call('followup_task', { target: 'review', message: 'retry' })
  await call('wait_agent')
  assert.equal(lead.teamReports.at(-1).from, original.seq)
})

test('restoring history leaves the dispatcher stopped until explicitly resumed', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find } = await fixture(ctx)
  await spawn(call, 'worker', 'inspect')
  await call('wait_agent')
  const worker = find('worker')
  await session(e, lead, 'archive')
  await until(() => !e.jobs.size)
  await session(e, worker, 'restore')
  assert.ok(!worker.archived && !lead.archived)
  assert.equal(lead.phase, 'paused')
  const history = worker.messages.length
  await assert.rejects(e.command('send', { id: worker.id, text: 'blocked' }, true), /上级会话.*\/root/)
  assert.equal(worker.messages.length, history)
  assert.equal(e.jobs.size, 0)
  await e.command('send', { id: lead.id, text: 'hold-test' }, true)
  await until(() => prompting(e, lead))
  await e.command('send', { id: worker.id, text: 'hold-test' }, true)
  await until(() => prompting(e, worker))
  assert.equal(lead.phase, 'running')
})

test('archiving a middle dispatcher stops its subtree and leaves siblings running', { timeout: 15000 }, async ctx => {
  const { e, call, find } = await fixture(ctx)
  await spawn(call, 'owner')
  await spawn(call, 'sibling')
  const owner = find('owner'), sibling = find('sibling')
  await until(() => prompting(e, owner) && prompting(e, sibling))
  const parent = mcp(ctx, e.links.get(owner.id).team.spec())
  await spawn(parent, 'leaf')
  const leaf = find('owner/leaf')
  await until(() => prompting(e, leaf))
  await session(e, owner, 'archive')
  await until(() => !e.jobs.has(owner.id) && !e.jobs.has(leaf.id))
  for (const member of [owner, leaf]) {
    assert.ok(member.archived)
    assert.equal(member.phase, 'paused')
    assert.equal(member.cwd, '')
    assert.equal(e.hasLiveSession(member), false)
  }
  assert.ok(prompting(e, sibling))
  assert.deepEqual((await call('list_agents')).agents.map(a => a.agent_name), ['/root', '/root/sibling'])
})

test('restoring a leaf validates and restores all owners before accepting work', { timeout: 15000 }, async ctx => {
  const { e, lead, call, find } = await fixture(ctx)
  await spawn(call, 'owner')
  const owner = find('owner')
  await until(() => prompting(e, owner))
  const parent = mcp(ctx, e.links.get(owner.id).team.spec())
  await spawn(parent, 'leaf', 'inspect')
  await parent('wait_agent')
  const leaf = find('owner/leaf')
  finishHeld(e, owner)
  await call('wait_agent')
  await session(e, leaf, 'archive')
  await session(e, owner, 'archive')
  await spawn(call, 'owner', 'replacement')
  await call('wait_agent')
  const replacement = find('owner')
  await assert.rejects(session(e, leaf, 'restore'), /同名成员.*\/root\/owner/)
  assert.ok(owner.archived && leaf.archived && !replacement.archived)

  finishHeld(e, lead)
  await until(() => lead.phase === 'review')
  await session(e, lead, 'archive')
  await session(e, leaf, 'restore')
  assert.ok(!lead.archived && !owner.archived && !leaf.archived && replacement.archived)
  assert.equal(owner.cwd, lead.cwd)
  assert.equal(leaf.cwd, lead.cwd)
  await e.command('send', { id: leaf.id, text: 'hold-test' }, true)
  await until(() => prompting(e, leaf))
  const restored = mcp(ctx, e.links.get(leaf.id).team.spec())
  assert.deepEqual((await restored('list_agents')).agents.map(a => a.agent_name),
    ['/root', '/root/owner', '/root/owner/leaf'])
  finishHeld(e, leaf)
  await until(() => lead.phase === 'review' && !e.jobs.size)
  assert.equal(owner.teamReports.at(-1).status, 'sent')
  assert.equal(lead.teamReports.at(-1).from, owner.seq)
  assert.equal(lead.teamReports.at(-1).status, 'sent')
})
