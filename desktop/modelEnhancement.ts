import { enhancementCatalog } from './enhancementCatalog.js'
import type { Choice, State } from './shared.js'
import { prompts } from './prompts.js'

export type ModelEnhancement = { enabled: boolean; models: string[] }

// Some adapters use "6.3 Astra" as the ID. Never infer identity from a display
// name, or link switches just because two models share a catalog release.
function modelKey(id: string) {
  const match = /^(?:gpt[ -])?(\d+(?:\.\d+)?)[ -](astra|sol)$/i.exec(id)
  return match ? 'gpt-' + match[1] + '-' + match[2].toLowerCase() : id
}

function label(id: string) {
  return id.replace(/^gpt-(\d+(?:\.\d+)?)-([a-z])([a-z0-9]*)$/,
    (_, version, first, rest) => 'GPT-' + version + ' ' + first.toUpperCase() + rest)
}

export function enhancementModels(state: State): Choice[] {
  const choices = new Map<string, string>()
  function add(id: string, name?: string) {
    if (!id?.trim() || id.length > 512) return
    const key = modelKey(id)
    if (!choices.has(key)) choices.set(key, key.startsWith('gpt-') ? label(key) : name || key)
  }
  for (const task of state.tasks) {
    if (task.agent !== 'codex') continue
    for (const model of task.models ?? []) add(model.id, model.name)
    if (task.model) add(task.model)
  }
  // The catalog can be configured in advance; it never changes the ACP model picker.
  const catalog = state.enhancementUpdates?.current?.data.models
  if (catalog) for (const id of Object.keys(catalog)) add(id)
  else if (!choices.size) for (const id of enhancementCatalog) add(id)
  for (const id of state.modelEnhancement?.models ?? []) add(id)
  return Array.from(choices, ([id, name]) => ({ id, name }))
}

export function updateEnhancement(state: State, change: { enabled: boolean; model?: string }): ModelEnhancement {
  if (typeof change?.enabled !== 'boolean') throw Error('无效的模型增强设置。')
  const current = state.modelEnhancement ?? { enabled: false, models: [] }
  if (change.model === undefined) return { ...current, enabled: change.enabled }
  if (!enhancementModels(state).some(m => m.id === change.model)) throw Error('模型不可用。')
  const models = new Set(current.models)
  if (change.enabled) models.add(change.model)
  else models.delete(change.model)
  return { ...current, models: [...models] }
}

export function enhancementInstructions(state: State, agent: string, model: string) {
  const config = state.modelEnhancement
  if (agent !== 'codex' || !config?.enabled) return
  const id = modelKey(model)
  if (!config.models.includes(id)) return
  return state.enhancementUpdates?.current?.data.models[id] === 'compatibility'
    ? prompts.modelEnhancement + ' ' + prompts.checkCompatibility
    : prompts.modelEnhancement
}
