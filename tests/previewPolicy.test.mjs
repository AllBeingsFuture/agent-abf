import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localAddress, localPage, pageLabel, logLine, viewRect, validateProfile } from '../build/previewPolicy.js'

test('preview accepts only loopback web pages and can resolve relative links', () => {
  assert.equal(localAddress('localhost:5173'), 'http://localhost:5173/')
  assert.equal(localAddress('https://[::1]:3333'), 'https://[::1]:3333/')
  assert.equal(localPage('/sub', 'http://127.0.0.1:8080')?.href, 'http://127.0.0.1:8080/sub')
  for (const bad of ['file:///tmp/example', 'https://example.org', 'data:text/html,hello',
      'http://localhost.invalid', 'http://u:p@localhost/', 'http://[::2]/', 'https://127.0.0.1@invalid.test/']) {
    assert.equal(localPage(bad), undefined)
    assert.throws(() => localAddress(bad))
  }
})

test('metadata excludes credentials, fragments and URL parameters; diagnostics are bounded', () => {
  const address = 'https://user:private@localhost:3456/path?token=private#secret'
  assert.equal(pageLabel(address), 'https://localhost:3456/path')
  assert.doesNotMatch(logLine('request ' + address + ' Authorization: Bearer hidden'), /hidden|private|secret/)
  assert.ok(logLine('a'.repeat(1000)).length <= 500)
})

test('native view respects zoom, clips the window edges and rejects invalid rectangles', () => {
  const rect = { x: 4, y: 10, width: 300, height: 90 }
  assert.deepEqual(viewRect(rect, [400, 400], 1.5), { x: 6, y: 15, width: 394, height: 135 })
  for (const invalid of [{ x: -1 }, { y: NaN }, { width: 0 }, { height: Infinity }, { x: 401 }])
    assert.throws(() => viewRect({ ...rect, ...invalid }, [400, 400], 1))
})

test('named profiles use short human-readable labels', () => {
  assert.equal(validateProfile('项目 A-123'), '项目 A-123')
  for (const name of ['', '../etc', ' 账号', 'z'.repeat(33), 'a\nb'])
    assert.throws(() => validateProfile(name))
})
