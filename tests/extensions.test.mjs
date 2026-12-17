import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { extensions } from '../build/extensions.js'

function project(t) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'abf-extensions-')))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return { path }
}

test('project skill edits require explicit approval and a current file version', (t) => {
  const p = project(t)
  const path = '.agents/skills/review/SKILL.md'
  const save = { action: 'save', version: '', path, text: '# Review' }
  assert.throws(() => extensions(p, save), /确认/)
  extensions(p, { ...save, confirmed: true })
  assert.deepEqual(extensions(p, { action: 'list' }).skills, [path])
  const { version } = extensions(p, { action: 'read', path })
  writeFileSync(join(p.path, path), 'new content')
  assert.throws(() => extensions(p, { ...save, confirmed: true, version }), /变更/)
  assert.equal(readFileSync(join(p.path, path), 'utf8'), 'new content')
})

test('MCP configuration listing exposes names only, restricts unrelated edits and rejects malformed files', (t) => {
  const p = project(t)
  const save = { action: 'save', confirmed: true, version: '', path: '.mcp.json' }
  assert.throws(() => extensions(p, { ...save, text: '{' }), /JSON/)
  extensions(p, { ...save, text: '{"mcpServers":{"demo":{"command":"placeholder"}}}' })
  const toml = { ...save, path: '.codex/config.toml', text: '[mcp_servers.local]\ncommand="placeholder"' }
  extensions(p, toml)
  const result = extensions(p, { action: 'list' })
  assert.deepEqual(result.mcp.map((m) => m.names), [['demo'], ['local']])
  assert.ok(!JSON.stringify(result).includes('placeholder'))
  const { version } = extensions(p, { action: 'read', path: toml.path })
  assert.throws(() => extensions(p, { ...toml, version, text: 'model="changed"' }), /仅允许/)
  extensions(p, { ...toml, version, text: '[mcp_servers]' })
  assert.equal(readFileSync(join(p.path, toml.path), 'utf8'), '[mcp_servers]')
})

test('extension manager rejects traversal and linked files or directories', (t) => {
  const p = project(t)
  const outside = project(t)
  symlinkSync(outside.path, join(p.path, '.claude'))
  symlinkSync(outside.path, join(p.path, '.mcp.json'))
  for (const path of ['.claude/skills/sample/SKILL.md', '.mcp.json', '.agents/skills/../SKILL.md', '../.mcp.json'])
    assert.throws(() => extensions(p, { action: 'read', path }))
})
