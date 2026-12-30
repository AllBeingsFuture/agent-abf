import { offline, removeOffline } from './offline.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Engine, parsePlan } from '../build/engine.js'
import { git } from '../build/git.js'
const wait = async (f) => {
  for (let i = 0; i < 160; i++) {
    if (f()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.fail('timeout ' + f)
}
async function setup(ctx) {
  const dir = mkdtempSync(resolve(tmpdir(), 'relay-test-'))
  const repo = resolve(dir, 'repo')
  mkdirSync(repo)
  await git(repo, 'init', '-b', 'main')
  await git(repo, 'config', 'user.name', 'Local fixture')
  await git(repo, 'config', 'user.email', 'test@example.invalid')
  await git(repo, 'config', 'commit.gpgSign', 'false')
  await git(repo, 'commit', '--allow-empty', '-m', 'init')
  const restart = () => new Engine(dir, offline(dir), process.execPath, () => {})
  const e = restart()
  ctx.after(() => {
    e.shutdown()
    e.db.close()
    return removeOffline(dir)
  })
  const id = await e.command('add', { path: repo })
  const create = async (text, team = false, manual = false) =>
    e.task(await e.command('create', { project: id, agent: 'codex', text, team, manual }))
  return { e, repo, create, restart }
}
test('No invalid dependencies or unregistered providers', () => {
  assert.throws(() => parsePlan('{"tasks":[{"title":"a","brief":"b","agent":"fake"}]}', []))
  assert.throws(() =>
    parsePlan('{"tasks":[{"title":"a","brief":"b","agent":"a","after":1}]}', [{ id: 'a' }]),
  )
})
test('independent sessions in one local folder start while a question is pending', async (ctx) => {
  const { e, repo } = await setup(ctx)
  const path = resolve(repo, '..', 'shared')
  mkdirSync(path)
  const project = await e.command('add', { path })
  const start = async text => e.task(await e.command('create', { project, agent: 'codex', text }))
  const first = await start('question-test')
  await wait(() => first.phase === 'waiting')
  const second = await start('independent')
  assert.equal(second.phase, 'running')
  await wait(() => second.phase === 'review')
  assert.equal(second.cwd, first.cwd)
  assert.equal(first.phase, 'waiting')
  await e.command('answer', { id: first.id, key: first.questions[0].id, action: 'decline' })
  await wait(() => first.phase === 'review')
})
test('the client declines tool permissions and rejects retired operations', async (ctx) => {
  const { e, create } = await setup(ctx)
  const t = await create('permission-test')
  await wait(() => t.phase === 'review')
  assert.equal(t.messages.at(-1).text, 'cancelled')
  for (const op of ['permission','diff','commit','merge','publish','resume','fresh','done','handoff','steer','unqueue','editQueue','adapter','trackPull','cleanupTree'])
    await assert.rejects(e.command(op, { id: t.id }, true))
  await e.command('send', { id: t.id, text: 'next' })
  await wait(() => t.phase === 'review')
  assert.equal(t.messages.at(-1).text, 'local result')
})
test('independent worktrees, parallel workers, aggregation', async (ctx) => {
  const { e, create, repo } = await setup(ctx)
  const lead = await create('build', true, true)
  await wait(() => lead.phase === 'plan' || lead.phase === 'failed')
  assert.equal(lead.phase, 'plan', lead.error)
  const timing = lead.messages[0].turn
  assert.equal(timing.finished, undefined)
  assert.equal(e.state.tasks.length, 1)
  await e.command('launch', { id: lead.id })
  const [a, b] = e.state.tasks
  await wait(() => lead.phase === 'done')
  assert.equal(lead.messages.at(-1).text, '合计 2 项')
  assert.deepEqual(lead.messages.filter(m => m.turn).map(m => m.turn), [timing])
  assert.ok(timing.started <= a.messages[0].turn.started && timing.finished >= a.messages[0].turn.finished)
  assert.notEqual(a.cwd, b.cwd)
  assert.equal(existsSync(resolve(repo, 'result.txt')), false)
  assert.equal(readFileSync(resolve(b.cwd, 'result.txt'), 'utf8'), 'code-a')
})
test('auto dispatch and aggregation', async (ctx) => {
  const { e, create } = await setup(ctx)
  const t = await create('build', true)
  await wait(() => t.phase === 'done')
  assert.equal(e.state.tasks.length, 3)
})
test('shutdown and session recovery after restart', async (ctx) => {
  const { e, create, restart } = await setup(ctx)
  const t = await create('first')
  await wait(() => t.phase === 'review')
  const first = { ...t.messages[0].turn }
  assert.ok(first.finished >= first.started)
  await e.command('send', { id: t.id, text: 'hold-test' })
  await wait(() => t.phase === 'running')
  assert.ok(t.messages.at(-1).turn.started >= first.finished)
  e.shutdown()
  await wait(() => !e.jobs.size)
  assert.equal(t.phase, 'paused')
  const next = restart()
  try {
    assert.equal(next.task(t.id).phase, 'paused')
    await next.command('send', { id: t.id, text: 'continue' })
    await wait(() => next.task(t.id).phase === 'review')
    assert.equal(next.task(t.id).messages.at(-1).text, 'local result')
    const turns = next.task(t.id).messages.filter(m => m.role === 'user').map(m => m.turn)
    assert.deepEqual(turns[0], first)
    assert.equal(turns[1].interrupted, true)
    assert.ok(turns[1].finished >= turns[1].started)
    assert.ok(turns[2].started >= turns[1].finished && turns[2].finished >= turns[2].started)
  } finally {
    next.shutdown()
    next.db.close()
  }
})

test('six independent tasks run concurrently and reuse sessions', async (ctx) => {
  const { e, create } = await setup(ctx)
  const rounds = Number(process.env.RELAY_SOAK_ROUNDS || 2)
  assert.ok(Number.isSafeInteger(rounds) && rounds > 0)
  const tasks = []
  const children = new Set()
  const original = new Map()
  let peakJobs = 0, peakLinks = 0, peakRSS = 0
  e.emit = () => {
    peakJobs = Math.max(peakJobs, e.jobs.size)
    peakLinks = Math.max(peakLinks, e.links.size)
    for (const link of e.links.values()) {
      if (children.has(link.child)) continue
      children.add(link.child)
      link.child.once('close', () => children.delete(link.child))
    }
  }
  for (let round = 0; round < rounds; round++) {
    if (!round) {
      for (let i = 0; i < 6; i++) tasks.push(await create('batch ' + i))
    } else {
      for (const t of tasks) {
        await e.command('send', { id: t.id, text: 'continue' })
      }
    }
    await wait(() => !e.jobs.size)
    for (const t of tasks) {
      assert.equal(t.phase, 'review', t.error)
      assert.equal(t.messages.at(-1).text, 'local result')
    }
    assert.equal(e.links.size, tasks.length)
    assert.equal(children.size, tasks.length)
    for (const t of tasks) {
      const link = e.links.get(t.id)
      assert.ok(link && !link.closed)
      if (!round) original.set(t.id, link)
      else assert.equal(link, original.get(t.id))
    }
    peakRSS = Math.max(peakRSS, process.memoryUsage.rss())
  }
  assert.equal(peakJobs, tasks.length)
  assert.equal(peakLinks, tasks.length)
  ctx.diagnostic(JSON.stringify({ rounds, peakJobs, peakLinks, peakEngineRSSBytes: peakRSS }))
  e.shutdown()
  await wait(() => !children.size)
})

test('a question never blocks another task and a crashed connection invalidates its form', async ctx => {
  const { e, create } = await setup(ctx)
  const t = await create('question-test')
  const other = await create('independent')
  await wait(() => t.phase === 'waiting' && other.phase === 'review')
  const key = t.questions[0].id
  e.links.get(t.id).child.kill('SIGKILL')
  await wait(() => t.phase === 'failed')
  assert.equal(t.questions.length, 0)
  await assert.rejects(e.command('answer', { id: t.id, key, action: 'cancel' }))
  await e.command('send', { id: t.id, text: 'verify-load' })
  await wait(() => t.phase === 'review')
})

test('messages cannot answer a structured question, images are accepted after the form closes', async ctx => {
  const { e, create } = await setup(ctx)
  const t = await create('question-test')
  await wait(() => t.phase === 'waiting')
  const id = t.id
  const images = [{ data: '/9j/AA==', preview: 'data:image/jpeg;base64,/9j/AA==' }]
  await assert.rejects(e.command('send', { id, text: 'cancel', images }), /正在执行/)
  assert.equal(e.db.prepare('SELECT count(*) AS n FROM attachments').get().n, 0)
  await e.command('answer', { id, key: t.questions[0].id, action: 'cancel' })
  await wait(() => t.phase === 'review')
  await e.command('send', { id, text: 'second', images })
  await wait(() => t.phase === 'review')
  assert.deepEqual(t.messages.filter(m => m.role === 'user').map(m => m.text), ['question-test', 'second'])
  assert.equal(t.messages.at(-1).text, 'received image/jpeg /9j/AA==')
  const imageId = t.messages.at(-2).images[0].id
  assert.equal(await e.command('messageImage', { id, imageId }, true), images[0].data)
})

const screenshot = { data: '/9j/AA==', preview: 'data:image/jpeg;base64,/9j/AA==' }
const png = { ...screenshot, data: 'iVBORw0KGgoAAA==' }

test('permission denial skips the command when possible and recovers when the adapter only offers cancellation', async ctx => {
  const { e } = await setup(ctx)
  const id = await e.command('chat', { agent: 'codex', text: 'decline-test' })
  const t = e.task(id)
  await wait(() => !e.jobs.size)
  assert.equal(t.phase, 'review', t.error)
  assert.equal(t.messages.at(-1).text, 'decline')
  await e.command('send', { id, text: 'permission-stop-test' })
  await wait(() => !e.jobs.size)
  assert.equal(t.phase, 'review', t.error)
  assert.equal(t.messages.at(-1).text, 'local result')
  assert.ok(t.messages.some(m => m.role === 'system' && m.text.includes('权限')))
})

test('a cancellation after a failed tool continues the same turn without replaying the request or images', async ctx => {
  const { e } = await setup(ctx)
  const log = resolve(e.dir, 'requests')
  e.root = offline(e.dir, ['--record', log, '--steering'])
  const completed = []
  e.onComplete = t => completed.push(t.id)
  const id = await e.command('chat', { agent: 'codex', text: 'failed-tool-test', images: [png] })
  await wait(() => !e.jobs.size)
  const t = e.task(id)
  assert.equal(t.phase, 'review', t.error)
  assert.deepEqual(completed, [id])
  assert.deepEqual(t.messages.map(m => m.role), ['user', 'tool', 'system', 'agent'])
  assert.match(t.messages[1].text, /失败/)
  assert.equal(t.messages.at(-1).text, 'local result')
  assert.ok(t.messages[0].turn.finished && !t.messages[0].turn.interrupted)
  const trace = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(trace.map(r => r.method), ['session/new', 'session/prompt', 'session/prompt'])
  assert.equal(trace[1].params.sessionId, trace[2].params.sessionId)
  assert.equal(trace[1].params.prompt[1].data, png.data)
  assert.equal(trace[2].params.prompt.length, 1)
  assert.doesNotMatch(trace[2].params.prompt[0].text, /failed-tool-test|Work only in/)
})

test('a repeated tool interruption ends the turn after one continuation', async ctx => {
  const { e } = await setup(ctx)
  const id = await e.command('chat', { agent: 'codex', text: 'failed-tool-test twice' })
  await wait(() => !e.jobs.size)
  const t = e.task(id)
  assert.equal(t.phase, 'failed')
  assert.equal(t.messages.filter(m => m.role === 'tool').length, 2)
  assert.equal(t.messages[0].turn.interrupted, true)
})

test('manual stop after a failed tool prevents automatic continuation', async ctx => {
  const { e } = await setup(ctx)
  const id = await e.command('chat', { agent: 'codex', text: 'failed-tool-test hold-test' })
  const t = e.task(id)
  await wait(() => t.messages.some(m => m.role === 'tool' && m.text.endsWith('失败')))
  await e.command('stop', { id }, true)
  await wait(() => !e.jobs.size)
  assert.equal(t.phase, 'paused')
  assert.equal(e.links.has(id), false)
  assert.deepEqual(t.messages.filter(m => m.role === 'system').map(m => m.text), ['任务已停止。'])
})

test('tool failures do not restart completed turns, unrelated cancellations, refusals or cancelled questions', async ctx => {
  const { e } = await setup(ctx)
  const id = await e.command('chat', { agent: 'codex', text: 'failed-tool-test complete' })
  const t = e.task(id)
  await wait(() => !e.jobs.size)
  assert.equal(t.phase, 'review', t.error)
  assert.equal(t.messages.at(-1).role, 'tool')
  for (const text of ['cancel-only-test', 'failed-tool-test refusal', 'failed-tool-test question-test']) {
    await e.command('send', { id, text })
    if (text.includes('question-test')) {
      await wait(() => t.phase === 'waiting')
      await e.command('answer', { id, key: t.questions[0].id, action: 'cancel' })
    }
    await wait(() => !e.jobs.size)
    assert.equal(t.phase, 'failed', text)
  }
})

test('sent images survive restart, stay scoped to their session and are removed on deletion', async ctx => {
  const { e, restart } = await setup(ctx)
  const id = await e.command('chat', { agent: 'codex', text: 'picture', images: [screenshot, png] })
  const other = await e.command('chat', { agent: 'codex', text: 'another chat' })
  await wait(() => !e.jobs.size)
  e.shutdown()
  const next = restart()
  try {
    const [first, second] = next.task(id).messages[0].images
    assert.deepEqual(Object.keys(first).sort(), ['id', 'preview'])
    const read = (task, imageId) => next.command('messageImage', { id: task, imageId }, true)
    assert.equal(await read(id, second.id), png.data)
    assert.equal(await read(other, second.id), null)
    await assert.rejects(next.command('messageImage', { id, imageId: first.id }))
    // Earlier versions discarded the sent copy after delivery.
    next.db.prepare('DELETE FROM attachments WHERE id=?').run(first.id)
    assert.equal(await read(id, first.id), null)
    assert.equal(first.preview, screenshot.preview)
    await next.command('session', { id, action: 'archive' })
    await next.command('session', { id, action: 'delete', confirm: id })
    assert.equal(next.db.prepare('SELECT count(*) AS n FROM attachments').get().n, 0)
  } finally {
    next.shutdown()
    next.db.close()
  }
})

test('running turns receive text and images in order over the existing ACP prompt', async ctx => {
  const { e, repo, create } = await setup(ctx)
  const log = resolve(repo, '..', 'requests')
  e.root = offline(e.dir, ['--record', log, '--steering'])
  const t = await create('steer-test')
  const id = t.id
  // Send before the adapter has even connected.
  const quotes = ['左侧导航', '操作区示例']
  await e.command('send', { id, text: '先看布局', quotes }, true)
  assert.equal(t.pending, 'steer-test')
  await wait(() => t.messages.some(m => m.text === '先看布局'))
  assert.equal(t.phase, 'running')
  await assert.rejects(e.command('config', { id }), /正在执行/)
  const images = [screenshot, png]
  await e.command('draft', { id, action: 'save', version: 'v1', text: '再看截图', images }, true)
  await e.command('send', { id, text: '再看截图', images, draftVersion: 'v1' }, true)
  await wait(() => !e.jobs.size)
  assert.equal(t.phase, 'review', t.error)
  assert.equal(t.messages.at(-1).text, 'steered with image/jpeg, image/png')
  const requests = t.messages.filter(m => m.role === 'user')
  assert.deepEqual(requests.map(m => m.text), ['steer-test', '先看布局', '再看截图'])
  assert.ok(requests.every(m => Number.isFinite(m.sentAt)))
  assert.ok(requests[0].sentAt <= requests[0].turn.started)
  assert.equal(t.messages.at(-2).images.length, 2)
  assert.equal(t.messages.at(-2).draftText, undefined)
  assert.equal(t.outbox, undefined)
  assert.equal((await e.command('draft', { id, action: 'load' }, true)).text, '')
  for (const [i, image] of t.messages.at(-2).images.entries())
    assert.equal(await e.command('messageImage', { id, imageId: image.id }, true), images[i].data)
  assert.doesNotMatch(JSON.stringify(t), /iVBOR/)
  const logEntries = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(logEntries.filter(r => r.method === 'session/prompt').length, 1)
  const steers = logEntries.filter(r => r.method === '_session/steering')
  assert.deepEqual(t.messages.find(m => m.text === '先看布局').quotes, quotes)
  assert.ok(steers[0].params.prompt[0].text.includes(JSON.stringify(quotes)))
  assert.ok(steers[0].params.prompt[0].text.endsWith('先看布局'))
  assert.equal(steers[1].params.prompt[0].text, '再看截图')
  assert.deepEqual(steers[1].params.prompt.slice(1).map(i => i.data), images.map(i => i.data))
})

test('when a prompt ends before steering is acknowledged, exactly one normal turn follows', async ctx => {
  const { e, create } = await setup(ctx)
  e.root = offline(e.dir, ['--steering'])
  const t = await create('steer-test')
  await wait(() => t.messages.at(-1).text === 'awaiting follow-up')
  await e.command('send', { id: t.id, text: 'end-before-steer', images: [screenshot] })
  await wait(() => !e.jobs.size)
  assert.equal(t.phase, 'review', t.error)
  assert.deepEqual(t.messages.map(m => m.text), [
    'steer-test', 'awaiting follow-uporiginal reply', 'end-before-steer', 'received image/jpeg /9j/AA==',
  ])
})

test('a rejected live send leaves the original turn and its unsent draft intact', async ctx => {
  const { e, create } = await setup(ctx)
  e.root = offline(e.dir, ['--steering'])
  const t = await create('steer-test')
  await wait(() => t.messages.at(-1).text === 'awaiting follow-up')
  const id = t.id
  const draft = { text: 'reject-steer', images: [png], version: 'v1' }
  await e.command('draft', { id, action: 'save', ...draft }, true)
  await assert.rejects(e.command('send', { id, ...draft, draftVersion: draft.version }, true), /Invalid input/)
  assert.deepEqual(await e.command('draft', { id, action: 'load' }, true), draft)
  assert.equal(t.phase, 'running')
  assert.equal(t.outbox, undefined)
  assert.equal(t.messages.length, 2)
  await e.command('send', { id, images: [png] }, true)
  await wait(() => !e.jobs.size)
  assert.equal(t.messages.at(-1).text, 'steered with image/png')
  assert.equal(e.db.prepare('SELECT count(*) AS n FROM attachments').get().n, 1)
})

for (const stage of ['capture', 'steer']) test('crash during ' + stage + ' keeps a pending send and the newer draft', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-recovery-'))
  const restart = () => new Engine(dir, process.cwd(), process.execPath, () => {})
  const e = restart()
  ctx.after(async () => {
    e.shutdown()
    e.db.close()
    await removeOffline(dir)
  })
  const task = e.create('chat', 'codex', 'crash recovery', '')
  const { id } = task
  task.phase = 'running'
  e.save()
  const original = { text: '  first\n', images: [png], quotes: ['quoted'], version: 'v1' }
  const later = { text: 'second', images: [screenshot], quotes: ['new'], version: 'v2' }
  const started = Promise.withResolvers()
  const ack = Promise.withResolvers()
  const hold = () => { started.resolve(); return ack.promise }
  e.memPalace.capture = stage === 'capture' ? hold : async () => undefined
  e.livePrompts.set(id, { link: { steer: hold } })
  await e.command('draft', { id, action: 'save', ...original }, true)
  const pending = e.command('send', { id, ...original, draftVersion: original.version }, true)
  try {
    await started.promise
    await e.command('draft', { id, action: 'save', ...later }, true)
    // Open the durable state before any acknowledgement, stop or graceful shutdown.
    const next = restart()
    try {
      const recovered = next.task(id)
      assert.equal(recovered.phase, 'paused')
      assert.equal(recovered.outbox, undefined)
      const unsent = recovered.messages.filter(m => m.draftText !== undefined)
      assert.equal(unsent.length, 1)
      assert.equal(unsent[0].role, 'system')
      assert.equal(unsent[0].draftText, original.text)
      assert.deepEqual(unsent[0].quotes, original.quotes)
      assert.equal(next.attachments.get(id, unsent[0].images[0].id), png.data)
      assert.deepEqual(next.drafts.load(id), later)
      next.pump()
      assert.equal(next.jobs.size, 0)
    } finally {
      next.shutdown()
      next.db.close()
    }
  } finally {
    e.stopTask(task)
    ack.resolve(true)
    await assert.rejects(pending, /未确认送达/)
  }
})

test('a failed outbox write leaves the editor intact and nothing to replay', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-outbox-'))
  const e = new Engine(dir, process.cwd(), process.execPath, () => {})
  ctx.after(async () => {
    e.shutdown()
    e.db.close()
    await removeOffline(dir)
  })
  const task = e.create('chat', 'codex', 'failed save', '')
  const { id } = task
  task.phase = 'running'
  const draft = { text: 'original', images: [png], version: 'v1' }
  await e.command('draft', { id, action: 'save', ...draft }, true)
  e.db.exec(`CREATE TEMP TRIGGER fail_outbox BEFORE INSERT ON state
    WHEN instr(NEW.data, '"outbox"') > 0 BEGIN SELECT RAISE(ABORT, 'queue write failed'); END`)
  await assert.rejects(e.command('send', { id, ...draft, draftVersion: draft.version }, true), /queue write failed/)
  assert.equal(task.outbox, undefined)
  assert.equal(e.db.prepare('SELECT count(*) AS n FROM attachments').get().n, 0)
  assert.deepEqual(e.drafts.load(id), draft)
})

