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
  if (update)
    update.command = compactCommand(process.execPath, file, home, 'run', event.session_id, event.tool_input.command)
  return result
}

if (operation === 'freeze') {
  context(home, argument, { action: 'freeze', freeze: value === 'true' })
} else if (operation === 'run') {
  delete process.env.ELECTRON_RUN_AS_NODE
  await run(home, argument, value)
} else {
  try { console.log(JSON.stringify(hook())) }
  catch { console.log(JSON.stringify({ systemMessage: 'Live Compact 未能处理本次事件，已保留原始内容。' })) }
}
