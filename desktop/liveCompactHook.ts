import { readFileSync } from 'node:fs'
import { context } from 'codex-live-compact/src/context.js'
import { handle } from 'codex-live-compact/src/index.js'
import { run } from 'codex-live-compact/src/shell-runner.js'
import { compactCommand } from './liveCompact.js'

const [, file, home, operation, argument, value] = process.argv

function hook() {
  const event = JSON.parse(readFileSync(0, 'utf8'))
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

if (operation === 'freeze') {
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
