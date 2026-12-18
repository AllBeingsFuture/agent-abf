import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentActivity } from '../build/activity.js'
import { questionForm, validateAnswer } from '../build/questions.js'

test('plan replacement and removal address the original plan; notices and suggestions never become messages', () => {
  const task = { messages: [] }, events = new AgentActivity(task)
  const send = (sessionUpdate, data) => events.update({ sessionUpdate, ...data })
  const plan = (planId, content) => send('plan_update', { plan: { type: 'markdown', planId, content } })
  plan('one', 'first')
  plan('two', 'second')
  plan('one', 'replacement')
  send('plan_removed', { planId: 'two' })
  assert.deepEqual(task.plans, [{ id: 'one', text: 'replacement' }])
  send('plan_update', { plan: { type: 'items', planId: 'one', entries: [{ content: 'test', status: 'pending', priority: 'low' }] } })
  assert.equal(task.plans[0].entries[0].content, 'test')
  for (let i = 0; i < 6; i++) send('notice', { title: String(i), severity: 'warning' })
  assert.equal(task.agentNotices.length, 4)
  const text = { type: 'text', text: 'ready' }
  send('prompt_suggestions_update', { suggestions: [[text], [text], [text, { type: 'image' }],
    [{ type: 'resource_link', name: 'example', uri: 'file:///unread' }]].map(prompt => ({ prompt })) })
  assert.deepEqual(task.suggestions, ['ready', 'example (file:///unread)'])
  send('prompt_suggestions_update', { suggestions: [] })
  assert.deepEqual(task.suggestions, [])
  assert.deepEqual(task.messages, [])
})

test('interleaved compactions are updated in place with patch, clear and bound semantics', () => {
  const task = { messages: [] }, activity = new AgentActivity(task)
  const chunk = (compactionId, text) => activity.update({ sessionUpdate: 'compaction_summary_chunk', compactionId, content: { type: 'text', text } })
  const update = patch => activity.update({ sessionUpdate: 'compaction_update', compactionId: 'a', ...patch })
  chunk('a', 'first'); chunk('b', 'other'); chunk('a', ' second')
  update({ status: 'failed', error: 'retry' })
  assert.equal(task.messages[0].compact.summary, 'first second')
  assert.equal(task.messages[0].compact.error, 'retry')
  update({ status: 'completed', summary: [{ type: 'text', text: 'fixed' }], error: null })
  assert.equal(task.messages.length, 2)
  assert.deepEqual(task.messages[0].compact, { summary: 'fixed', error: undefined })
  assert.equal(task.messages[0].text, '上下文已压缩')
  assert.equal(task.messages[1].compact.summary, 'other')
  chunk('a', 'y'.repeat(20000))
  assert.equal(task.messages[0].compact.summary.length, 16000)
  update({ status: 'completed', summary: null })
  assert.equal(task.messages[0].compact.summary, '')
  assert.ok(task.messages.every(m => m.role === 'system'))
})

test('form schema excludes external redirects, secret prompts, custom patterns and unsupported types', () => {
  const form = properties => questionForm({ mode: 'form', message: 'test', requestedSchema: { properties } })
  assert.throws(() => questionForm({ mode: 'url', url: 'https://example.invalid' }))
  for (const value of [{ type: 'new' }, { type: 'string', pattern: 'x' }, { type: 'string', enum: ['a', 'a'] },
    { type: 'array', items: { enum: [] } }, { type: 'string', _meta: { codex: { isSecret: true } } }])
    assert.throws(() => form({ a: value }))
  assert.throws(() => form({ apiKey: { type: 'string' } }))
  assert.throws(() => form({ ['__proto__']: { type: 'boolean' } }))
  const { fields } = form({ a: { type: 'string', format: 'date' }, b: { type: 'array', items: {
    anyOf: [{ const: 'opt1', title: 'First' }],
  } } })
  assert.throws(() => validateAnswer(fields, 'accept', { a: '2026-02-30' }))
  assert.throws(() => validateAnswer(fields, 'accept', { b: ['First'] }))
  assert.deepEqual(validateAnswer(fields, 'accept', { a: '2026-02-28', b: ['opt1'] }).content,
    { a: '2026-02-28', b: ['opt1'] })
})
