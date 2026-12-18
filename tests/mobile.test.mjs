import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mobile, closeMobile } from '../build/mobile.js'

function fixture(t) {
  t.after(closeMobile)
  const task = {
    id: 'one', phase: 'review', title: 'Task', project: 'a',
    messages: [{ role: 'tool', text: 'tool detail' }, { role: 'user', text: 'hello' }],
    approvals: [{ id: 'q', title: 'request', detail: 'detail', choices: [{ id: 'once', name: 'Once' }] }],
  }
  const calls = []
  const engine = {
    state: { tasks: [task, { ...task, id: 'two', title: 'unshared' }] },
    async command(op, data) { calls.push([op, data]) },
  }
  return { engine, calls, task }
}
function invoke(info, data) {
  return fetch(info.url + (data ? '/action' : '/task'), {
    headers: { Authorization: 'Bearer ' + info.key, 'Content-Type': 'application/json' },
    method: data ? 'POST' : 'GET',
    body: data && JSON.stringify(data),
  })
}

test('mobile starts disabled, shares only selected task, revokes on stop', async (t) => {
  const { engine, calls } = fixture(t)
  assert.equal((await mobile(engine, {})).enabled, false)
  const info = await mobile(engine, { action: 'start', id: 'one' })
  assert.equal(new URL(info.url).hostname, '127.0.0.1')
  assert.equal((await fetch(info.url + '/task')).status, 401)
  const data = await (await invoke(info)).json()
  assert.deepEqual(data.messages, [{ role: 'user', text: 'hello' }])
  assert.deepEqual(data.approvals, [])
  assert.equal(data.title, 'Task')
  assert.equal((await invoke(info, { action: 'reply', text: 'hi' })).status, 403)
  assert.deepEqual(calls, [])
  await mobile(engine, { action: 'stop' })
  await assert.rejects(fetch(info.url))
  const next = await mobile(engine, { action: 'start', id: 'one' })
  assert.notEqual(next.key, info.key)
})

test('mobile grants are separate, scope task ID, reject stale requests and archived chats', async (t) => {
  const { engine, calls, task } = fixture(t)
  const info = await mobile(engine, { action: 'start', id: 'one', reply: true })
  assert.equal((await invoke(info, { action: 'reply', id: 'two', text: 'hi' })).status, 204)
  assert.deepEqual(calls, [['send', { id: 'one', text: 'hi' }]])
  task.folded = true
  assert.equal((await invoke(info, { action: 'reply', text: 'blocked' })).status, 410)
  assert.equal(calls.length, 1)
  task.folded = false
  task.phase = 'waiting'
  const accept = { action: 'approve', key: 'q', choice: 'once' }
  assert.equal((await invoke(info, accept)).status, 403)
  closeMobile()
  const next = await mobile(engine, { action: 'start', id: 'one', approve: true })
  assert.equal((await invoke(next, accept)).status, 204)
  assert.deepEqual(calls[1], ['permission', { id: 'one', key: 'q', choice: 'once' }])
  task.approvals = []
  assert.equal((await invoke(next, accept)).status, 403)
  task.archived = true
  assert.equal((await invoke(next)).status, 410)
})

test('mobile access expires even when the timer has not fired after sleep', async (t) => {
  const { engine } = fixture(t)
  const info = await mobile(engine, { action: 'start', id: 'one' })
  t.mock.method(Date, 'now', () => info.expires + 1)
  assert.equal((await invoke(info)).status, 401)
  assert.equal((await mobile(engine, {})).enabled, false)
})

test('tool approval and reply grants do not expose ACP forms or accept form answers', async t => {
  const { engine, task, calls } = fixture(t)
  task.phase = 'waiting'
  task.approvals.push({ id: 'f', title: 'form title', detail: 'private question', fields: [], choices: [] })
  const share = await mobile(engine, { action: 'start', id: 'one', approve: true, reply: true })
  const data = await (await invoke(share)).json()
  assert.equal(data.approvals.length, 1)
  assert.ok(!JSON.stringify(data).includes('private question'))
  assert.equal(data.question, undefined)
  assert.equal(data.phase, '请在 Mac 回答问题')
  assert.equal((await invoke(share, { action: 'answer', key: 'f', answer: { action: 'accept', content: {} } })).status, 403)
  assert.equal((await invoke(share, { action: 'answer', key: 'f', content: {} })).status, 403)
  assert.deepEqual(calls, [])
})

