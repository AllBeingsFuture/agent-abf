import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { cliPath, discover, macPath } from '../build/discovery.js'

function fixture(ctx) {
  const home = mkdtempSync(join(tmpdir(), 'relay cli-'))
  ctx.after(() => rmSync(home, { recursive: true, force: true }))
  const file = (part, content, mode = 0o755) => {
    const path = join(home, part)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content, { mode })
    return path
  }
  return { home, file }
}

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
  assert.deepEqual(results[2].args, ['--acp'])
  assert.ok(!JSON.stringify(results).includes('private'))
  rmSync(codex)
  assert.equal((await scan()).length, 2)
})

test('NVM default precedes higher versions, PATH and overrides take priority', (ctx) => {
  const { home, file } = fixture(ctx)
  file('.nvm/alias/default', '20')
  const preferred = file('.nvm/versions/node/v20.1.0/bin/codex', '')
  file('.nvm/versions/node/v24.0.0/bin/codex', '')
  const other = file('bin/codex', '')
  const path = macPath(home, { PATH: 'relative:' + home + '/node_modules/.bin' })
  const dirs = path.split(':').filter((d) => d.startsWith(home))
  assert.ok(!path.includes('relative') && !path.includes('node_modules/.bin'))
  assert.equal(cliPath('codex', dirs.join(':'), home, {}), preferred)
  const full = dirname(other) + ':' + path
  assert.equal(cliPath('codex', full, home, {}), other)
  assert.equal(cliPath('codex', full, home, { CODEX_PATH: preferred }), preferred)
  assert.equal(cliPath('arbitrary', full, home, {}), undefined)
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

test('installed ACP command presets are local, explicit and never request bypass flags', async ctx => {
  const { home, file } = fixture(ctx)
  const commands = {
    'cursor-agent': ['acp'], goose: ['acp'], qwen: ['--acp'], kimi: ['acp'],
    auggie: ['--acp'], 'kiro-cli': ['acp'], kilocode: ['acp'], 'vibe-acp': [],
    droid: ['exec', '--output-format', 'acp-daemon'], grok: ['agent', 'stdio'], kimchi: ['--mode', 'acp'],
    omp: ['acp'], mcode: ['acp'], mimo: ['acp'], devin: ['acp'],
    interpreter: ['acp', '-c', 'check_for_update_on_startup=false'], stakpak: ['acp'],
    'prime-agent': ['--mode', 'acp'], openhands: ['acp'],
  }
  for (const key of Object.keys(commands)) file(key, '#!/bin/sh\necho 1.2.3')
  const results = await discover(home, home, {})
  assert.deepEqual(Object.fromEntries(results.map(c => [c.id, c.args])), commands)
  assert.ok(results.every(c => c.auth === 'unknown'))
})

test('short ACP names only suggest paths, with explicit safe arguments', async ctx => {
  const { home, file } = fixture(ctx)
  const marker = join(home, 'started')
  for (const short of ['dsh', 'fx', 'kilo']) file(short, '#!/bin/sh\n/usr/bin/touch "' + marker + '"')
  const scan = await discover(home, home, {})
  assert.deepEqual(scan.map(c => [c.path, c.args, c.unverified]), [
    [join(home, 'kilo'), ['acp'], true], [join(home, 'dsh'), ['--profile', 'acp'], true],
    [join(home, 'fx'), ['acp', '--permission-mode', 'ask'], true],
  ])
  assert.equal(existsSync(marker), false)
  const defaultPath = file('kilocode', '#!/bin/sh\necho 7.7.5')
  assert.equal(cliPath('kilocode', home, home, {}), defaultPath)
  assert.equal((await discover(home, home, {})).filter(c => c.id === 'kilocode').length, 1)
  assert.equal(existsSync(marker), false)
})