test('a rejected live send can be recovered after the editor has moved on', async ctx => {
  const { e, create, restart } = await setup(ctx)
  e.root = offline(e.dir, ['--steering'])
  const t = await create('steer-test')
  await wait(() => t.messages.at(-1).text === 'awaiting follow-up')
  const id = t.id
  const original = { text: '  original\n', images: [png], quotes: ['quoted'], version: 'v1' }
  const later = { text: 'new draft', images: [screenshot], quotes: ['new quote'], version: 'v2' }
  const ack = Promise.withResolvers()
  let started = false
  e.links.get(id).steer = () => { started = true; return ack.promise }
  await e.command('draft', { id, action: 'save', ...original }, true)
  const pending = e.command('send', { id, ...original, draftVersion: original.version }, true)
  await wait(() => started)
  await e.command('draft', { id, action: 'save', ...later }, true)
  ack.reject(Error('Invalid input'))
  await assert.rejects(pending, /Invalid input/)
  assert.equal(t.phase, 'running')
  assert.equal(t.outbox, undefined)
  await e.command('stop', { id }, true)
  await wait(() => !e.jobs.size)
  const next = restart()
  try {
    assert.deepEqual(await next.command('draft', { id, action: 'load' }, true), later)
    const unsent = next.task(id).messages.filter(m => m.draftText !== undefined)
    assert.equal(unsent.length, 1)
    assert.equal(unsent[0].role, 'system')
    assert.equal(unsent[0].draftText, original.text)
    assert.deepEqual(unsent[0].quotes, original.quotes)
    assert.equal(await next.command('messageImage', { id, imageId: unsent[0].images[0].id }, true), png.data)
  } finally {
    next.shutdown()
    next.db.close()
  }
})