test('mobile answers require their own grant, revalidate the pending form and never grant permissions', async t => {
  const { engine, task, calls } = fixture(t)
  task.phase = 'waiting'
  const fields = [{ key: 'note', title: '备注', required: true, kind: 'string', max: 10000 },
    { key: 'size', title: '尺寸', required: true, kind: 'integer', min: 1, max: 10 }]
  task.approvals.push({ id: 'f', title: 'form', detail: 'question', fields, choices: [], internal: 'hidden' },
    { id: 'next', fields: [], title: 'later', choices: [] })
  const share = await mobile(engine, { action: 'start', id: task.id, answer: true })
  const data = await (await invoke(share)).json()
  assert.equal(data.phase, '待回答')
  assert.deepEqual(data.question, { id: 'f', title: 'form', detail: 'question', fields })
  assert.deepEqual(data.approvals, [])
  assert.equal(data.reply, false)
  assert.equal((await invoke(share, { action: 'approve', key: 'q', choice: 'once' })).status, 403)
  const respond = (content, key = 'f', action = 'accept') => invoke(share, {
    action: 'answer', key, id: 'two', answer: { action, content },
  })
  const valid = { note: '核对'.repeat(4000), size: 3 }
  for (const key of ['q', 'next', 'expired']) assert.equal((await respond(valid, key)).status, 403)
  const rejected = await respond({ size: 11, note: 'example' })
  assert.equal(rejected.status, 422)
  assert.match((await rejected.json()).error, /尺寸/)
  for (const bad of [{}, null, { ...valid, unexpected: true }]) assert.equal((await respond(bad)).status, 422)
  assert.equal((await respond({ note: '字'.repeat(40000) })).status, 413)
  assert.deepEqual(calls, [])
  engine.command = async (op, d) => {
    calls.push([op, d])
    task.approvals = task.approvals.filter(q => q.id !== d.key)
  }
  const race = await Promise.all([respond(valid), respond(valid)])
  assert.deepEqual(race.map(r => r.status).sort(), [204, 403])
  assert.deepEqual(calls, [['answer', { id: 'one', key: 'f', action: 'accept', content: valid }]])
  assert.equal((await (await invoke(share)).json()).question.id, 'next')
  assert.equal((await respond(valid, 'next', 'decline')).status, 204)
  assert.deepEqual(calls[1], ['answer', { id: 'one', key: 'next', action: 'decline' }])
  assert.equal((await (await invoke(share)).json()).question, undefined)
  assert.equal((await respond(valid)).status, 403)
  task.phase = 'review'
  assert.equal((await invoke(share, { action: 'reply', text: 'hello' })).status, 403)
})

test('a phone cannot answer after desktop completion, expiry or a new read-only share', async t => {
  const { engine, task, calls } = fixture(t)
  task.phase = 'waiting'
  task.approvals = [{ id: 'f', fields: [], title: 'private form', choices: [] }]
  const share = await mobile(engine, { action: 'start', id: task.id, answer: true })
  const action = { action: 'answer', key: 'f', answer: { action: 'cancel' } }
  task.phase = 'running'
  assert.equal((await invoke(share, action)).status, 403)
  assert.equal((await (await invoke(share)).json()).question, undefined)
  task.phase = 'waiting'
  task.approvals[0].id = 'other'
  assert.equal((await invoke(share, action)).status, 403)
  t.mock.method(Date, 'now', () => share.expires)
  assert.equal((await invoke(share, action)).status, 401)
  const current = await mobile(engine, { action: 'start', id: task.id })
  assert.equal(current.answer, false)
  assert.equal((await invoke(current, { ...action, key: 'other' })).status, 403)
  assert.deepEqual(calls, [])
})

const tunnel = 'https://test.example.invalid:8443'
function pair(info, origin = tunnel) {
  const code = new URLSearchParams(new URL(info.pairUrl).hash.slice(1)).get('pair')
  return fetch(info.url + '/pair', {
    method: 'POST', headers: { Authorization: 'Bearer ' + code, Origin: origin },
  })
}
function pairCode(engine, url = tunnel) {
  return mobile(engine, { action: 'pair', tunnel: url, id: 'one' })
}

