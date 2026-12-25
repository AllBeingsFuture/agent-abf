import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { extensions } from '../build/extensions.js'
import { Engine } from '../build/engine.js'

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

function userHome(t) {
  const home = project(t).path
  for (const key of ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) {
    const original = process.env[key]
    t.after(() => {
      if (original == null) delete process.env[key]
      else process.env[key] = original
    })
  }
  process.env.HOME = home
  if (process.platform === 'win32') process.env.USERPROFILE = home
  delete process.env.CODEX_HOME
  delete process.env.CLAUDE_CONFIG_DIR
  assert.equal(homedir(), home)
  return home
}

const globalConfig = d => extensions(undefined, { scope: 'global', ...d })
const saveGlobal = (path, text, version = '') => globalConfig({ action: 'save', path, text, version, confirmed: true })

test('desktop settings manage global skills without projects and isolate matching project skills', async t => {
  const home = userHome(t)
  let e
  t.after(() => { e?.shutdown(); e?.db.close() })
  const dir = project(t).path
  e = new Engine(dir, dir, process.execPath, () => {})
  const path = '.agents/skills/review/SKILL.md'
  const save = { action: 'save', scope: 'global', version: '', path, text: 'global', confirmed: true }
  await assert.rejects(e.command('extensions', save), /应用设置/)
  await assert.rejects(e.command('extensions', { ...save, confirmed: false }, true), /确认/)
  await e.command('extensions', save, true)
  const id = 'test-project'
  e.state.projects.push({ id, path: dir, name: 'Test', base: '' })
  const local = { ...save, scope: 'project', project: id, text: 'local' }
  await e.command('extensions', local, true)
  assert.equal(readFileSync(join(home, path), 'utf8'), 'global')
  assert.equal(readFileSync(join(dir, path), 'utf8'), 'local')
  assert.deepEqual(globalConfig({ action: 'list' }).skills, [path])
  await assert.rejects(e.command('extensions', { ...save, project: id }, true), /配置范围/)
  await assert.rejects(e.command('extensions', { ...local, scope: 'other' }, true), /配置范围/)
})

test('Claude user MCP editing exposes only top-level services and preserves private and per-project data', t => {
  const home = userHome(t)
  const path = '.claude.json'
  const file = join(home, path)
  const other = '"account": "private", "projects": {"dir":{"mcpServers":{"local":{}}}}'
  writeFileSync(file, '{' + other + ', "mcpServers":{"one":{"command":"demo"}}}')
  const list = globalConfig({ action: 'list' })
  assert.deepEqual(list.mcp[0].names, ['one'])
  assert.doesNotMatch(JSON.stringify(list), /private|demo|local/)
  const { text, version } = globalConfig({ action: 'read', path })
  assert.deepEqual(JSON.parse(text), { mcpServers: { one: { command: 'demo' } } })
  assert.throws(() => saveGlobal(path, '{"account":"changed"}', version), /仅允许/)
  saveGlobal(path, '{"mcpServers":{"two":{}}}', version)
  assert.ok(readFileSync(file, 'utf8').includes(other))
  assert.deepEqual(globalConfig({ action: 'list' }).mcp[0].names, ['two'])
  assert.throws(() => saveGlobal(path, text, version), /变更/)
})

test('Codex user MCP edits preserve comments, unrelated tables and multiline TOML values', t => {
  const home = userHome(t)
  const path = '.codex/config.toml'
  const file = join(home, path)
  mkdirSync(join(home, '.codex'))
  const prefix = '# personal preferences\nmodel = "private"\nnote = """\n[mcp_servers.fake]\n"""\n'
  const profile = '[profiles.test]\nmodel = "other" # keep\n'
  writeFileSync(file, prefix + '["mcp_servers".one]\ncommand="demo"\n' + profile + '[mcp_servers.two]\nurl="test"\n')
  const { text, version } = globalConfig({ action: 'read', path })
  assert.doesNotMatch(text, /private|fake|profiles|other/)
  assert.match(text, /one/)
  assert.match(text, /two/)
  assert.throws(() => saveGlobal(path, 'model = "new"', version), /仅允许/)
  assert.throws(() => saveGlobal(path, '[broken', version), /TOML/)
  saveGlobal(path, 'mcp_servers.new.command = "tool"', version)
  assert.equal(readFileSync(file, 'utf8'), prefix + 'mcp_servers.new.command = "tool"\n' + profile)
  assert.deepEqual(globalConfig({ action: 'list' }).mcp[1].names, ['new'])
  const next = globalConfig({ action: 'read', path })
  assert.equal(next.text.trim(), 'mcp_servers.new.command = "tool"')
  saveGlobal(path, '[mcp_servers]', next.version)
  assert.deepEqual(globalConfig({ action: 'list' }).mcp[1].names, [])
})

test('user configuration follows Agent directories and refuses links or out-of-scope paths', t => {
  const home = userHome(t)
  process.env.CODEX_HOME = join(home, 'custom-codex')
  process.env.CLAUDE_CONFIG_DIR = join(home, 'custom-claude')
  saveGlobal('.codex/config.toml', '[mcp_servers.demo]\ncommand="tool"')
  saveGlobal('.claude.json', '{"mcpServers":{"remote":{}}}')
  saveGlobal('.claude/skills/test/SKILL.md', 'claude')
  assert.equal(readFileSync(join(home, 'custom-claude/skills/test/SKILL.md'), 'utf8'), 'claude')
  assert.ok(readFileSync(join(home, 'custom-claude/.claude.json'), 'utf8').includes('remote'))
  assert.ok(readFileSync(join(home, 'custom-codex/config.toml'), 'utf8').includes('demo'))
  const outside = project(t)
  symlinkSync(outside.path, join(home, '.agents'))
  symlinkSync(join(home, '.claude.json'), join(process.env.CODEX_HOME, 'skills'))
  for (const path of ['.mcp.json', '../.claude.json', '.codex/auth.json', '.agents/skills/test/SKILL.md', '.codex/skills/test/SKILL.md'])
    assert.throws(() => globalConfig({ action: 'read', path }))
  assert.throws(() => extensions({ path: home }, { action: 'list' }), /具体项目/)
  assert.throws(() => extensions(outside, { action: 'read', path: '.claude.json' }), /不支持/)
})
