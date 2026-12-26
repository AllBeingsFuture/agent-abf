import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { executable, writeCli } from './cli-fixture.mjs'
import { cliPath, codexPreferences, discover, macPath, unixSearchPath } from '../build/discovery.js'

function fixture(ctx) {
  const home = mkdtempSync(join(tmpdir(), 'relay cli-'))
  ctx.after(() => rmSync(home, { recursive: true, force: true }))
  const file = (part, content, mode = 0o755) => {
    const path = join(home, part)
    mkdirSync(dirname(path), { recursive: true })
    if (content.startsWith('#!')) return writeCli(path, content, { mode })
    writeFileSync(path, content, { mode })
    return path
  }
  return { home, file }
}

test('Codex worker limits distinguish the V2 thread count from the agents worker count', ctx => {
  const { home, file } = fixture(ctx)
  const agents = '[agents]\nmax_concurrent_threads_per_session = 128\n'
  file('.codex/config.toml', agents)
  assert.equal(codexPreferences(home, {}).maxWorkers, 128)
  file('.codex/config.toml', agents + '[features.multi_agent_v2]\nmax_concurrent_threads_per_session = 4\n')
  assert.equal(codexPreferences(home, {}).maxWorkers, 3)
})

test('find known executables, parse auth privately and refresh on removal', async (ctx) => {
  const { home, file } = fixture(ctx)
  const scan = () => discover(home, home, {})
  assert.deepEqual(await scan(), [])
  const codex = file('codex', `#!/bin/sh
if [ "$1" = --version ]; then echo codex-cli 1.2.3; else echo "Not logged in" >&2; exit 1; fi`)
  file('.claude/local/claude', `#!/bin/sh
if [ "$1" = --version ]; then echo '2.4.6 (Claude Code)'; else echo '{"loggedIn":true,"email":"private"}'; fi`)
  file('gemini', '#!/bin/sh\necho 1.0.0')
  file('copilot', 'ignored', 0o644)
  mkdirSync(join(home, 'goose'))
  const results = await scan()
  assert.deepEqual(results.map((x) => [x.id, x.version, x.auth]), [
    ['codex', '1.2.3', 'out'], ['claude', '2.4.6', 'in'], ['gemini', '1.0.0', 'unknown'],
  ])
  assert.ok(results.every(c => !('args' in c)))
  assert.ok(!JSON.stringify(results).includes('private'))
  rmSync(codex)
  assert.equal((await scan()).length, 2)
})

test('NVM default precedes higher versions, PATH and overrides take priority', (ctx) => {
  const { home, file } = fixture(ctx)
  file('.nvm/alias/default', '20')
  const preferred = file(executable('.nvm/versions/node/v20.1.0/bin/codex'), '')
  file(executable('.nvm/versions/node/v24.0.0/bin/codex'), '')
  const other = file(executable('bin/codex'), '')
  const search = process.platform === 'win32' ? unixSearchPath : macPath
  const path = search(home, { PATH: 'relative' + delimiter + join(home, 'node_modules/.bin') })
  const dirs = path.split(delimiter).filter((d) => d.startsWith(home))
  assert.ok(!path.includes('relative') && !path.includes(join('node_modules', '.bin')))
  assert.equal(cliPath('codex', dirs.join(delimiter), home, {}), preferred)
  const full = dirname(other) + delimiter + path
  assert.equal(cliPath('codex', full, home, {}), other)
  assert.equal(cliPath('codex', full, home, { CODEX_PATH: preferred }), preferred)
  assert.equal(cliPath('arbitrary', full, home, {}), undefined)
})

if (process.platform === 'win32') test('Windows keeps PATH executables ahead of the user bin and ignores project shims', ctx => {
  const { home, file } = fixture(ctx)
  const local = file('.local/bin/codex.exe', '')
  const other = file('bin/codex.exe', '')
  const path = macPath(home, { PATH: ['relative', join(home, 'node_modules/.bin'), dirname(other)].join(';') })
  assert.deepEqual(path.split(';'), [dirname(other), dirname(local)])
  assert.equal(cliPath('codex', path, home, {}), other)
  assert.equal(cliPath('codex', path, home, { CODEX_PATH: local }), local)
})

