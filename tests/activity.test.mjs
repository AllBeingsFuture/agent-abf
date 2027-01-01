import assert from 'node:assert/strict'
import test from 'node:test'
import { AgentActivity, updateToolEdits } from '../build/activity.js'
import { updateToolMessage } from '../build/toolActivity.js'
import { questionForm, validateAnswer } from '../build/questions.js'

test('MCP calls retain the action and text result across separate ACP updates', () => {
  const message = { text: '' }
  updateToolMessage(message, { kind: 'execute', title: 'context-mode: ctx_execute', status: 'in_progress',
    rawInput: { server: 'context-mode', tool: 'ctx_execute', arguments: {
      language: 'shell', code: 'rg -n toolGroup src\nls -la', token: 'do-not-store', env: { SECRET: 'hidden' },
    } } })
  updateToolMessage(message, { _meta: { mcp_output_delta: { data: 'working' } } })
  assert.equal(message.toolProgress, 'working')
  assert.equal(message.output, undefined)
  updateToolMessage(message, { rawOutput: { result: { content: [
    { type: 'text', text: 'first' }, { type: 'image', data: 'binary' }, { type: 'text', text: 'last' },
  ] }, error: null } })
  updateToolMessage(message, { status: 'completed' })
  assert.deepEqual(message, { text: 'context-mode: ctx_execute · 完成', toolKind: 'mcp',
    toolArgs: { language: 'shell', code: 'rg -n toolGroup src\nls -la' }, output: 'first\nlast' })
  updateToolMessage(message, { status: 'failed', rawOutput: { error: { message: 'tool timed out' } } })
  assert.equal(message.output, 'tool timed out')
  assert.match(message.text, / · 失败$/)
})

test('tool descriptions and progress disappear on silent completion or failure', () => {
  for (const status of ['completed', 'failed']) {
    const bash = { text: '' }
    updateToolMessage(bash, { title: 'true', kind: 'execute', status: 'pending',
      content: [{ type: 'content', content: { type: 'text', text: 'Check workspace' } }] })
    assert.equal(bash.toolProgress, 'Check workspace')
    updateToolMessage(bash, { status: 'in_progress' })
    updateToolMessage(bash, { content: [{ type: 'content', content: { type: 'text', text: 'Running checks' } }] })
    assert.equal(bash.toolProgress, 'Running checks')
    updateToolMessage(bash, { status, rawOutput: '' })
    assert.equal(bash.toolProgress, undefined)
    assert.equal(bash.output, undefined)
    const mcp = { text: '' }
    updateToolMessage(mcp, { name: 'mcp__demo__run', status: 'in_progress',
      _meta: { mcp_output_delta: { data: 'still working' } } })
    updateToolMessage(mcp, { status, rawOutput: { result: { content: [] } } })
    assert.equal(mcp.toolProgress, undefined)
    assert.equal(mcp.output, undefined)
  }
})

test('terminal deltas mask sensitive spans at every split before publishing or saving', () => {
  const sample = 'sk-' + 'demo00000000' + 'SYNTHETIC_TAIL'
  for (let i = 1; i < sample.length; i++) {
    const message = { text: '' }
    const append = data => updateToolMessage(message, { _meta: { terminal_output_delta: { data } } })
    append('start\r\n' + sample.slice(0, i))
    assert.equal(message.output, 'start\n')
    assert.doesNotMatch(JSON.stringify(message), /demo000|SYNTHETIC/)
    append(sample.slice(i))
    updateToolMessage(message, { status: 'completed' })
    assert.equal(message.output, 'start\n***')
  }
  const key = { text: '' }
  for (const data of ['-----BEGIN PRIVATE KEY-----\n', 'dummy-line\n', '-----END PRIVATE KEY-----\nOK\n']) {
    updateToolMessage(key, { _meta: { terminal_output_delta: { data } } })
    assert.doesNotMatch(JSON.stringify(key), /dummy-line/)
  }
  assert.match(key.output, /OK\n$/)
})

test('JSON redaction keeps adjacent values and valid syntax in both output formats', () => {
  const object = { nested: [{ token: 'demo', count: 3, reason: 'missing file' }] }
  for (const result of [{ structuredContent: object }, { content: [{ type: 'text', text: JSON.stringify(object) }] }]) {
    const message = { text: '' }
    updateToolMessage(message, { status: 'completed', rawOutput: { result } })
    assert.deepEqual(JSON.parse(message.output), { nested: [{ token: '***', count: 3, reason: 'missing file' }] })
  }
  const log = { text: '' }
  const row = JSON.stringify(object)
  for (const data of ['report\n' + row + '\n' + row.slice(0, 15), row.slice(15) + '\n'])
    updateToolMessage(log, { _meta: { terminal_output_delta: { data } } })
  assert.equal(log.output, 'report\n' + (row.replace('demo', '***') + '\n').repeat(2))
})

