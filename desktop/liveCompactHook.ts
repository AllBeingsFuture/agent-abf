import { readFileSync } from 'node:fs'
import { archive, context, handle, run, serve } from './liveCompactRuntime.js'
import { compactCommand } from './liveCompact.js'
import { recoverCompactLocks } from './liveCompactLocks.js'
import { removeCompactSessions } from './liveCompactStorage.js'

const [, file, home, operation, argument, value] = process.argv

function hook() {
  const event = JSON.parse(readFileSync(0, 'utf8'))
  if (operation === 'claude') {
    // The CLI's transcript is not a Codex rollout. Use only the task key
    // supplied by abf, even if the provider reports another session id.
    event.session_id = value
    delete event.transcript_path
    if (event.hook_event_name === 'PostToolUse' && event.tool_name === 'Bash') {
      const result = event.tool_response
      if (typeof result?.stdout !== 'string' || !result.stdout || result.interrupted || result.isImage ||
          result.backgroundTaskId || result.structuredContent || result.rawOutputPath || result.persistedOutputPath) return {}
      const preview = archive(home, value, Buffer.from(result.stdout))
      return preview ? { hookSpecificOutput: {
        hookEventName: 'PostToolUse', updatedToolOutput: { ...result, stdout: preview.sample },
      } } : {}
    }
    if (event.hook_event_name !== 'UserPromptSubmit' && event.hook_event_name !== 'PostToolUse') return {}
  }
  // Never let a wrapper grant approval or change a command in a restricted session.
  if (event.hook_event_name === 'PreToolUse' && event.permission_mode !== 'bypassPermissions') return {}
  // Persist the choice through the upstream API, so the runner, hook and MCP
  // share one policy without passing app-specific variables to user commands.
  if (event.hook_event_name === 'UserPromptSubmit')
    context(home, event.session_id, { action: 'preset', preset: argument })
  const result = handle(home, event)
  const update = result.hookSpecificOutput?.updatedInput
  if (update) {
    const wrapped = compactCommand(process.execPath, file, home, 'run', event.session_id, event.tool_input.command)
    // The outer PowerShell adapter also encodes its script as UTF-16.
    if (process.platform === 'win32' && wrapped.length > 11500) return {}
    update.command = wrapped
  }
  return result
}

recoverCompactLocks(home)
if (operation === 'cleanup') {
  console.log(JSON.stringify(removeCompactSessions(home, JSON.parse(readFileSync(0, 'utf8')))))
} else if (operation === 'mcp') {
  // The upstream server reads the Codex home from argv[2].
  await serve()
} else if (operation === 'freeze') {
  context(home, argument, { action: 'freeze', freeze: value === 'true' })
} else if (operation === 'run') {
  delete process.env.ELECTRON_RUN_AS_NODE
  await run(home, argument, process.platform === 'win32' ? powershellScript(value) : value)
} else {
  try { console.log(JSON.stringify(hook())) }
  catch { console.log(JSON.stringify({ systemMessage: 'Live Compact 未能处理本次事件，已保留原始内容。' })) }
}

function powershellScript(value: string) {
  // Parse the original script separately: using and param must precede any
  // statements. Check $? inside the block, before dot-sourcing resets it.
  // A previous native command can leave a stale exit code in either direction.
  const source = Buffer.from(value, 'base64').toString() + '\nif ($?) { exit 0 }; if (!$LASTEXITCODE) { exit 1 }'
  const encoded = Buffer.from(source).toString('base64')
  // CLIXML progress records would change the line numbers used by archive recall.
  return "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);\n" +
    `. ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))))`
}
