import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { DraftImage, StoredImage } from './shared.js'

// Keep the sent image until session deletion. Only thumbnails travel with state.
export class Attachments {
  constructor(private db: DatabaseSync) {
    db.exec('CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, task TEXT, data BLOB)')
  }
  validate(images: DraftImage[] = []) {
    if (!Array.isArray(images) || images.length > 4 || images.some((image) =>
      typeof image?.preview !== 'string' || image.preview.length > 100000 ||
      !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(image.preview) ||
      typeof image.data !== 'string' || image.data.length > 12000000 ||
      !/^(?:\/9j\/|iVBORw0KGgo)[A-Za-z0-9+/]+=*$/.test(image.data)
    )) throw Error('图片格式或大小无效。')
    return images
  }
  store(task: string, images: DraftImage[] = []): StoredImage[] | undefined {
    if (!images.length) return
    const insert = this.db.prepare('INSERT INTO attachments VALUES (?,?,?)')
    return images.map(({ data, preview }) => {
      const id = randomUUID()
      insert.run(id, task, Buffer.from(data, 'base64'))
      return { id, preview }
    })
  }
  get(task: string, id: string) {
    const row = this.db.prepare('SELECT data FROM attachments WHERE task=? AND id=?').get(task, id)
    return row ? Buffer.from(row.data as Uint8Array).toString('base64') : null
  }
  load(task: string, images: StoredImage[] = []) {
    return images.map(({ id }) => {
      const data = this.get(task, id)
      if (!data) throw Error('未找到图片，请重新添加。')
      return data
    })
  }
  remove(task: string, images: StoredImage[] = []) {
    for (const { id } of images)
      this.db.prepare('DELETE FROM attachments WHERE task=? AND id=?').run(task, id)
  }
}
