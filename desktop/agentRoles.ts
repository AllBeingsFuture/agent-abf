import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { parse } from 'smol-toml'
import { agentRolePrompt, builtinRoles } from './prompts.js'
import type { State, Task } from './shared.js'

type Table = Record<string, unknown>
type Role = {
  description: string
  instructions?: string
  model?: string
  effort?: string
}
type Catalog = {
  roles: Map<string, Role | Error>
  model?: string
  effort?: string
}
type Spawn = { provider?: string; worker_provider?: string; model?: string; reasoning_effort?: string; full: boolean }
const providers = ['codex', 'claude', 'gemini']
const catalogs = new WeakMap<Task, Catalog>()
const supported = ['name', 'description', 'nickname_candidates', 'model', 'model_reasoning_effort', 'developer_instructions']

function table(value: unknown): Table {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Table : {}
}

function field(value: unknown, key: string) {
  if (value == null) return undefined
  if (typeof value !== 'string' || !value.trim()) throw Error('Invalid agent setting: ' + key)
  return value.trim()
}

function load(path: string, project?: string) {
  const file = realpathSync(path)
  if (project && !file.startsWith(realpathSync(project) + sep)) throw Error('Role file outside trusted project')
  const stat = statSync(file)
  if (!stat.isFile() || stat.size > 1024 ** 2) throw Error('Invalid agent config file')
  return parse(readFileSync(file, 'utf8'))
}

// A role file is a configuration layer, not an arbitrary ACP environment.
// Reject unsupported restrictions instead of running a more privileged worker.
function addLayer(catalog: Catalog, dir: string, project?: string): Table {
  const configPath = join(dir, 'config.toml')
  const config: Table = existsSync(configPath) ? load(configPath, project) : {}
  const agents = table(config.agents)
  catalog.model = field(agents.default_subagent_model, 'default_subagent_model') ?? catalog.model
  catalog.effort = field(agents.default_subagent_reasoning_effort, 'default_subagent_reasoning_effort') ?? catalog.effort
  const seen = new Set<string>()
  const declared = new Set<string>()
  function register(file?: string, name?: string, declaration: Table = {}) {
    try {
      const role: Table = file ? load(file, project) : {}
      name = field(role.name, 'name') ?? name
      if (!name || seen.has(name) || providers.includes(name)) return
      seen.add(name)
      const unsupported = Object.keys(role).find(k => !supported.includes(k)) ??
        Object.keys(declaration).find(k => !['config_file', 'description', 'nickname_candidates'].includes(k))
      if (unsupported) {
        catalog.roles.set(name, Error('Unsupported agent role setting: ' + unsupported))
        return
      }
      const prior = catalog.roles.get(name)
      // A project may change the description without replacing the user's role file.
      if (!file && prior instanceof Error) return
      if (!file && declaration.config_file != null) throw Error('Invalid config_file')
      const description = field(role.description ?? declaration.description, 'description') ??
        (prior instanceof Error ? undefined : prior?.description)
      const instructions = field(role.developer_instructions, 'developer_instructions')
      if (!description || (file && !declared.has(file) && !instructions)) throw Error('Incomplete agent role')
      catalog.roles.set(name, !file && prior ? { ...prior, description } : {
        description, instructions, model: field(role.model, 'model'),
        effort: field(role.model_reasoning_effort, 'model_reasoning_effort'),
      })
    } catch {
      if (name) catalog.roles.set(name, Error('Invalid agent role: ' + name))
    }
  }
  for (const [name, value] of Object.entries(agents)) {
    if (!value || typeof value !== 'object') continue
    const declaration = table(value)
    const file = typeof declaration.config_file === 'string' ? resolve(dir, declaration.config_file) : undefined
    if (file) declared.add(file)
    register(file, name, declaration)
  }
  const folder = join(dir, 'agents')
  if (existsSync(folder) && (!project || realpathSync(folder).startsWith(realpathSync(project) + sep))) {
    const files = readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter(e => e.isFile() && e.name.endsWith('.toml')).map(e => resolve(e.parentPath, e.name)).sort()
    for (const file of files) if (!declared.has(file)) register(file)
  }
  return config
}

// Snapshot once per team. New teams see edits without re-reading role files on every turn.
function catalogFor(t: Task, state: State) {
  const root = t.parent ? state.tasks.find(item => item.id === (t.teamRoot ?? t.parent)) ?? t : t
  const existing = catalogs.get(root)
  if (existing) return existing
  const catalog: Catalog = { roles: new Map() }
  try {
    const config = addLayer(catalog, process.env.CODEX_HOME || join(homedir(), '.codex'))
    const project = state.projects.find(p => p.id === root.project && p.id !== 'chat')
    if (project && table(table(config.projects)[project.path]).trust_level === 'trusted')
      addLayer(catalog, join(project.path, '.codex'), project.path)
  } catch {
    // Disallow an implicit default when its configuration could not be checked.
    catalog.roles.set('default', Error('Cannot load Codex agent configuration'))
  }
  catalogs.set(root, catalog)
  return catalog
}

export function roleInstructions(t: Task, state: State) {
  const roles = new Map<string, string>(Object.entries(builtinRoles))
  if (t.agent === 'codex') {
    for (const [name, role] of catalogFor(t, state).roles) {
      if (role instanceof Error) roles.delete(name)
      else roles.set(name, role.description)
    }
  }
  return agentRolePrompt(Object.fromEntries(roles), t.agentRole)
}

export function resolveWorker(t: Task, state: State, action: Spawn, available: string[]) {
  const type = action.provider?.trim()
  const legacy = type && providers.includes(type) ? type : undefined
  const selected = field(action.worker_provider, 'worker_provider')
  if (selected && legacy && selected !== legacy) throw Error('Conflicting worker providers')
  const provider = selected ?? legacy ?? (available.includes(t.agent) ? t.agent : available[0])
  if (!available.includes(provider)) throw Error('Unavailable worker provider. Choose from ' + available.join(', '))
  const catalog = provider === 'codex' ? catalogFor(t, state) : undefined
  const name = type && !legacy ? type : !action.full ? 'default' : undefined
  const role = name ? catalog?.roles.get(name) : undefined
  if (role instanceof Error) throw role
  if (name && !role && !Object.hasOwn(builtinRoles, name)) throw Error('Unknown agent_type: ' + name)
  const model = role?.model ?? field(action.model, 'model') ?? (t.workflow?.model ? undefined : catalog?.model)
  const effort = role?.effort ?? field(action.reasoning_effort, 'reasoning_effort') ?? catalog?.effort
  return {
    provider,
    role: name ? { name, instructions: role?.instructions } : undefined,
    settings: model || effort ? { model, effort } : undefined,
  }
}
