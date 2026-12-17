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
