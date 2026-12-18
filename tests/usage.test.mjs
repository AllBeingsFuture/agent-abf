import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { UsageLedger } from '../build/usage.js'

test('daily usage distinguishes missing figures, model switches and local dates without double counting', ctx => {
  const db = new DatabaseSync(':memory:')
  ctx.after(() => db.close())
  const ledger = new UsageLedger(db)
  const tokens = {
    inputTokens: 3, outputTokens: 5, cachedReadTokens: 2, cachedWriteTokens: 1,
    totalTokens: 11, thoughtTokens: 4,
  }
  const now = new Date(2026, 0, 1, 10)
  ledger.record('task', 'a', 'fast', tokens, new Date(2025, 11, 31, 23))
  ledger.record('task', 'a', 'fast', tokens, now)
  ledger.record('task', 'a', 'fast', tokens, now)
  ledger.record('task', 'a', 'fast', undefined, now)
  ledger.record('task', 'a', 'other', tokens, now)
  ledger.record('other', 'b', undefined, { ...tokens, totalTokens: NaN }, now)
  const { rows, dates } = ledger.report(1, now)
  assert.deepEqual(dates, ['2026-01-01'])
  assert.equal(rows.length, 3)
  assert.deepEqual({ ...rows.find(r => r.model === 'fast') }, {
    day: dates[0], task: 'task', agent: 'a', model: 'fast', calls: 3, reported: 2,
    total: 22, input: 6, output: 10, reads: 4, writes: 2,
  })
  assert.equal(rows.find(r => r.agent === 'b').reported, 0)
  assert.equal(ledger.report(7, now).rows.length, 4)
  assert.throws(() => ledger.report(-1))
  ledger.remove('task')
  assert.equal(ledger.report(90, now).rows.length, 1)
})