test('explicit tool failures override contradictory completion events in either order', () => {
  for (const rawOutput of [{ result: { isError: true } }, { is_error: true },
    { error: { message: 'timeout' } }, { exit_code: 2 }]) {
    for (const order of [[{ rawOutput }, { status: 'completed' }], [{ status: 'completed' }, { rawOutput }]]) {
      const message = { text: '' }
      updateToolMessage(message, { title: 'test', kind: 'execute', status: 'in_progress' })
      for (const event of order) updateToolMessage(message, event)
      assert.equal(message.text, 'test · 失败')
    }
  }
  const search = { text: '' }
  updateToolMessage(search, { title: 'Search', kind: 'search', status: 'completed', rawOutput: { exit_code: 1 } })
  assert.equal(search.text, 'Search · 完成')
})

test('terminal deltas keep the error tail, exit code and cwd without duplicating final snapshots', () => {
  const message = { text: '' }
  updateToolMessage(message, { title: 'npm run build', kind: 'execute', status: 'in_progress',
    rawInput: { cwd: '/repo', env: { PRIVATE: 'hidden' } } })
  const append = data => updateToolMessage(message, { _meta: { terminal_output_delta: { data } } })
  append('\x1b[32mstart\x1b[0m\r\n')
  append('x'.repeat(20000))
  append('\ncompile failed')
  updateToolMessage(message, { status: 'failed', _meta: { terminal_exit: { exit_code: 2 } } })
  assert.equal(message.toolCwd, '/repo')
  assert.equal(message.exitCode, 2)
  assert.ok(message.output.length <= 8192)
  assert.match(message.output, /^start\n.*已截断.*compile failed$/s)
  updateToolMessage(message, { content: [{ type: 'content', content: { type: 'text', text: 'final error' } }] })
  assert.equal(message.output, 'final error')
  assert.equal(message.text, 'npm run build · 失败')
  assert.doesNotMatch(JSON.stringify(message), /hidden/)
})

test('generic command titles reveal the requested command and keep the working directory', () => {
  const message = { text: '' }
  updateToolMessage(message, { title: 'Terminal', kind: 'execute', status: 'pending' })
  updateToolMessage(message, { rawInput: { command: 'git status --short' },
    _meta: { terminal_info: { cwd: '/workspace' } } })
  updateToolMessage(message, { status: 'completed', rawOutput: { exit_code: 0 } })
  assert.equal(message.text, 'git status --short · 完成')
  assert.equal(message.toolCwd, '/workspace')
  assert.equal(message.exitCode, 0)
  const search = { text: '' }
  updateToolMessage(search, { title: 'Search', kind: 'search', rawInput: { path: 'src', pattern: 'toolGroup' } })
  assert.deepEqual(search.toolArgs, { path: 'src', pattern: 'toolGroup' })
})

test('direct MCP inputs and command logs exclude common secrets and edit bodies', () => {
  const tool = { text: '' }
  updateToolMessage(tool, { title: 'context-mode: ctx_search', name: 'mcp__context-mode__ctx_search', kind: 'other',
    rawInput: { queries: ['first', 'second'], password: 'secret-input' },
    rawOutput: { result: { structuredContent: { count: 3, api_key: 'secret-output' } } } })
  assert.deepEqual(tool.toolArgs, { queries: 'first\nsecond' })
  assert.match(tool.output, /count.*3/)
  assert.doesNotMatch(JSON.stringify(tool), /secret-input|secret-output/)
  const command = { text: '' }
  updateToolMessage(command, { kind: 'execute', title: 'run --token secret-arg', rawOutput: { exit_code: 0 },
    _meta: { terminal_output_delta: { data: 'Authorization: Bearer secret-value\nOK' } } })
  assert.equal(command.exitCode, 0)
  assert.doesNotMatch(JSON.stringify(command), /secret-arg|secret-value/)
  const edit = { text: '' }
  updateToolMessage(edit, { kind: 'edit', rawInput: { code: 'source' }, rawOutput: { output: 'source' } })
  assert.doesNotMatch(JSON.stringify(edit), /source/)
})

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
