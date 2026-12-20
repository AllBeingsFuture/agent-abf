import test from 'node:test'
import assert from 'node:assert/strict'
import { mediaKind, replyTarget } from '../build/replyLinks.js'

test('media previews use the decoded file extension, ignoring fragments and query strings', () => {
  assert.equal(mediaKind(replyTarget('media/cover%201.PNG?rev=3').path), 'image')
  assert.equal(mediaKind(replyTarget('file:///workspace/demo.Mp4#t=10').path), 'video')
  assert.equal(mediaKind('media/capture.mov'), 'video')
  assert.equal(mediaKind('media/cover.png.md'), undefined)
  assert.equal(mediaKind('report.pdf'), undefined)
})

test('reply links preserve web queries and decode workspace filenames', () => {
  for (const url of ['https://example.org/a?q=1#details', 'http://localhost:3000/'])
    assert.deepEqual(replyTarget(url), { url })
  assert.deepEqual(replyTarget('./build/ui-check/typography.png'), { path: 'build/ui-check/typography.png' })
  assert.deepEqual(replyTarget('file:///workspace/%E5%9B%BE%201.png'), { path: '/workspace/图 1.png' })
  assert.deepEqual(replyTarget('/workspace/src/main.ts:42:1'), { path: '/workspace/src/main.ts' })
  assert.deepEqual(replyTarget('src/main.ts#L12'), { path: 'src/main.ts' })
})

test('reply links ignore malformed targets, unsupported protocols and parent paths', () => {
  for (const href of [null, '', '#heading', '//example.org', 'https://', 'https://user:pass@example.org',
    'data:text/plain,abc', 'javascript:alert(1)', 'file://host/test', 'custom://app', '%zz',
    '../file', 'doc/%2e%2e/file', 'photo%00.png']) assert.equal(replyTarget(href), undefined, href)
})
