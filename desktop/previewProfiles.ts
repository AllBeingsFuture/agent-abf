import { session } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateProfile } from './previewPolicy.js'

// Only names and opaque partition IDs are indexed here. Chromium owns the actual site data.
export class PreviewProfiles {
  private file: string
  private names = new Map<string, string>()
  private removing = new Set<string>()
  constructor(dir: string) {
    this.file = join(dir, 'preview-profiles.json')
    if (!existsSync(this.file)) return
    try {
      const entries = JSON.parse(readFileSync(this.file, 'utf8'))
      for (const [name, id] of entries)
        if (typeof id === 'string' && /^[\da-f-]{36}$/.test(id)) this.names.set(validateProfile(name), id)
    } catch {
      // Keep normal previews usable even if the profile index needs repair.
      this.unreadable = true
    }
  }
  private unreadable = false
  private save(entries: Map<string, string>) {
    if (this.unreadable) throw Error('无法读取浏览器档案列表，请检查 preview-profiles.json。')
    writeFileSync(this.file + '.tmp', JSON.stringify([...entries]), { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
    this.names = entries
  }
  list() {
    return [...this.names.keys()]
  }
  select(name: string) {
    if (name === '') return
    validateProfile(name)
    if (this.removing.has(name)) throw Error('正在删除此档案。')
    if (!this.names.has(name)) this.save(new Map(this.names).set(name, randomUUID()))
  }
  session(name: string) {
    if (!name) return session.fromPartition('abf-preview-' + randomUUID(), { cache: false })
    const id = this.names.get(name)
    if (!id || this.removing.has(name)) throw Error('浏览器档案不可用。')
    return session.fromPartition('persist:abf-preview-' + id)
  }
  async remove(name: string) {
    validateProfile(name)
    const storage = this.session(name)
    this.removing.add(name)
    try {
      await storage.clearData()
      await storage.clearAuthCache()
      const next = new Map(this.names)
      next.delete(name)
      this.save(next)
    } finally {
      this.removing.delete(name)
    }
  }
}