test('startup preserves legacy outbox images, quotes and text without replay or draft replacement', async ctx => {
  const { e, restart } = await setup(ctx)
  const t = e.create('chat', 'codex', 'legacy', '')
  const id = t.id
  const later = { text: 'newer', version: 'v2', images: [] }
  await e.command('draft', { id, action: 'save', ...later }, true)
  // Simulate a crash with the pre-draftText database shape, not a graceful shutdown.
  t.phase = 'running'
  t.outbox = [
    { role: 'user', text: 'keep me', images: e.attachments.store(id, [png]), quotes: ['original'] },
    { role: 'user', text: 'Please examine the attached image.', images: e.attachments.store(id, [screenshot]) },
  ]
  e.save()
  const next = restart()
  try {
    const task = next.task(id)
    assert.equal(task.outbox, undefined)
    assert.equal(task.phase, 'paused')
    const unsent = task.messages.filter(m => m.role === 'system' && m.draftText !== undefined)
    assert.deepEqual(unsent.map(m => m.draftText), ['keep me', ''])
    assert.deepEqual(unsent[0].quotes, ['original'])
    for (const [i, image] of [png, screenshot].entries())
      assert.equal(await next.command('messageImage', { id, imageId: unsent[i].images[0].id }, true), image.data)
    assert.deepEqual(await next.command('draft', { id, action: 'load' }, true), later)
    next.pump()
    assert.equal(next.jobs.size, 0)
  } finally {
    next.shutdown()
    next.db.close()
  }
})

