// Descriptions for the activity log only. Never run a command or use these
// guesses to decide whether a command is safe to execute.
const commands = {
  cat: 'read', head: 'read', tail: 'read', less: 'read', more: 'read', bat: 'read', 'get-content': 'read',
  ls: 'list', tree: 'list', pwd: 'list', 'get-childitem': 'list',
  rg: 'search', grep: 'search', find: 'search', fd: 'search', 'select-string': 'search',
  apply_patch: 'edit', nano: 'edit', vim: 'edit', vi: 'edit',
  tee: 'write', 'set-content': 'write', 'add-content': 'write',
  mkdir: 'mkdir', cp: 'copy', mv: 'move', rm: 'delete', rmdir: 'delete',
  curl: 'curl', wget: 'download', 'invoke-webrequest': 'request', 'invoke-restmethod': 'request',
  diff: 'diff', tsc: 'check', eslint: 'lint', vitest: 'test', jest: 'test', pytest: 'test',
  python: 'script', python3: 'script', node: 'script', bash: 'script', zsh: 'script', sh: 'script',
} as const

export type ToolAction = typeof commands[keyof typeof commands]
  | 'text' | 'git' | 'status' | 'log' | 'build' | 'install' | 'run' | 'fetch' | 'think' | 'version' | 'help'
  | 'context' | 'contextRead' | 'contextSearch' | 'checkpoint' | 'batch' | 'agents' | 'team' | 'mcp'

function commandAction(name: string, args: string[]): ToolAction | undefined {
  const sub = args[0]
  if (sub === '--version' || (name === 'curl' && sub === '-V')) return 'version'
  if (sub === '--help' || (name === 'curl' && sub === '-h')) return 'help'
  switch (name) {
    case 'sed':
      if (args.some(w => /^-(?:[Enr]*i|-in-place(?:=|$))/.test(w))) return 'edit'
      return args.some(w => /^-(?:[Enr]*n[Enr]*|-quiet|-silent)$/.test(w)) ? 'read' : 'text'
    case 'git':
      if (sub === 'status' || sub === 'diff' || sub === 'log') return sub
      return 'git'
    case 'node': return args.includes('--test') ? 'test' : 'script'
    case 'npm': case 'pnpm': case 'yarn': case 'bun': {
      const task = sub === 'run' ? args[1] : sub
      if (task === 'test' || task?.startsWith('test:')) return 'test'
      if (task === 'build' || task?.startsWith('build:')) return 'build'
      if (task === 'lint') return 'lint'
      if (task === 'typecheck') return 'check'
      if (['i', 'install', 'ci', 'add'].includes(task)) return 'install'
      return 'run'
    }
    case 'echo': case 'printf': case 'cd': return 'run'
  }
  return Object.hasOwn(commands, name) ? commands[name as keyof typeof commands] : undefined
}

// Keep quoted sed ranges, search patterns and URLs together when looking at
// command chains. Limit the description to two different operations per row.
export function commandActions(command: string, nested = false): ToolAction[] {
  const actions = new Set<ToolAction>()
  let words: string[] = []
  let write = false, target = false, heredoc = false, piped = false
  const finish = () => {
    const start = words.findIndex(w => !/^(?:[a-zA-Z_]\w*=|(?:env|sudo|rtk|command|npx)$)/.test(w))
    if (start < 0) return
    const name = words[start].split(/[\\/]/).pop()!.toLowerCase().replace(/\.(exe|cmd)$/, '')
    const args = words.slice(start + 1)
    if (!nested && /^(?:ba|z)?sh$/.test(name) && /^-[a-z]*c$/.test(args[0]) && args[1]) {
      for (const action of commandActions(args[1], true)) actions.add(action)
    } else {
      const action = commandAction(name, args)
      if (action && !(action === 'read' && (write || piped || heredoc))) actions.add(action)
    }
    if (write) actions.add('write')
  }
  const tokens = /#.*|\d*>&\d+|\d*>>?|<<|&&|\|\||[;|&\n]|(?:\\.|'[^']*'|"(?:\\.|[^"\\])*"|[^\s'"\\;|&<>])+/g
  for (const [token] of command.slice(0, 8192).matchAll(tokens)) {
    if (token.startsWith('#') || /^\d*>&\d+$/.test(token)) continue
    if (target) {
      write ||= !['/dev/null', 'NUL'].includes(token)
      target = false
    } else if (token === '<<') heredoc = true
    else if (/^\d*>>?$/.test(token)) target = true
    else if (/^[;|&\n]/.test(token)) {
      if (heredoc && token === '\n') break // Following lines are data, not commands.
      finish()
      words = []
      write = false
      piped = token === '|'
      if (token === '||' || (token === '&&' && !actions.size) || (actions.size >= 2 && !actions.has('run'))) break
    } else words.push(token.replace(/^(['"])(.*)\1$/s, '$2'))
  }
  finish()
  if (actions.size > 1) actions.delete('run')
  return [...actions].slice(0, 2)
}

// Use the existing display arguments. Never join the two ends of a clipped
// script or treat a different language's source as shell commands.
export function inputActions(title: string, args?: Record<string, string>): ToolAction[] | undefined {
  if (!args) return
  if (title === 'context-mode: ctx_execute' && (args.language === 'shell' || args.language === 'powershell') &&
      args.code && !args.code.includes('…（中间内容已截断）…')) {
    const actions = commandActions(args.code)
    if (actions.length) return actions
  }
  if (title === 'live_compact: live_compact_context') {
    if (args.action === 'read') return ['contextRead']
    if (args.action === 'find') return ['contextSearch']
    if (args.action === 'checkpoint') return ['checkpoint']
  }
}

export function mcpAction(title: string): ToolAction | undefined {
  switch (title) {
    case 'context-mode: ctx_execute': return 'script'
    case 'context-mode: ctx_batch': return 'batch'
    case 'context-mode: ctx_search': return 'contextSearch'
    case 'live_compact: live_compact_context': return 'context'
    case 'abf_team: list_agents': return 'agents'
  }
  if (/^abf_team: [\w-]+$/.test(title)) return 'team'
  if (/^[\w.-]+: [\w.-]+$/.test(title)) return 'mcp'
}
