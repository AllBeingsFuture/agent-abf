import type { ResourceState, Snapshot } from './shared.js'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

// Only normalized, locally understood data goes into the app state. No paths,
// prompt text, or executable content are resolved from a downloaded manifest.
export type ResourceSource<T> = {
  url: string
  parse: (raw: unknown) => T
  valid: (data: T) => boolean
  accepts: (candidate: T, current?: T) => boolean
  equivalent?: (a: T, b: T) => boolean
}

const hour = 3600_000
const limit = 512 * 1024
class InvalidResource extends Error {}

function checksum(revision: string, data: unknown) {
  return createHash('sha256').update(JSON.stringify([revision, data])).digest('hex')
}

async function boundedJson(response: Response) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new InvalidResource()
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw new InvalidResource()
    }
    chunks.push(value)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

// Verify the Git blob ID over the exact bytes returned by the fixed HTTPS
// Contents endpoint. The blob ID checks consistency, not publisher identity.
export async function fetchResource<T>(source: ResourceSource<T>, current?: Snapshot<T>, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(15000)
  const response = await fetch(source.url, {
    redirect: 'error', credentials: 'omit',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: current ? { 'If-None-Match': '"' + current.revision + '"' } : {},
  })
  if (current && response.status === 304) return current
  if (!response.ok) {
    await response.body?.cancel()
    throw Error('HTTP ' + response.status)
  }
  const body = await boundedJson(response)
  try {
    if (body?.encoding !== 'base64' || typeof body.content !== 'string') throw new InvalidResource()
    const bytes = Buffer.from(body.content, 'base64')
    const revision = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
    if (bytes.length !== body.size || revision !== body.sha) throw new InvalidResource()
    const data = source.parse(JSON.parse(bytes.toString('utf8')))
    if (!source.valid(data) || !source.accepts(data, current?.data)) throw new InvalidResource()
    return { data, revision, checksum: checksum(revision, data) }
  } catch {
    throw new InvalidResource('Invalid or incompatible resource')
  }
}

export class ResourceUpdater<T> {
  private pending?: { controller: AbortController; automatic: boolean; promise: Promise<void> }
  private timer?: NodeJS.Timeout

  constructor(
    private source: ResourceSource<T>,
    private read: () => ResourceState<T>,
    private commit: (next: ResourceState<T>) => void,
    private enabled: () => boolean,
  ) {}

  // Called before the first state is published, including offline starts.
  recover() {
    const state = this.read()
    const valid = (s?: Snapshot<T>) => !!s && /^[a-f0-9]{40}$/.test(s.revision) &&
      s.checksum === checksum(s.revision, s.data) && this.source.valid(s.data)
    if (!state.current && !state.previous) return
    if (!valid(state.current)) {
      this.commit({ automatic: state.automatic, current: valid(state.previous) ? state.previous : undefined,
        result: 'recovered' })
    } else if (state.previous && !valid(state.previous)) {
      this.commit({ ...state, previous: undefined })
    }
  }

  start() {
    if (this.timer) return
    this.timer = setInterval(() => this.poll(), 5 * 60_000).unref()
    this.poll()
  }

  stop() {
    clearInterval(this.timer)
    this.timer = undefined
    this.cancel()
  }

  private cancel() {
    this.pending?.controller.abort()
    this.pending = undefined
  }

  poll() {
    const state = this.read()
    if (!this.timer || !this.enabled() || state.automatic === false) {
      if (this.pending?.automatic) this.cancel()
      return
    }
    const age = Date.now() - (state.checkedAt ?? 0)
    const retry = state.result === 'failed' || state.result === 'incompatible'
    if (state.checkedAt && age >= 0 && age < (retry ? hour : 6 * hour)) return
    void this.check(true).catch(error => console.warn('无法保存资源更新状态', error))
  }

  setAutomatic(value: boolean) {
    if (typeof value !== 'boolean') throw Error('无效的自动更新设置。')
    this.commit({ ...this.read(), automatic: value })
    this.poll()
  }

  check(automatic = false) {
    if (this.pending) {
      if (!automatic) this.pending.automatic = false
      return this.pending.promise
    }
    const controller = new AbortController()
    const promise = this.refresh(controller.signal).finally(() => {
      if (this.pending?.controller === controller) this.pending = undefined
    })
    this.pending = { controller, automatic, promise }
    return promise
  }

  private async refresh(signal: AbortSignal) {
    const { current } = this.read()
    let next: Snapshot<T>
    try {
      next = await fetchResource(this.source, current, signal)
    } catch (error) {
      if (!signal.aborted) this.commit({ ...this.read(), checkedAt: Date.now(),
        result: error instanceof InvalidResource || error instanceof SyntaxError ? 'incompatible' : 'failed' })
      return
    }
    if (signal.aborted) return
    const state = { ...this.read(), checkedAt: Date.now() }
    // Metadata-only edits advance the HTTP validator without evicting the
    // last different, usable configuration from the rollback slot.
    const same = current && (this.source.equivalent ?? isDeepStrictEqual)(current.data, next.data)
    this.commit({ ...state, current: next, previous: same ? state.previous : current,
      result: same ? 'current' : 'updated' })
  }
}