test('upgrading an upstream outbox keeps mobile messages out of desktop draft recovery', async ctx => {
  const { e, restart } = await setup(ctx)
  const t = e.create('chat', 'codex', 'mixed outbox', '')
  t.phase = 'running'
  t.outbox = [
    { role: 'user', text: 'phone', mobileLimit: 'read-only' },
    { role: 'user', text: 'desktop' },
  ]
  e.save()
  const next = restart()
  try {
    const task = next.task(t.id)
    assert.equal(task.outbox, undefined)
    assert.equal(task.phase, 'paused')
    const unsent = task.messages.filter(m => m.role === 'system' && m.text.startsWith('未发送'))
    assert.deepEqual(unsent.map(m => m.text), ['未发送 · phone', '未发送 · desktop'])
    assert.equal(unsent[0].mobileLimit, 'read-only')
    assert.equal(unsent[0].draftText, undefined)
    assert.equal(unsent[1].draftText, 'desktop')
  } finally {
    next.shutdown()
    next.db.close()
  }
})

for (const action of ['stop', 'archive']) for (const stage of ['capture', 'steer']) test(`${action} preserves a draft while delivery is unconfirmed (${stage})`, async ctx => {
  const { e, create } = await setup(ctx)
  e.root = offline(e.dir, ['--steering'])
  const t = await create('steer-test')
  await wait(() => t.messages.at(-1).text === 'awaiting follow-up')
  const id = t.id
  const ack = Promise.withResolvers()
  let started = false
  let steered = false
  if (stage === 'capture') e.memPalace.capture = () => { started = true; return ack.promise }
  e.links.get(id).steer = () => { steered = true; started = true; return ack.promise }
  const draft = { text: 'pending', images: [png], quotes: ['example'], version: 'v1' }
  await e.command('draft', { id, action: 'save', ...draft }, true)
  const pending = e.command('send', { id, ...draft, draftVersion: draft.version }, true)
  assert.equal(t.outbox[0].text, 'pending')
  await wait(() => started)
  await e.command(action === 'stop' ? 'stop' : 'session', { id, action }, true)
  if (stage === 'steer' && action === 'stop') ack.reject(Error('disconnected'))
  else ack.resolve(false)
  await assert.rejects(pending, /未确认送达/)
  assert.equal(steered, stage === 'steer')
  await wait(() => !e.jobs.size)
  if (t.archived) await e.command('session', { id, action: 'restore' }, true)
  assert.deepEqual(await e.command('draft', { id, action: 'load' }, true), draft)
  assert.equal(t.outbox, undefined)
  assert.equal(t.phase, 'paused')
  assert.equal(t.messages.filter(m => m.role === 'user').length, 1)
})

