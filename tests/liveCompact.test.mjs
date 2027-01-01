import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { Engine } from '../build/engine.js'
import { compactStatus, compactTitle, freezeCompact, prepareCompact } from '../build/liveCompact.js'
import { recoverCompactLocks } from '../build/liveCompactLocks.js'
import { archive } from '../build/liveCompactRuntime.js'
import { removeCompactSessions } from '../build/liveCompactStorage.js'
import { compactBudget } from '../build/shared.js'
import { offline, removeOffline } from './offline.mjs'

const enabled = { enabled: true, preset: 'latest' }

const windows = process.platform === 'win32'
function execute(command, options) {
  const shell = windows ? 'powershell.exe' : '/bin/sh'
  const args = windows ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command]
  return execFileSync(shell, args, { ...options, timeout: 12000 })
}

function fixture(ctx, settings = enabled, claudeTaskId) {
  const home = mkdtempSync(resolve("build/compact 'sample-"))
  ctx.after(() => removeOffline(home))
  const runtime = prepareCompact(process.execPath, { CODEX_HOME: home, CODEX_CONFIG: '{"model":"example"}' }, settings, undefined, claudeTaskId)
  const config = runtime.claude?.settings ?? JSON.parse(runtime.config)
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

function staleLock(dir, contents = '') {
  mkdirSync(dir, { recursive: true })
  const lock = join(dir, '.lock')
  writeFileSync(lock, contents, { flag: 'wx' })
  const old = new Date(Date.now() - 60_000)
  utimesSync(lock, old, old)
  return lock
}

test('all writers share two GiB and evict the least recently used files only at capacity', { skip: windows }, ctx => {
  const { home, hook, recall } = fixture(ctx)
  assert.equal(compactBudget, 2 * 1024 ** 3)
  const dir = join(home, 'live-compact/shadow/older')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'ingress-' + 'a'.repeat(32))
  // Sparse fixture exercises the full limit without reading gigabytes into memory.
  writeFileSync(file + '.json', '{}')
  utimesSync(file + '.json', 1, 1)
  writeFileSync(file + '.txt', '')
  truncateSync(file + '.txt', 300 * 1024 ** 2)
  const output = { tool_name: 'mcp__example__read', tool_response: { text: 'sample log\n'.repeat(8000) } }
  assert.match(hook('PostToolUse', output).hookSpecificOutput.additionalContext, /retained/)
  assert.ok(existsSync(file + '.txt'))
  assert.ok(recall({ action: 'checkpoint', summary: 'keep the older archive' }).checkpointSaved)
  assert.ok(existsSync(file + '.txt'))
  truncateSync(file + '.txt', compactBudget - 1)
  assert.ok(recall({ action: 'checkpoint', summary: 'evict the oldest archive' }).checkpointSaved)
  assert.ok(!existsSync(file + '.txt') && !existsSync(file + '.json'))
  assert.equal(recall({ action: 'stats' }).retained, 3)
})

