import type { DatabaseSync } from 'node:sqlite'
import { validateQuotes, type DraftImage } from './shared.js'
import type { Attachments } from './attachments.js'

type DraftWrite = { quotes?: string[]; text: string; images?: DraftImage[]; version: string }

// Drafts are local to the desktop. Keep full images out of State and agent history.
// Typing should never rewrite a large image blob.
export class Drafts {
  constructor(private db: DatabaseSync, private attachments: Attachments) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS draft_quotes (task TEXT PRIMARY KEY, data TEXT);
      CREATE TABLE IF NOT EXISTS drafts (task TEXT PRIMARY KEY, version TEXT, text TEXT);
      CREATE TABLE IF NOT EXISTS draft_images (task TEXT PRIMARY KEY, images TEXT);
    `)
  }

  load(id: string) {
    const row = this.db.prepare('SELECT version, text FROM drafts WHERE task=?').get(id)
    const data = this.db.prepare('SELECT images FROM draft_images WHERE task=?').get(id)
    const saved = this.db.prepare('SELECT data FROM draft_quotes WHERE task=?').get(id)
    return { ...(saved && { quotes: JSON.parse(String(saved.data)) }), version: row?.version ?? '', text: row?.text ?? '', images: data ? JSON.parse(String(data.images)) : [] }
  }

  save(id: string, { text, images, quotes, version }: DraftWrite) {
    if (typeof version !== 'string' || !version || version.length > 64 ||
        typeof text !== 'string' || text.length > 256000) throw Error('草稿格式无效或超过 256000 字。')
    validateQuotes(quotes)
    if (images !== undefined) this.attachments.validate(images)
    this.db.exec('BEGIN')
    try {
      if (images?.length) this.db.prepare('INSERT OR REPLACE INTO draft_images VALUES (?,?)').run(id, JSON.stringify(images))
      else if (images) this.db.prepare('DELETE FROM draft_images WHERE task=?').run(id)
      if (quotes?.length) this.db.prepare('INSERT OR REPLACE INTO draft_quotes VALUES (?,?)').run(id, JSON.stringify(quotes))
      else if (quotes) this.db.prepare('DELETE FROM draft_quotes WHERE task=?').run(id)
      if (text || this.db.prepare('SELECT 1 FROM draft_quotes WHERE task=?').get(id) || this.db.prepare('SELECT 1 FROM draft_images WHERE task=?').get(id))
        this.db.prepare('INSERT OR REPLACE INTO drafts VALUES (?,?,?)').run(id, version, text)
      else this.db.prepare('DELETE FROM drafts WHERE task=?').run(id)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  hasVersion(id: string, version: string) {
    return !!this.db.prepare('SELECT 1 FROM drafts WHERE task=? AND version=?').get(id, version)
  }

  remove(id: string, version?: string) {
    if (version !== undefined && !this.hasVersion(id, version)) return
    this.db.prepare('DELETE FROM draft_quotes WHERE task=?').run(id)
    this.db.prepare('DELETE FROM draft_images WHERE task=?').run(id)
    this.db.prepare('DELETE FROM drafts WHERE task=?').run(id)
  }
}