for (const action of ['stop', 'archive', 'shutdown']) test(`${action} keeps queued desktop drafts separate from later edits across restart`, async ctx => {
  const { e, restart, create } = await setup(ctx)
  const t = await create('hold-test')
  const id = t.id
  await wait(() => !!t.session)
  const drafts = [
    { text: '  第一条\n', images: [png], quotes: ['原文'], version: 'v1' },
    { text: '', images: [screenshot], version: 'v2' },
  ]
  for (const draft of drafts) {
    await e.command('draft', { id, action: 'save', ...draft }, true)
    await e.command('send', { id, ...draft, draftVersion: draft.version }, true)
  }
  assert.equal(t.outbox.length, 2)
  const later = { text: '继续编辑', images: [png], version: 'v3' }
  await e.command('draft', { id, action: 'save', ...later }, true)
  if (action === 'shutdown') e.shutdown()
  else await e.command(action === 'stop' ? 'stop' : 'session', { id, action }, true)
  await wait(() => !e.jobs.size)
  const next = restart()
  try {
    if (action === 'archive') await next.command('session', { id, action: 'restore' }, true)
    assert.deepEqual(await next.command('draft', { id, action: 'load' }, true), later)
    const resumed = next.task(id)
    assert.equal(resumed.outbox, undefined)
    const unsent = resumed.messages.filter(m => m.draftText !== undefined)
    assert.equal(unsent.length, drafts.length)
    for (const [i, message] of unsent.entries()) {
      assert.equal(message.role, 'system')
      assert.equal(message.draftText, drafts[i].text)
      assert.deepEqual(message.quotes, drafts[i].quotes)
      assert.equal(await next.command('messageImage', { id, imageId: message.images[0].id }, true), drafts[i].images[0].data)
    }
    next.pump()
    assert.equal(next.jobs.size, 0)
    assert.equal(resumed.messages.filter(m => m.role === 'user').length, 1)
    await next.command('session', { id, action: 'archive' })
    await next.command('session', { id, action: 'delete', confirm: id })
    assert.equal(next.db.prepare('SELECT count(*) AS n FROM attachments').get().n, 0)
  } finally {
    next.shutdown()
    next.db.close()
  }
})