if (process.platform === 'win32') for (const ext of ['cmd', 'ps1']) test(`Codex npm .${ext} installation is probed before a later exe`, async ctx => {
  const { home, file } = fixture(ctx)
  const prefix = join(home, 'global npm')
  const shim = file(`global npm/codex.${ext}`, 'not a native executable')
  const entry = join(prefix, 'node_modules/@openai/codex/bin/codex.js')
  mkdirSync(dirname(entry), { recursive: true })
  writeFileSync(entry, `#!/usr/bin/env node
if (process.argv[2] === '--version') console.log('codex-cli 1.2.3')
else if (process.argv.slice(2).join(' ') === 'login status') console.log('Logged in')`)
  const other = file('later/codex.exe', '')
  const path = [prefix, dirname(other), dirname(process.execPath)].join(delimiter)
  assert.equal(cliPath('codex', path, home, {}), entry)
  assert.equal(cliPath('codex', path, home, { CODEX_PATH: shim }), entry)
  assert.equal(cliPath('codex', path, home, { CODEX_PATH: other }), other)
  const [codex] = await discover(path, home, {})
  assert.equal(codex.version, '1.2.3')
  assert.equal(codex.auth, 'in')
  rmSync(shim)
  assert.equal(cliPath('codex', path, home, {}), other)
})

test('unknown login output never implies authenticated', async (ctx) => {
  const { home, file } = fixture(ctx)
  file('codex', '#!/bin/sh\necho 1.2.3')
  file('claude', '#!/bin/sh\necho 3.2.1')
  assert.deepEqual((await discover(home, home, {})).map((c) => c.auth), ['unknown', 'unknown'])
})

test('only the active Codex provider can opt out of OpenAI login', async (ctx) => {
  const { home, file } = fixture(ctx)
  file('codex', `#!/bin/sh
if [ "$1" = --version ]; then echo 1.2.3; else echo "Not logged in"; exit 1; fi`)
  const check = async (text) => {
    file('custom/config.toml', text)
    const [result] = await discover(home, home, { CODEX_HOME: join(home, 'custom') })
    assert.ok(!JSON.stringify(result).includes('example.invalid'))
    return result.auth
  }
  const provider = '[model_providers.proxy]\nbase_url="https://example.invalid"\nrequires_openai_auth=false'
  assert.equal(await check('model_provider="proxy"\n' + provider), 'external')
  assert.equal(await check('model_provider="openai"\n' + provider), 'out')
  assert.equal(await check('profile="work"\n[profiles.work]\nmodel_provider="proxy"\n' + provider), 'external')
  assert.equal(await check('model_provider="proxy"\n' + provider.replace('false','true')), 'out')
  assert.equal(await check('invalid ['), 'out')
})

test('detected tools are informational and do not supply launch arguments', async ctx => {
  const { home, file } = fixture(ctx)
  for (const key of ['qwen', 'goose', 'kimi']) file(key, '#!/bin/sh\necho 1.2.3')
  const results = await discover(home, home, {})
  assert.deepEqual(results.map(c => c.id).sort(), ['goose', 'kimi', 'qwen'])
  assert.ok(results.every(c => !('args' in c)))
  assert.ok(results.every(c => c.auth === 'unknown'))
})

test('short CLI names only suggest paths', async ctx => {
  const { home, file } = fixture(ctx)
  const marker = join(home, 'started')
  for (const short of ['dsh', 'fx', 'kilo']) file(short, '#!/bin/sh\n/usr/bin/touch "' + marker + '"')
  const scan = await discover(home, home, {})
  assert.deepEqual(scan.map(c => [c.path, c.unverified]), [
    [executable(join(home, 'kilo')), true], [executable(join(home, 'dsh')), true], [executable(join(home, 'fx')), true],
  ])
  assert.equal(existsSync(marker), false)
  const defaultPath = file('kilocode', '#!/bin/sh\necho 7.7.5')
  assert.equal(cliPath('kilocode', home, home, {}), defaultPath)
  assert.equal((await discover(home, home, {})).filter(c => c.id === 'kilocode').length, 1)
  assert.equal(existsSync(marker), false)
})
