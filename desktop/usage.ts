import type { DatabaseSync } from 'node:sqlite'
import type { ReportedTokens, UsageRow } from './usageTypes.js'

function localDate(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0')
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-')
}

const valid = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0

// One aggregate per local day and task/model, independent of the streaming
// transcript. The adapter's total is authoritative: reasoning can overlap output.
export class UsageLedger {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS usage_daily (
      day TEXT, task TEXT, agent TEXT, model TEXT, calls INTEGER, reported INTEGER,
      total INTEGER, input INTEGER, output INTEGER, reads INTEGER, writes INTEGER,
      PRIMARY KEY(day, task, agent, model)
    );
    CREATE INDEX IF NOT EXISTS usage_task ON usage_daily(task)`)
  }
  record(task: string, agent: string, model: string | undefined, usage?: ReportedTokens, now = new Date()) {
    const known = usage && valid(usage.totalTokens) && valid(usage.inputTokens) && valid(usage.outputTokens)
    const count = (n?: number | null) => known && valid(n) ? n : 0
    this.db.prepare(`INSERT INTO usage_daily VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(day, task, agent, model) DO UPDATE SET
      calls = calls + 1, reported = reported + excluded.reported, total = total + excluded.total,
      input = input + excluded.input, output = output + excluded.output,
      reads = reads + excluded.reads, writes = writes + excluded.writes`).run(
        localDate(now), task, agent, model?.slice(0, 512) ?? '', Number(!!known),
        count(usage?.totalTokens), count(usage?.inputTokens), count(usage?.outputTokens),
        count(usage?.cachedReadTokens), count(usage?.cachedWriteTokens))
  }
  report(days: number, now = new Date()) {
    if (![1, 7, 30, 90].includes(days)) throw Error('请选择有效的统计范围。')
    const dates = Array.from({ length: days }, (_, i) => {
      const date = new Date(now)
      date.setDate(now.getDate() - days + 1 + i)
      return localDate(date)
    })
    const rows = this.db.prepare('SELECT * FROM usage_daily WHERE day BETWEEN ? AND ? ORDER BY day')
      .all(dates[0], dates[days - 1]) as UsageRow[]
    return { dates, rows }
  }
  remove(id: string) {
    this.db.prepare('DELETE FROM usage_daily WHERE task=?').run(id)
  }
}