test('shutdown keeps unsent follow-ups visible without replaying them on restart', async ctx => {
  const { e, create, restart } = await setup(ctx)
  const t = await create('hold-test')
  await wait(() => !!t.session)
  await e.command('send', { id: t.id, text: 'do not replay', images: [png] })
  e.shutdown()
  await wait(() => !e.jobs.size)
  const next = restart()
  try {
    const resumed = next.task(t.id)
    assert.equal(resumed.phase, 'paused')
    assert.equal(resumed.outbox, undefined)
    assert.equal(resumed.messages.at(-1).role, 'system')
    assert.match(resumed.messages.at(-1).text, /未发送.*do not replay/)
    assert.equal(next.db.prepare('SELECT count(*) AS n FROM attachments').get().n, 0)
    next.pump()
    assert.equal(next.jobs.size, 0)
  } finally {
    next.shutdown()
    next.db.close()
  }
})

test('adapters without steering run follow-ups serially without replacing active attachments', async ctx => {
  const { e } = await setup(ctx)
  const gate = Promise.withResolvers()
  const calls = []
  e.connect = async t => ({ send: async (text, images) => {
    calls.push([text, images])
    if (text === 'first') await gate.promise
    t.messages.push({ role: 'agent', text: 'done ' + text })
  } })
  const id = await e.command('chat', { agent: 'codex', text: 'first', images: [png] })
  const t = e.task(id)
  await wait(() => calls.length)
  const original = t.pendingImages
  await e.command('send', { id, text: 'second', images: [screenshot] })
  await e.command('send', { id, text: 'third' })
  assert.equal(t.pendingImages, original)
  assert.equal(t.phase, 'running')
  assert.equal(calls.length, 1)
  assert.deepEqual(t.outbox.map(m => m.text), ['second', 'third'])
  const queuedTimes = t.outbox.map(m => m.sentAt)
  assert.ok(queuedTimes.every(Number.isFinite))
  gate.resolve()
  await wait(() => !e.jobs.size)
  assert.deepEqual(calls, [['first', [png.data]], ['second', [screenshot.data]], ['third', []]])
  assert.deepEqual(t.messages.map(m => m.text), ['first', 'done first', 'second', 'done second', 'third', 'done third'])
  assert.deepEqual([t.messages[2].sentAt, t.messages[4].sentAt], queuedTimes)
  assert.equal(e.db.prepare('SELECT count(*) AS n FROM attachments').get().n, 2)
})

