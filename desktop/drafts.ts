import type { DatabaseSync } from 'node:sqlite'
import type { DraftImage } from './shared.js'
import type { Attachments } from './attachments.js'

type DraftWrite = { text: string; images?: DraftImage[]; version: string }

// Drafts are local to the desktop. Keep full images out of State, agent history,
// and the mobile API. Typing should never rewrite a large image blob.
export class Drafts {
  constructor(private db: DatabaseSync, private attachments: Attachments) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS drafts (task TEXT PRIMARY KEY, version TEXT, text TEXT);
      CREATE TABLE IF NOT EXISTS draft_images (task TEXT PRIMARY KEY, images TEXT);
    `)
  }

  load(id: string) {
    const row = this.db.prepare('SELECT version, text FROM drafts WHERE task=?').get(id)
    const data = this.db.prepare('SELECT images FROM draft_images WHERE task=?').get(id)
    return { version: row?.version ?? '', text: row?.text ?? '', images: data ? JSON.parse(String(data.images)) : [] }
  }

  save(id: string, { text, images, version }: DraftWrite) {
    if (typeof version !== 'string' || !version || version.length > 64 ||
        typeof text !== 'string' || text.length > 256000) throw Error('草稿格式无效或超过 256000 字。')
    if (images !== undefined) this.attachments.validate(images)
    this.db.exec('BEGIN')
    try {
      if (images?.length) this.db.prepare('INSERT OR REPLACE INTO draft_images VALUES (?,?)').run(id, JSON.stringify(images))
      else if (images) this.db.prepare('DELETE FROM draft_images WHERE task=?').run(id)
      if (text || this.db.prepare('SELECT 1 FROM draft_images WHERE task=?').get(id))
        this.db.prepare('INSERT OR REPLACE INTO drafts VALUES (?,?,?)').run(id, version, text)
      else this.db.prepare('DELETE FROM drafts WHERE task=?').run(id)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  remove(id: string, version?: string) {
    if (version !== undefined && !this.db.prepare('SELECT 1 FROM drafts WHERE task=? AND version=?').get(id, version)) return
    this.db.prepare('DELETE FROM draft_images WHERE task=?').run(id)
    this.db.prepare('DELETE FROM drafts WHERE task=?').run(id)
  }
}
