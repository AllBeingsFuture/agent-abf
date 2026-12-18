import test from 'node:test'
import assert from 'node:assert/strict'
import { TaskAwake } from '../build/awake.js'

test('one sleep assertion only for active work on AC, released on thermal, battery, stop and disable', () => {
  const active = new Set()
  let next = 0
  const awake = new TaskAwake({
    start(type) { assert.equal(type, 'prevent-app-suspension'); active.add(next); return next++ },
    stop: id => active.delete(id),
    isStarted: id => active.has(id),
  })
  assert.equal(awake.sync(false, true, false, 'nominal'), 'off')
  assert.equal(awake.sync(true, false, false, 'nominal'), 'idle')
  assert.equal(awake.sync(true, true, true, 'nominal'), 'battery')
  assert.equal(next, 0)
  for (const [enabled, running, battery, thermal, expected] of [
    [true, true, true, 'nominal', 'battery'], [true, true, false, 'serious', 'hot'],
    [true, true, false, 'critical', 'hot'], [true, false, false, 'nominal', 'idle'],
    [false, true, false, 'nominal', 'off'],
  ]) {
    const previous = next
    for (let i = 0; i < 3; i++) assert.equal(awake.sync(true, true, false, 'nominal'), 'active')
    assert.equal(active.size, 1)
    assert.equal(next, previous + 1)
    assert.equal(awake.sync(enabled, running, battery, thermal), expected)
    assert.equal(active.size, 0)
  }
})

test('an unavailable platform never reports success', () => {
  const awake = new TaskAwake({ start() { throw Error('failed') } })
  assert.equal(awake.sync(true, true, false, 'nominal'), 'unavailable')
  assert.equal(awake.sync(false, false, false, 'nominal'), 'off')
})