for (const action of ['stop', 'archive']) test(action + ' interrupts the active prompt and cancels queued messages', async ctx => {
  const { e, create } = await setup(ctx)
  const completed = []
  e.onComplete = task => completed.push(task.id)
  const t = await create('hold-test')
  await wait(() => !!t.session)
  const link = e.links.get(t.id)
  await e.command('send', { id: t.id, text: 'queued' })
  await e.command(action === 'stop' ? 'stop' : 'session', { id: t.id, action }, true)
  assert.equal(link.closed, true)
  assert.equal(e.links.has(t.id), false)
  await wait(() => !e.jobs.has(t.id))
  assert.equal(t.phase, 'paused')
  assert.equal(t.messages[0].turn.interrupted, true)
  assert.ok(t.messages[0].turn.finished)
  assert.equal(t.outbox, undefined)
  assert.ok(t.messages.some(m => m.text === '未发送 · queued'))
  assert.deepEqual(completed, [])
  await assert.rejects(e.command('stop', { id: t.id }, true))
  if (action === 'archive') {
    assert.equal(t.archived, true)
    await assert.rejects(e.command('send', { id: t.id, text: 'late' }), /恢复/)
    await e.command('session', { id: t.id, action: 'restore' })
    assert.equal(t.phase, 'paused')
    assert.equal(e.jobs.size, 0)
  }
  await e.command('send', { id: t.id, text: 'verify-load' })
  await wait(() => t.phase === 'review')
  assert.deepEqual(completed, [t.id])
})

for (const action of ['stop', 'archive', 'remove']) test(action + ' on a team cancels pending questions and queued dependencies', async ctx => {
  const { e, create } = await setup(ctx)
  const lead = await create('build', true, true)
  await wait(() => lead.phase === 'plan')
  lead.steps[0].brief = 'question-test'
  lead.steps[1].after = 1
  await e.command('launch', { id: lead.id })
  const [second, first] = e.state.tasks
  await wait(() => first.phase === 'waiting')
  assert.equal(second.phase, 'queued')
  if (action === 'remove') await e.command('manageProject', { id: lead.project, action })
  else await e.command(action === 'stop' ? 'stop' : 'session', { id: lead.id, action }, true)
  await wait(() => !e.jobs.size)
  assert.deepEqual(first.questions, [])
  assert.ok([lead, first, second].every(t => t.phase === 'paused'))
  for (const task of [lead, first, second]) assert.equal(!!task.archived, action !== 'stop')
  assert.equal(e.links.size, 0)
})
