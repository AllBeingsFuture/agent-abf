import assert from 'node:assert/strict'
import test from 'node:test'
import { commandActions, inputActions, mcpAction } from '../build/toolActions.js'
import { updateToolMessage } from '../build/toolActivity.js'

test('command descriptions distinguish reading ranges, editing in place and writing a file', () => {
  assert.deepEqual(commandActions("sed -n '450,493p;1251,1299p' desktop/engine.ts; sed -n '1p' tests/fake.mjs"), ['read'])
  assert.deepEqual(commandActions("sed -i '' 's/foo/bar/' file.txt"), ['edit'])
  assert.deepEqual(commandActions('sed --in-place=bak s/a/b/ file'), ['edit'])
  assert.deepEqual(commandActions('cat source > out 2>/dev/null'), ['write'])
  assert.deepEqual(commandActions("cat > out <<'EOF'\ncurl https://example.org\nEOF"), ['write'])
  assert.deepEqual(commandActions('rg "curl; sed -i" . | head -n 10'), ['search'])
})

test('commands are identified by executable and arguments, not by a keyword in the text', () => {
  assert.deepEqual(commandActions('env A="hello world" /usr/bin/curl -I https://example.org'), ['curl'])
  assert.deepEqual(commandActions('curl --version'), ['version'])
  assert.deepEqual(commandActions('curl --help'), ['help'])
  assert.deepEqual(commandActions('git status --short # example; rm x'), ['status'])
  assert.deepEqual(commandActions('true || rm file'), [])
  assert.deepEqual(commandActions('false && rm file; true'), [])
  assert.deepEqual(commandActions('cd repo && ./node_modules/.bin/tsc -p tsconfig.desktop.json && node --test tests/x.mjs'), ['check', 'test'])
  assert.deepEqual(commandActions('other-tool "curl"'), [])
})

test('old MCP titles are recognizable without access to their inputs', () => {
  assert.equal(mcpAction('context-mode: ctx_execute'), 'script')
  assert.equal(mcpAction('live_compact: live_compact_context'), 'context')
  assert.equal(mcpAction('abf_team: list_agents'), 'agents')
  assert.equal(mcpAction('other-server: some_tool'), 'mcp')
  assert.equal(mcpAction('curl https://example.org'), undefined)
})

test('derive actions from the existing Codex and Claude display arguments and fall back on incomplete scripts', () => {
  const args = { language: 'shell', code: 'curl -I https://example.org' }
  const title = 'context-mode: ctx_execute'
  for (const rawInput of [{ server: 'context-mode', tool: 'ctx_execute', arguments: args }, args]) {
    const message = { role: 'tool', text: '' }
    updateToolMessage(message, { title, name: 'mcp__context-mode__ctx_execute', rawInput })
    updateToolMessage(message, { status: 'completed' })
    assert.equal(message.toolKind, 'mcp')
    assert.deepEqual(inputActions(title, message.toolArgs), ['curl'])
  }
  assert.equal(inputActions(title, { ...args, code: 'cat a\n…（中间内容已截断）…\nrm b' }), undefined)
  assert.equal(inputActions(title, { ...args, language: 'javascript' }), undefined)
  assert.equal(inputActions(title, undefined), undefined)
  assert.equal(inputActions('other-server: some_tool', args), undefined)
  assert.deepEqual(inputActions('live_compact: live_compact_context', { action: 'find', query: 'text' }), ['contextSearch'])
})
