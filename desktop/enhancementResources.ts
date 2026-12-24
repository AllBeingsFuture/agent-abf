import { isDeepStrictEqual } from 'node:util'
import type { EnhancementResources } from './shared.js'
import type { ResourceSource } from './resourceUpdates.js'

const modelId = /^gpt-\d+(?:\.\d+)?(?:-[a-z0-9]+)*$/
function validModel(id: unknown): id is string {
  return typeof id === 'string' && id.length <= 80 && modelId.test(id)
}

export const enhancementSource: ResourceSource<EnhancementResources> = {
  url: 'https://api.github.com/repos/MDX-Tom/gpt-instruct/contents/prompts/manifest.json',
  parse(raw) {
    const manifest = raw as { schema_version?: unknown; updated_at?: unknown; releases?: unknown }
    if (manifest?.schema_version !== 1 || typeof manifest.updated_at !== 'string' ||
        !Array.isArray(manifest.releases)) throw Error('Unsupported model catalog')
    const models: EnhancementResources['models'] = {}
    for (const release of manifest.releases) {
      if (release?.status === 'historical') continue
      if (release?.status !== 'active' || typeof release.role !== 'string')
        throw Error('Unsupported release status')
      if (release.role === 'specialized' || release.role.endsWith('-specialized')) continue
      if (!['stable-default', 'stable', 'prerelease'].includes(release.role))
        throw Error('Unsupported release role')
      if (!Array.isArray(release.target_models) || !release.target_models.length) throw Error('Missing target_models')
      for (const id of release.target_models) {
        if (!validModel(id)) throw Error('Invalid model ID')
        // Prefer the stable mapping if a model is in more than one channel.
        if (release.role === 'prerelease') models[id] ??= 'compatibility'
        else models[id] = 'verify'
      }
    }
    return { updated: manifest.updated_at, models }
  },
  valid(data) {
    if (typeof data?.updated !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.updated) ||
        !Number.isFinite(Date.parse(data.updated)) ||
        new Date(data.updated).toISOString().slice(0, 10) !== data.updated ||
        !data.models || typeof data.models !== 'object' || Array.isArray(data.models)) return false
    const rows = Object.entries(data.models)
    return rows.length > 0 && rows.length <= 128 && rows.every(([id, feature]) =>
      validModel(id) && (feature === 'verify' || feature === 'compatibility'))
  },
  equivalent: (a, b) => isDeepStrictEqual(a.models, b.models),
  accepts(next, current) {
    return (!current || next.updated >= current.updated) && Date.parse(next.updated) <= Date.now() + 86400_000
  },
}
