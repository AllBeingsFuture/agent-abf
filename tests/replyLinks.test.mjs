import test from 'node:test'
import assert from 'node:assert/strict'
import { mediaKind, replyFileAction, replyTarget } from '../build/replyLinks.js'

test('reply file actions use the decoded target and keep executable links identifiable', () => {
  const action = href => replyFileAction(replyTarget(href).path)
  assert.equal(action('./启动%20工具.COMMAND?rev=3#run'), 'run')
  assert.equal(action('file:///workspace/Build/Test.app/'), 'run')
  assert.equal(action('cover.PNG'), 'image')
  assert.equal(action('demo.mov'), 'video')
  assert.equal(replyFileAction('output.png', true), 'open')
  for (const name of ['report.pdf', 'notes.md', 'guide.docx', 'data.xlsx', 'slides.pptx', 'table.csv',
    'page.HTML', 'audio.mp3', 'clip.m4a', 'sound.wav', 'archive.zip', 'install.dmg', 'install.pkg'])
    assert.equal(action(name), 'open', name)
  for (const name of ['src/app.ts:20', 'test.py', 'build.sh', 'main.swift', 'config.yml', 'config.json',
    '.env', 'settings.toml', 'Makefile', 'test.command.bak', 'index.html.js', 'unknown.xyz'])
    assert.equal(action(name), 'quickLook', name)
})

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

test('reply links resolve root filenames with line and optional column numbers', () => {
  assert.deepEqual(replyTarget('README.md:13'), { path: 'README.md' })
  assert.deepEqual(replyTarget('./index.html:4:1#L4'), { path: 'index.html' })
  assert.deepEqual(replyTarget('tsconfig.desktop.json%3A10%3A2'), { path: 'tsconfig.desktop.json' })
})

test('reply links ignore malformed targets, unsupported protocols and parent paths', () => {
  for (const href of [null, '', '#heading', '//example.org', 'https://', 'https://user:pass@example.org',
    'data:text/plain,abc', 'javascript:alert(1)', 'file://host/test', 'custom://app', '%zz',
    'javascript:1', 'tel:123', 'custom.name://app', 'README.md:abc', 'README.md:1:2:3',
    '../file', 'doc/%2e%2e/file', '/workspace/hidden.command/.', 'photo%00.png']) assert.equal(replyTarget(href), undefined, href)
})
