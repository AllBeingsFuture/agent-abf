import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { Engine } from '../build/engine.js'
import { compactStatus, compactTitle, freezeCompact, prepareCompact } from '../build/liveCompact.js'
import { pendingStops } from '../build/children.js'
import { offline } from './offline.mjs'

const enabled = { enabled: true, preset: 'latest' }

const windows = process.platform === 'win32'
function execute(command, options) {
  const shell = windows ? 'powershell.exe' : '/bin/sh'
  const args = windows ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command]
  return execFileSync(shell, args, { ...options, timeout: 12000 })
}

function fixture(ctx, settings = enabled) {
  const home = mkdtempSync(resolve("build/compact 'sample-"))
  ctx.after(async () => {
    await pendingStops()
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  const runtime = prepareCompact(process.execPath, { CODEX_HOME: home, CODEX_CONFIG: '{"model":"example"}' }, settings)
  const config = JSON.parse(runtime.config)
  const hook = (event, input = {}) => {
    const command = config.hooks[event][0].hooks[0].command
    const payload = { cwd: home, session_id: 'test', hook_event_name: event, ...input }
    return JSON.parse(execute(command, { cwd: home, input: JSON.stringify(payload) }))
  }
  const recall = (args, threadId = 'test') => {
    const { command, args: argv, env } = runtime.server
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name: 'live_compact_context', _meta: { threadId }, arguments: args,
    } }) + '\n'
    const result = JSON.parse(execFileSync(command, argv, {
      input, cwd: home, env: Object.fromEntries(env.map(e => [e.name, e.value])),
    })).result
    assert.ok(!result.isError, result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  return { home, runtime, config, hook, recall }
}

test('long output becomes a preview with session-scoped search and exact line recall', async ctx => {
  const { home, runtime, config, hook, recall } = fixture(ctx)
  assert.equal(config.model, 'example')
  assert.equal(Object.keys(config.hooks.state).length, 7)
  const text = 'sample record\n'.repeat(4000) + 'distinctive line\n' + 'sample record\n'.repeat(4000)
  writeFileSync(join(home, 'output.log'), text)
  const input = { tool_name: 'Bash', tool_input: { command: windows ? "[Console]::Write([IO.File]::ReadAllText('output.log'))" : 'cat output.log' } }
  assert.deepEqual(hook('PreToolUse', input), {})
  const before = () => hook('PreToolUse', { ...input, permission_mode: 'bypassPermissions' })
  const command = before().hookSpecificOutput.updatedInput.command
  const preview = execute(command, { cwd: home, encoding: 'utf8' })
  assert.ok(preview.length < text.length && !preview.includes('distinctive line'))
  const target = preview.match(/\[shadow:(ingress:[a-f0-9]+)\]/)[1]
  const find = { action: 'find', query: 'distinctive line' }
  assert.deepEqual(recall(find, 'other').hits, [])
  assert.equal(recall(find).hits[0].line, 4001)
  const status = compactStatus(runtime, 'test')
  assert.equal(status.archived, 1)
  assert.equal(status.estimatedTokens, Math.floor((Buffer.byteLength(text) - Buffer.byteLength(preview)) / 4))
  await freezeCompact(process.execPath, runtime, 'test', true)
  assert.deepEqual(before(), {})
  assert.deepEqual(recall({ action: 'read', target: target + '#L4001-L4001' }).lines,
    [{ line: 4001, text: 'distinctive line' }])
  await freezeCompact(process.execPath, runtime, 'test', false)
  assert.ok(before().hookSpecificOutput.updatedInput)
  assert.equal(compactStatus(runtime, 'test').recalls, 2)
  assert.ok(!existsSync(join(home, 'config.toml')))
})

test('native compaction retains evidence and presents the checkpoint once', ctx => {
  const { home, hook, recall, runtime } = fixture(ctx)
  mkdirSync(join(home, 'sessions'))
  const transcript_path = join(home, 'sessions', 'rollout-sample-test.jsonl')
  const header = { type: 'session_meta', payload: { id: 'test' } }
  writeFileSync(transcript_path, JSON.stringify(header) + '\n')
  const checkpoint = recall({ action: 'checkpoint', summary: 'Keep the original request' })
  assert.equal(checkpoint.appliedToHistory, false)
  hook('PreCompact', { transcript_path, turn_id: 'turn' })
  hook('PostCompact', { turn_id: 'turn' })
  const next = hook('UserPromptSubmit').hookSpecificOutput.additionalContext
  assert.match(next, /Keep the original request/)
  assert.match(next, /compact:[a-f0-9]+/)
  assert.deepEqual(hook('UserPromptSubmit'), {})
  const status = compactStatus(runtime, 'test')
  assert.equal(status.checkpoints, 1)
  assert.equal(status.compactions, 1)
})

test('a selected preset reaches the runner without leaking app variables into the command', ctx => {
  const { home, hook } = fixture(ctx, { ...enabled, preset: 'paper-v1' })
  hook('UserPromptSubmit')
  const original = windows ? `[Console]::Write("user's command $env:ELECTRON_RUN_AS_NODE")` : `printf '%s' "user's command $ELECTRON_RUN_AS_NODE"`
  const command = hook('PreToolUse', {
    tool_name: 'Bash', permission_mode: 'bypassPermissions',
    tool_input: { command: original },
  }).hookSpecificOutput.updatedInput.command
  assert.equal(compactTitle(process.execPath, home, 'test', command), original)
  const other = command + " && echo 'other'"
  assert.equal(compactTitle(process.execPath, home, 'test', other), other)
  const output = execute(command, { cwd: home, encoding: 'utf8' })
  assert.equal(output, "user's command ")
  const state = JSON.parse(readFileSync(join(home, 'live-compact/state/test.json')))
  assert.equal(state.policy.settings.preset, 'paper-v1')
})

test('duplicate plugin or conflicting hooks leave the existing Codex configuration untouched', ctx => {
  const { home } = fixture(ctx)
  mkdirSync(join(home, '.codex'))
  writeFileSync(join(home, '.codex/config.toml'), '[mcp_servers.live_compact]\ncommand="example"')
  assert.ok(prepareCompact(process.execPath, { CODEX_HOME: home }, enabled, home).unavailable)
  const file = join(home, 'config.toml')
  for (const text of ['[plugins."live-compact@live-compact"]\nenabled=true', '[[hooks.PreToolUse]]\nhooks=[]']) {
    writeFileSync(file, text)
    const runtime = prepareCompact(process.execPath, { CODEX_HOME: home }, enabled)
    assert.ok(runtime.unavailable)
    assert.equal(runtime.server, undefined)
    assert.equal(readFileSync(file, 'utf8'), text)
  }
})

test('desktop settings persist, only enabled Codex links receive tools and instructions on new and resumed sessions', async ctx => {
  let engine
  ctx.after(() => close())
  const { home } = fixture(ctx)
  const previous = { ...process.env }
  process.env.CODEX_HOME = home
  delete process.env.CODEX_CONFIG
  const log = join(home, 'requests')
  const open = () => new Engine(home, offline(home, ['--record', log, 'modern']), process.execPath, () => {})
  engine = open()
  function close() { engine?.shutdown(); engine?.db.close(); engine = undefined }
  ctx.after(() => {
    for (const key of ['CODEX_HOME', 'CODEX_CONFIG']) {
      if (previous[key] == null) delete process.env[key]
      else process.env[key] = previous[key]
    }
  })
  const connect = async agent => {
    const t = engine.create('chat', agent, 'compact', '')
    await engine.connect(t, true)
    return t
  }
  assert.equal(engine.state.liveCompact, undefined)
  assert.equal((await connect('codex')).liveCompact, undefined)
  await assert.rejects(engine.command('liveCompact', enabled))
  await assert.rejects(engine.command('liveCompact', { ...enabled, preset: 'invalid' }, true))
  await engine.command('liveCompact', enabled, true)
  close()
  engine = open()
  assert.deepEqual(engine.state.liveCompact, enabled)
  assert.equal((await connect('claude')).liveCompact, undefined)
  const t = await connect('codex')
  await engine.command('freezeCompact', { id: t.id, frozen: true }, true)
  assert.equal(t.liveCompact.frozen, true)
  engine.release(t.id)
  await engine.connect(t, true)
  assert.equal(t.liveCompact.frozen, true)
  await engine.command('liveCompact', { ...enabled, enabled: false }, true)
  assert.equal((await connect('codex')).liveCompact, undefined)
  const starts = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    .filter(entry => ['session/new', 'session/load'].includes(entry.method))
  assert.deepEqual(starts.map(r => r.params.mcpServers.map(s => s.name)), [[], [], ['live_compact'], ['live_compact'], []])
  assert.deepEqual(starts.map(r => JSON.stringify(r.params.systemPrompt).includes('live_compact_context')),
    [false, false, true, true, false])
})