test('restoring preserves archives, deletion and expiry clean only the owning conversation’s archives', async ctx => {
  const prev = process.env.CODEX_HOME
  let engine
  ctx.after(() => {
    engine.shutdown()
    engine.db.close()
    if (prev === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = prev
  })
  const { home, recall } = fixture(ctx)
  process.env.CODEX_HOME = home
  engine = new Engine(home, offline(home), process.execPath, () => {})
  const chat = id => {
    const t = engine.create('chat', 'codex', id, '')
    t.session = id
    t.phase = 'review'
    return t
  }
  const change = (t, action) => engine.command('session', { action, id: t.id, confirm: t.id })
  const first = chat('first'), other = chat('shared')
  first.compactSessions = ['first', 'previous', 'shared']
  const file = id => join(home, 'live-compact/state', id + '.json')
  const folder = id => join(home, 'live-compact/shadow', id)
  for (const id of first.compactSessions) recall({ action: 'checkpoint', summary: 'test' }, id)
  await change(first, 'archive')
  assert.ok(existsSync(file('first')))
  await change(first, 'restore')
  assert.equal(recall({ action: 'stats' }, 'first').retained, 1)
  await change(first, 'archive')
  await assert.rejects(engine.command('session', { id: first.id, action: 'delete' }), /确认/)
  assert.ok(existsSync(folder('first')))
  await change(first, 'delete')
  for (const id of ['first', 'previous']) assert.ok(!existsSync(folder(id)) && !existsSync(file(id)))
  assert.equal(recall({ action: 'stats' }, 'shared').retained, 1)
  await engine.command('archiveRetention', { days: 1 }, true)
  await change(other, 'archive')
  await engine.expireArchives(other.archivedAt + 86400000 - 1)
  assert.ok(existsSync(file('shared')))
  await engine.expireArchives(other.archivedAt + 86400000)
  assert.ok(!existsSync(folder('shared')) && !existsSync(file('shared')))
  const claude = engine.create('chat', 'claude', 'example', '')
  claude.session = 'provider-id'
  const key = 'claude-' + claude.id
  claude.compactSessions = [key]
  for (const id of [key, claude.session]) recall({ action: 'checkpoint', summary: 'test' }, id)
  await change(claude, 'archive')
  await change(claude, 'delete')
  assert.ok(!existsSync(folder(key)) && !existsSync(file(key)))
  assert.ok(existsSync(file(claude.session)))
})

test('cleanup refuses traversal, linked directories and unrelated files', { skip: windows }, ctx => {
  const { home, recall } = fixture(ctx)
  const { target } = recall({ action: 'checkpoint', summary: 'test' })
  const shadow = join(home, 'live-compact/shadow')
  symlinkSync(join(shadow, 'test'), join(shadow, 'linked'))
  const note = join(shadow, 'test', 'notes.txt')
  writeFileSync(note, 'keep')
  assert.deepEqual(removeCompactSessions(home, ['../test', 'linked']), [])
  assert.ok(existsSync(join(shadow, 'test', target.replace(':', '-') + '.txt')))
  assert.deepEqual(removeCompactSessions(home, ['test']), ['test'])
  assert.equal(readFileSync(note, 'utf8'), 'keep')
})

test('failed chat deletion rolls back cleanup and interrupted file cleanup retries after restart', async ctx => {
  const previous = process.env.CODEX_HOME
  let engine
  ctx.after(() => {
    engine?.shutdown()
    engine?.db.close()
    if (previous == null) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = previous
  })
  const { home, recall } = fixture(ctx)
  process.env.CODEX_HOME = home
  const open = () => new Engine(home, offline(home), process.execPath, () => {})
  engine = open()
  const task = engine.create('chat', 'codex', 'example', '')
  task.session = 'test'
  task.phase = 'review'
  recall({ action: 'checkpoint', summary: 'keep until deletion commits' })
  const folder = join(home, 'live-compact/shadow/test')
  const pending = () => engine.db.prepare('SELECT session FROM compact_cleanup').all().map(r => r.session)
  await engine.command('session', { action: 'archive', id: task.id })
  const remove = () => engine.command('session', { action: 'delete', id: task.id, confirm: task.id })
  engine.db.exec("CREATE TRIGGER fail_save BEFORE INSERT ON state BEGIN SELECT RAISE(ABORT, 'save failure'); END")
  await assert.rejects(remove(), /save failure/)
  assert.deepEqual(pending(), [])
  assert.ok(existsSync(folder))
  engine.db.exec('DROP TRIGGER fail_save')
  engine.host = join(home, 'missing-host')
  await remove()
  assert.deepEqual(pending(), ['test'])
  assert.ok(existsSync(folder))
  engine.shutdown()
  engine.db.close()
  engine = open()
  assert.equal(engine.state.archiveRetention, undefined)
  await engine.expireArchives()
  assert.deepEqual(pending(), [])
  assert.ok(!existsSync(folder))
})

test('hooks and MCP recover interrupted empty lock writes and preserve session data', ctx => {
  const { home, runtime, hook, recall } = fixture(ctx)
  const state = join(home, 'live-compact', 'state')
  const shadow = join(home, 'live-compact', 'shadow')
  const lock = staleLock(state)
  assert.deepEqual(hook('UserPromptSubmit'), {})
  assert.equal(compactStatus(runtime, 'test').frozen, false)
  assert.ok(!existsSync(lock) && !existsSync(lock + '.reap'))

  assert.equal(recall({ action: 'freeze', freeze: true }).frozen, true)
  staleLock(state)
  const vaultLock = staleLock(shadow)
  assert.equal(recall({ action: 'stats' }).frozen, true)
  assert.ok(!existsSync(vaultLock) && !existsSync(vaultLock + '.reap'))
})

test('concurrent sessions can all write after recovering the same abandoned lock', async ctx => {
  const { home, runtime } = fixture(ctx)
  const lock = staleLock(join(home, 'live-compact', 'state'))
  const ids = Array.from({ length: 8 }, (_, i) => 'worker-' + i)
  await Promise.all(ids.map(id => freezeCompact(process.execPath, runtime, id, true)))
  for (const id of ids) assert.equal(compactStatus(runtime, id).frozen, true)
  assert.ok(!existsSync(lock) && !existsSync(lock + '.reap'))
})

test('recovery leaves fresh, owned and already claimed locks alone', ctx => {
  const { home } = fixture(ctx)
  const state = join(home, 'live-compact', 'state')
  const shadow = join(home, 'live-compact', 'shadow')
  const empty = staleLock(state)
  utimesSync(empty, new Date(), new Date())
  const owner = process.pid + ':12345678-1234-1234-1234-123456789abc'
  const owned = staleLock(shadow, owner)
  recoverCompactLocks(home)
  assert.equal(readFileSync(empty, 'utf8'), '')
  assert.equal(readFileSync(owned, 'utf8'), owner)
  utimesSync(empty, 1, 1)
  writeFileSync(empty + '.reap', 'another process')
  recoverCompactLocks(home)
  assert.ok(existsSync(empty))
  assert.equal(readFileSync(empty + '.reap', 'utf8'), 'another process')
})

test('lock recovery does not traverse linked storage directories', { skip: windows }, ctx => {
  const { home } = fixture(ctx)
  const other = join(home, 'other')
  const lock = staleLock(other)
  mkdirSync(join(home, 'live-compact'))
  symlinkSync(other, join(home, 'live-compact', 'state'))
  recoverCompactLocks(home)
  assert.ok(existsSync(lock))
})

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
  assert.equal(status.rawBytes, Buffer.byteLength(text))
  assert.equal(status.inlineBytes, Buffer.byteLength(preview))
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

test('standard previews medium commands, preserves diagnostics and adapts after a reread', ctx => {
  const { home, runtime, hook, recall } = fixture(ctx)
  hook('PostModelRequest', { token_usage: { input_tokens: 97700 }, model_context_window: 380000 })
  const rows = Array.from({ length: 105 }, (_, i) => 'ok ' + (i + 1) + ' - output case ' + i + ' passed in 200 ms')
  rows[45] = rows[46] = 'Error: retrying step 4'
  rows[61] = '检查失败，正在重试'
  const text = rows.join('\n') + '\n'
  assert.ok(Buffer.byteLength(text) < 5200)
  writeFileSync(join(home, 'output.log'), text)
  const command = windows ? "[Console]::Write([IO.File]::ReadAllText('output.log'))" : 'cat output.log'
  const run = () => {
    const change = hook('PreToolUse', { tool_name: 'Bash', permission_mode: 'bypassPermissions', tool_input: { command } })
    return execute(change.hookSpecificOutput?.updatedInput?.command ?? command, { cwd: home, encoding: 'utf8' })
  }
  const preview = run()
  assert.ok(Buffer.byteLength(preview) < Buffer.byteLength(text) / 3)
  assert.ok(preview.startsWith(rows[0]) && preview.includes(rows.at(-1)))
  assert.match(preview, /\[L46\] Error: retrying step 4/)
  assert.equal(preview.match(/retrying step 4/g).length, 1)
  assert.match(preview, /\[L62\] 检查失败，正在重试/)
  assert.match(preview, /\[exit code 0\]/)
  assert.equal(preview.match(/ingress:/g).length, 1)
  const target = preview.match(/\[shadow:(ingress:[a-f0-9]+)\]/)[1]
  assert.deepEqual(recall({ action: 'read', target: target + '#L52' }).lines, [{ line: 52, text: rows[51] }])
  assert.equal(run(), text)
  assert.equal(compactStatus(runtime, 'test').archived, 1)
})

test('standard compacts smaller successful outputs in both hooks while keeping short answers inline', ctx => {
  const rows = Array.from({ length: 48 }, (_, i) => 'ok ' + (i + 1) + ' - output case ' + i + ' passed in 200 ms')
  const stdout = rows.join('\n') + '\n'
  const { home, hook, recall } = fixture(ctx)
  assert.ok(Buffer.byteLength(stdout) < 2048)
  const short = stdout.slice(0, 1200)
  assert.equal(archive(home, 'test', Buffer.from(short)), undefined)
  writeFileSync(join(home, 'output.log'), stdout)
  const command = windows ? "[Console]::Write([IO.File]::ReadAllText('output.log'))" : 'cat output.log'
  const change = hook('PreToolUse', { tool_name: 'Bash', permission_mode: 'bypassPermissions', tool_input: { command } })
  assert.ok(change.hookSpecificOutput?.updatedInput)
  const preview = execute(change.hookSpecificOutput.updatedInput.command, { cwd: home, encoding: 'utf8' })
  assert.ok(Buffer.byteLength(preview) < Buffer.byteLength(stdout) / 4)
  assert.ok(preview.startsWith(rows[0]) && preview.includes(rows.at(-1)))
  const target = preview.match(/ingress:[a-f0-9]+/)[0]
  assert.deepEqual(recall({ action: 'read', target: target + '#L24' }).lines, [{ line: 24, text: rows[23] }])

  const claude = fixture(ctx, enabled, 'shorter')
  const after = stdout => claude.hook('PostToolUse', { tool_name: 'Bash', tool_response: { stdout } })
  assert.deepEqual(after(short), {})
  const result = after(stdout).hookSpecificOutput.updatedToolOutput.stdout
  assert.ok(Buffer.byteLength(result) < Buffer.byteLength(stdout) / 4)
  assert.match(result, /\[shadow:ingress:/)
})

test('standard keeps key diagnostics after noisy traces and bounds multibyte stderr', ctx => {
  const { home, recall } = fixture(ctx)
  const error = 'path/'.repeat(68) + 'Error: missing primary key ' + '🔍'.repeat(80)
  const medium = 'prefix\n'.repeat(30) + error + '\n' + 'suffix-'.repeat(100) + '\n'
  const preview = archive(home, 'medium', Buffer.from(medium), { code: 0 }).sample
  assert.match(preview, /\[L31\] .*Error: missing primary key/)
  assert.ok(preview.isWellFormed())
  assert.doesNotMatch(preview, /\uFFFD/)

  const rows = Array.from({ length: 300 }, (_, i) => '    at worker.run (src/worker.ts:' + i + ':4)')
  rows[150] = '检查失败，正在重试'
  rows[205] = 'path/'.repeat(80) + 'Error: missing required value'
  const stderr = '处理中🔍'.repeat(120) + '最后警告\n'
  const text = rows.join('\n') + '\n' + stderr + 'finished\n'.repeat(60)
  const { sample, target } = archive(home, 'test', Buffer.from(text), { code: 0, stderr })
  assert.match(sample, /\[L151\] 检查失败，正在重试/)
  assert.match(sample, /\[L206\] .*Error: missing required value/)
  assert.match(sample, /\[stderr\][\s\S]*最后警告/)
  assert.ok(Buffer.byteLength(sample) < 1800)
  assert.ok(sample.isWellFormed())
  assert.doesNotMatch(sample, /\uFFFD/)
  assert.deepEqual(recall({ action: 'read', target: target + '#L206' }).lines, [{ line: 206, text: rows[205] }])
})

test('compact previews bound UTF-8 edges, retain JSON structure and collapse duplicate output', ctx => {
  const { home, recall } = fixture(ctx)
  const json = JSON.stringify({ start: '开始', data: '🔍文件'.repeat(1200), end: '结束' })
  const result = archive(home, 'test', Buffer.from(json), { code: 0, stderr: 'build warning' })
  assert.match(result.sample, /JSON keys start, data, end/)
  assert.match(result.sample, /开始[\s\S]*结束/)
  assert.doesNotMatch(result.sample, /\uFFFD/)
  assert.ok(result.sample.isWellFormed())
  assert.match(result.sample, /\[stderr\]\nbuild warning/)
  assert.ok(Buffer.byteLength(result.sample) < 1000)
  assert.equal(recall({ action: 'read', target: result.target }).lines[0].text, json)
  const wide = JSON.stringify({ ['字段🔎'.repeat(90)]: 'value'.repeat(1200) })
  const keys = archive(home, 'wide', Buffer.from(wide)).sample.split('\n')[0]
  assert.match(keys, /^JSON keys 字段🔎.*…$/)
  assert.ok(Buffer.byteLength(keys) <= 192)
  assert.doesNotMatch(keys, /\uFFFD/)
  const log = 'scanning project files...\n'.repeat(300)
  const preview = archive(home, 'test', Buffer.from(log)).sample
  assert.match(preview, /\[×24\] scanning project files/)
  assert.match(preview, /L25-L276/)
  assert.ok(Buffer.byteLength(preview) < 300)
})

test('the lower estimate excludes failed commands, MCP backups, binary data and other presets', ctx => {
  const { home, runtime, hook } = fixture(ctx)
  const medium = Buffer.from('sample record\n'.repeat(300))
  assert.equal(archive(home, 'test', medium, { code: 1 }), undefined)
  assert.equal(archive(home, 'test', medium, { failed: true }), undefined)
  for (const byte of [0, 255]) assert.equal(archive(home, 'test', Buffer.concat([medium, Buffer.from([byte])])), undefined)
  assert.deepEqual(hook('PostToolUse', { tool_name: 'mcp__example__read', tool_response: { text: medium.toString() } }), {})
  assert.equal(compactStatus(runtime, 'test').archived, 0)
  for (const preset of ['paper-v1', 'experimental']) {
    const config = fixture(ctx, { ...enabled, preset })
    config.hook('UserPromptSubmit')
    assert.equal(archive(config.home, 'test', medium), undefined)
  }
})

test('Claude replaces only long Bash output and binds recall and pause to the chat across provider session IDs', async ctx => {
  const { home, runtime, config, hook, recall } = fixture(ctx, enabled, 'conversation')
  assert.equal(config.hooks.PreToolUse, undefined)
  hook('UserPromptSubmit', { session_id: 'first', prompt: 'read the log' })
  const stdout = 'example record\n'.repeat(600) + 'original line\n' + 'example record\n'.repeat(600)
  const response = { stdout, stderr: 'preserved', interrupted: false }
  const after = (extra = {}) => hook('PostToolUse', { tool_name: 'Bash', permission_mode: 'auto',
    tool_input: { command: 'cat output.log' }, tool_response: { ...response, ...extra } })
  for (const extra of [{ stdout: 'short' }, { isImage: true }, { interrupted: true }, { backgroundTaskId: 'job' },
    { persistedOutputPath: 'native.log' }]) assert.deepEqual(after(extra), {})
  const output = after().hookSpecificOutput
  assert.equal(output.hookEventName, 'PostToolUse')
  assert.equal(output.permissionDecision, undefined)
  const preview = output.updatedToolOutput.stdout
  assert.deepEqual(output.updatedToolOutput, { ...response, stdout: preview })
  assert.ok(preview.length < stdout.length && !preview.includes('original line'))
  const target = preview.match(/ingress:[a-f0-9]+/)[0]
  assert.equal(compactStatus(runtime, 'second').archived, 1)
  assert.equal(existsSync(join(home, 'live-compact/state/test.json')), false)
  await freezeCompact(process.execPath, runtime, 'second', true)
  assert.deepEqual(after(), {})
  assert.deepEqual(recall({ action: 'read', target: target + '#L601-L601' }, 'another-session').lines,
    [{ line: 601, text: 'original line' }])
  assert.equal(compactStatus(runtime, 'first').recalls, 1)
  await freezeCompact(process.execPath, runtime, 'second', false)
  assert.equal(compactStatus(runtime, 'first').frozen, false)
})

test('MCP retention is reported without claiming any input savings', ctx => {
  const { runtime, hook, recall } = fixture(ctx)
  const response = { content: [{ type: 'text', text: 'retained MCP output\n'.repeat(8000) }] }
  const result = hook('PostToolUse', { tool_name: 'mcp__example__read', tool_response: response })
  assert.match(result.hookSpecificOutput.additionalContext, /MCP result retained/)
  assert.equal(result.hookSpecificOutput.updatedMCPToolOutput, undefined)
  const status = compactStatus(runtime, 'test')
  assert.equal(status.archived, 1)
  assert.equal(status.estimatedTokens, 0)
  assert.equal(status.rawBytes, Buffer.byteLength(JSON.stringify(response)))
  assert.equal(status.inlineBytes, status.rawBytes)
  assert.equal(recall({ action: 'stats' }).estimatedTokensSaved, 0)
})

if (windows) test('PowerShell using declarations work identically before and after Live Compact', ctx => {
  const { home, hook } = fixture(ctx)
  const original = "# imports must come first\nusing namespace System.Text\n[Console]::Write([StringBuilder]::new(\"user's text\").ToString())"
  const wrap = command => hook('PreToolUse', {
    tool_name: 'Bash', permission_mode: 'bypassPermissions', tool_input: { command },
  }).hookSpecificOutput.updatedInput.command
  const options = { cwd: home, encoding: 'utf8' }
  const expected = execute(original, options)
  assert.equal(expected, "user's text")
  assert.equal(execute(wrap(original), options), expected)
  const failure = "using namespace System.Text\nWrite-Error 'failed' -ErrorAction SilentlyContinue"
  for (const command of [failure, wrap(failure)])
    assert.throws(() => execute(command, options), { status: 1 })
})

if (windows) test('Live Compact respects the last PowerShell result after a native command', ctx => {
  const { home, hook } = fixture(ctx)
  for (const [original, status] of [
    ["cmd.exe /d /c exit 0\nWrite-Error 'failed' -ErrorAction SilentlyContinue", 1],
    ["cmd.exe /d /c exit 7\nWrite-Output 'recovered'", 0],
    ["Write-Output 'start'\ncmd.exe /d /c exit 7", 1],
  ]) {
    const wrapped = hook('PreToolUse', {
      tool_name: 'Bash', permission_mode: 'bypassPermissions', tool_input: { command: original },
    }).hookSpecificOutput.updatedInput.command
    for (const command of [original, wrapped]) {
      if (status) assert.throws(() => execute(command, { cwd: home }), { status })
      else assert.equal(execute(command, { cwd: home, encoding: 'utf8' }).trim(), 'recovered')
    }
  }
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

test('desktop settings persist and enable Codex and Claude tools on new and resumed sessions', async ctx => {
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
  const claude = await connect('claude')
  assert.deepEqual(claude.compactSessions, ['claude-' + claude.id])
  await engine.command('freezeCompact', { id: claude.id, frozen: true }, true)
  engine.release(claude.id)
  await engine.connect(claude, true)
  assert.equal(claude.liveCompact.frozen, true)
  const t = await connect('codex')
  await engine.command('freezeCompact', { id: t.id, frozen: true }, true)
  assert.equal(t.liveCompact.frozen, true)
  engine.release(t.id)
  await engine.connect(t, true)
  assert.equal(t.liveCompact.frozen, true)
  await engine.command('liveCompact', { ...enabled, enabled: false }, true)
  assert.equal((await connect('codex')).liveCompact, undefined)
  assert.equal((await connect('claude')).liveCompact, undefined)
  const starts = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    .filter(entry => ['session/new', 'session/load'].includes(entry.method))
  assert.deepEqual(starts.map(r => r.params.mcpServers.map(s => s.name)),
    [[], ['live_compact'], ['live_compact'], ['live_compact'], ['live_compact'], [], []])
  for (const { params } of starts.slice(1, 3)) {
    const options = params._meta.claudeCode.options
    assert.ok(options.settings.hooks.PostToolUse)
    assert.deepEqual(options.allowedTools, ['mcp__live_compact__live_compact_context'])
    assert.equal(params.mcpServers[0].args.at(-1), 'claude-' + claude.id)
  }
  assert.equal(starts.at(-1).params._meta, undefined)
  assert.deepEqual(starts.map(r => JSON.stringify(r.params.systemPrompt).includes('live_compact_context')),
    [false, true, true, true, true, false, false])
})