test('mobile issues a single-use pairing URL without the manual key and replaces only the paired phone', async t => {
  const { engine, calls } = fixture(t)
  const share = await mobile(engine, { action: 'start', id: 'one', reply: true })
  for (const invalid of ['http://private', 'https://name@private', 'https://localhost', 'https://127.1',
      tunnel + '?secret', tunnel + '#secret', tunnel + '/foo']) {
    await assert.rejects(pairCode(engine, invalid), /HTTPS/)
  }
  const info = await pairCode(engine)
  assert.equal(new URL(info.pairUrl).origin, tunnel)
  assert.equal(new URL(info.pairUrl).search, '')
  assert.ok(!info.pairUrl.includes(share.key))
  assert.ok(info.pairExpires <= Date.now() + 120000)
  assert.equal((await mobile(engine, {})).pairUrl, undefined)
  assert.equal((await pair(info, 'https://untrusted.invalid')).status, 401)
  const first = await pair(info)
  assert.equal(first.status, 200)
  const phone = { url: share.url, ...(await first.json()) }
  assert.notEqual(phone.key, share.key)
  assert.equal((await pair(info)).status, 401)
  assert.equal((await mobile(engine, {})).paired, true)
  assert.equal((await invoke(phone, { action: 'reply', text: 'a' })).status, 204)
  assert.deepEqual(calls, [['send', { id: 'one', text: 'a' }]])
  const second = await pair(await pairCode(engine))
  const replacement = { url: share.url, ...(await second.json()) }
  assert.equal((await invoke(phone)).status, 401)
  assert.equal((await invoke(replacement)).status, 200)
  const disconnect = await fetch(share.url + '/disconnect', {
    method: 'POST', headers: { Authorization: 'Bearer ' + replacement.key },
  })
  assert.equal(disconnect.status, 204)
  assert.equal((await invoke(replacement)).status, 401)
  assert.equal((await invoke(share)).status, 200)
})

test('mobile cancellation and timeout each invalidate the QR ticket', async t => {
  const { engine } = fixture(t)
  await mobile(engine, { action: 'start', id: 'one' })
  const first = await pairCode(engine)
  await mobile(engine, { action: 'cancelPair', id: 'one' })
  assert.equal((await pair(first)).status, 401)
  const second = await pairCode(engine)
  t.mock.method(Date, 'now', () => second.pairExpires)
  assert.equal((await pair(second)).status, 401)
  assert.equal((await invoke(first)).status, 200)
})

test('mobile diff requires a Git task and opt-in, is bounded, and rechecks access after reading', async t => {
  const { engine, task } = fixture(t)
  const start = diff => mobile(engine, { action: 'start', id: 'one', diff })
  const read = info => fetch(info.url + '/diff', { headers: { Authorization: 'Bearer ' + info.key } })
  const chat = await start(true)
  assert.equal((await read(chat)).status, 403)
  closeMobile()
  Object.assign(task, { cwd: '/sample', branch: 'test' })
  assert.equal((await read(await start(false))).status, 403)
  closeMobile()
  const info = await start(true)
  assert.equal((await (await invoke(info)).json()).diff, true)
  engine.command = async (op, data) => {
    assert.equal(op, 'diff')
    assert.deepEqual(data, { id: 'one' })
    return 'z'.repeat(40001)
  }
  assert.deepEqual(await (await read(info)).json(), { truncated: true, patch: 'z'.repeat(40000) })
  engine.command = async () => { task.archived = true; return 'hidden' }
  assert.equal((await read(info)).status, 410)
})

