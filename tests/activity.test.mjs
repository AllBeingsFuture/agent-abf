import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentActivity, updateToolEdits } from '../build/activity.js'
import { questionForm, validateAnswer } from '../build/questions.js'

test('edit rows count changed lines per path without retaining source text', () => {
  const message = {}
  const diff = (path, oldText, newText) => ({ type: 'diff', path, oldText, newText })
  updateToolEdits(message, { content: [
    diff('src/a.ts', 'same\nold\n', 'same\nnew\n'),
    diff('src/a.ts', 'context\n', 'extra\ncontext\n'),
    diff('desktop/a.ts', null, 'created'),
  ] })
  updateToolEdits(message, { locations: [{ path: 'src/a.ts' }, { path: 'desktop/a.ts' }] })
  updateToolEdits(message, { status: 'completed' })
  assert.deepEqual(message.toolEdits, [
    { path: 'src/a.ts', stats: { added: 2, removed: 1 } },
    { path: 'desktop/a.ts', stats: { added: 1, removed: 0 } },
  ])
  updateToolEdits(message, { content: [diff('large', null, 'x'.repeat(300000))] })
  assert.deepEqual(message.toolEdits, [{ path: 'large', stats: undefined }])
})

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

test('only the Claude auto mode migration warning is suppressed', () => {
  const task = { agent: 'claude', messages: [] }, events = new AgentActivity(task)
  const notice = { sessionUpdate: 'notice', severity: 'warning', title: 'Claude reported a warning',
    description: 'Starting February 16, 2027, auto mode will require server-side safety checks, and CLAUDE_CODE_AUTO_MODE_SERVER=0 will stop working.' }
  assert.equal(events.update(notice), true)
  assert.equal(task.agentNotices, undefined)
  events.update({ ...notice, description: 'Auto mode safety check failed' })
  events.update({ ...notice, severity: 'error' })
  task.agent = 'codex'
  events.update(notice)
  assert.deepEqual(task.agentNotices.map(n => n.severity), ['warning', 'error', 'warning'])
})

test('Codex hides context-mode retry instructions but keeps hook failures and policy blocks', () => {
  const task = { agent: 'codex', messages: [] }, events = new AgentActivity(task)
  const notice = { sessionUpdate: 'notice', severity: 'warning', title: 'PreToolUse hook blocked the tool call',
    description: 'context-mode: This curl/wget call sends its body into the conversation.\n' +
      'Run it here instead; the full output is indexed and only the part that matches your intent comes back.\n' +
      'Tool: mcp__context_mode__ctx_execute' }
  assert.equal(events.update(notice), true)
  events.update({ ...notice, description: 'context-mode: This build command sends its body into the conversation.' })
  assert.equal(task.agentNotices, undefined)
  assert.deepEqual(task.messages, [])

  const visible = [
    { ...notice, description: 'context-mode: the hook failed (policy). Fix: run ctx_doctor.' },
    { ...notice, description: 'Blocked by security policy: matches deny pattern' },
    { ...notice, severity: 'error' },
    { ...notice, title: 'PreToolUse hook stopped the turn' },
  ]
  for (const update of visible) events.update(update)
  assert.deepEqual(task.agentNotices, visible.map(({ title, description, severity }) => ({ title, description, severity })))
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