test('review summaries require a separate grant and exclude patches, raw PR data and unrelated replies', async t => {
  const { engine, task } = fixture(t)
  task.role = 'worker'
  task.pr = { number: 19, state: 'OPEN', ci: 'failed', review: 'APPROVED',
    failures: 'secret failures', checks: 'secret checks', feedback: 'secret feedback', checkedAt: 123 }
  const review = { role: 'reviewer', phase: 'done', project: task.project, origin: task.id,
    messages: [{ role: 'user', text: 'secret patch' }, { role: 'agent', text: 'x'.repeat(2001) }] }
  engine.state.tasks.push(
    { ...review, id: 'manual', updated: 1 },
    { ...review, id: 'auto', updated: 2, autoReviewRun: true, reviewResult: { issues: ['review note'] } },
    ...[{ archived: true }, { origin: 'two' }, { project: 'b' }, { phase: 'running' }, { folded: true }]
      .map((extra, i) => ({ ...review, ...extra, id: 'other' + i, updated: 10 + i,
        reviewResult: { issues: ['secret result'] } })),
  )
  const start = reviews => mobile(engine, { action: 'start', id: task.id, reviews })
  const off = await start(false)
  assert.equal((await (await invoke(off)).json()).summary, undefined)
  closeMobile()
  const info = await start(true)
  const data = await (await invoke(info)).json()
  assert.equal(data.diff, false)
  assert.equal(data.reply, false)
  assert.equal(data.remaining, undefined)
  assert.equal(data.summary.pull.number, 19)
  assert.equal(data.summary.reviews.length, 2)
  assert.equal(data.summary.reviews[0].text, 'review note')
  assert.equal(data.summary.reviews[1].text.length, 2000)
  assert.equal(data.summary.reviews[1].truncated, true)
  assert.ok(!JSON.stringify(data).includes('secret'))
})

test('phone submissions stay in one project, idempotent, capped, paused and independent of reply access', async t => {
  const { Engine } = await import('../build/engine.js')
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'abf-phone-'))
  const e = new Engine(dir, process.cwd(), process.execPath, () => {})
  t.after(() => {
    closeMobile()
    e.shutdown()
    e.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const project = { id: 'p', name: 'example', path: dir, base: '', workflow: {
    setupCommand: 'npm ci', testCommand: 'npm test', codexMode: 'agent-full-access', autoReview: true,
  } }
  e.state.projects.push(project)
  const task = e.create('p', 'claude', 'task', 'original')
  task.phase = 'review'
  const start = requests => mobile(e, { action: 'start', id: task.id, requests })
  const request = (info, text) => invoke(info, { action: 'request', id: 'other', project: 'chat',
    agent: 'claude', workflow: { codexMode: 'agent-full-access' }, text })
  assert.equal((await request(await start(false), 'task')).status, 403)
  closeMobile()
  const info = await start(true)
  for (const bad of [null, ' ', 'x'.repeat(4001)]) assert.equal((await request(info, bad)).status, 403)
  assert.equal((await invoke(info, { action: 'reply', text: 'x' })).status, 403)
  const results = await Promise.all([' mobile draft ', 'mobile draft'].map(text => request(info, text).then(r => r.json())))
  assert.deepEqual(results, [{ seq: 2 }, { seq: 2 }])
  assert.equal(e.state.tasks.length, 2)
  assert.equal(e.jobs.size, 0)
  const pending = e.state.tasks[0]
  assert.equal(pending.mobilePending, true)
  assert.equal(pending.phase, 'paused')
  assert.equal(pending.agent, 'codex')
  assert.equal(pending.project, 'p')
  assert.deepEqual(pending.workflow, { codexMode: 'read-only' })
  assert.equal(pending.pending, 'mobile draft')
  assert.equal(pending.cwd, '')
  assert.ok(e.state.notices.some(n => n.task === pending.id && n.label === '确认手机任务'))
  await assert.rejects(e.command('resume', { id: pending.id }), /Mac/)
  for (let i = 0; i < 4; i++) assert.equal((await request(info, 'more ' + i)).status, 200)
  assert.equal((await request(info, 'overflow')).status, 429)
  assert.equal((await request(info, 'mobile draft')).status, 200)
  const page = await (await invoke(info)).json()
  assert.equal(page.remaining, 0)
  assert.ok(!JSON.stringify(page).includes('mobile draft'))
  project.removed = true
  assert.equal((await request(info, 'removed')).status, 403)
  project.removed = false
  closeMobile()
  await assert.rejects(mobile(e, { action: 'start', id: pending.id, reply: true }))
  e.pump = () => {}
  await e.command('resume', { id: pending.id }, true)
  assert.equal(pending.mobilePending, undefined)
  assert.equal(pending.phase, 'queued')
})
