import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { zipSync, strToU8 } from 'fflate'
import { MemPalace } from '../build/memPalace.js'
import { Engine } from '../build/engine.js'
import { offline } from './offline.mjs'

function fixture(t) {
  const dir = mkdtempSync(resolve('build/mp-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
function memory(t) {
  const db = new DatabaseSync(':memory:')
  const m = new MemPalace(db, '', () => ({ enabled: true, autoSave: false }))
  t.after(() => {
    m.close()
    db.close()
  })
  return m
}
const note = (content, wing = 'one') => ({ wing, room: 'general', content, kind: 'note' })
test('default-on upgrades, deliberate opt-out and desktop boundary', async t => {
  const dir = fixture(t),
    root = offline(dir, ['modern'])
  const open = () => new Engine(dir, root, process.execPath, () => {})
  const close = e => {
    e.shutdown()
    e.db.close()
  }
  let e = open()
  assert.deepEqual(e.state.memPalace, { enabled: true, autoSave: false })
  await assert.rejects(e.command('memPalace', { action: 'team', op: 'host', wing: 'chat', label: 'test' }))
  await e.command('memPalace', { action: 'settings', enabled: false, autoSave: false }, true)
  close(e)
  e = open()
  assert.equal(e.state.memPalace.enabled, false)
  await assert.rejects(e.command('memPalace', { action: 'team', op: 'host', wing: 'chat', label: 'test' }, true))
  close(e)
})
test('graph uses word boundaries and distinguishes open intervals with different starts', t => {
  const g = memory(t).graph
  const edge = { subject: 'US', predicate: 'uses', object: 'Dollars' }
  g.add('one', { ...edge, validFrom: '2099-01-01' })
  assert.equal(g.add('one', { ...edge, validFrom: '2020-01-01' }).duplicate, false)
  assert.equal(g.recall('one', 'adjust button').length, 0)
  assert.equal(g.recall('one', 'US currency').length, 1)
  assert.equal(g.recall('one', '查看US货币').length, 1)
})

test('graph validity, provenance, duplicate facts, directional walks, cycles and project boundaries', async t => {
  const m = memory(t),
    g = m.graph
  const edge = {
    subject: 'Alice',
    predicate: 'Works At',
    object: '上海',
    validFrom: '2022-12-01',
    source: 'notes',
    confidence: 0.8,
  }
  const { id } = g.add('one', edge)
  g.entity('one', { name: 'ALICE', type: 'person', properties: '{"role":"developer"}' })
  assert.equal(g.add('one', edge).duplicate, true)
  assert.throws(() => g.end('one', id, '2020-01-02'))
  assert.throws(() => g.end('one', id, '2023-01-01', { ...edge, confidence: 2, object: '北京' }))
  assert.equal(g.query('one', { entity: 'alice' }).active, 1)
  g.end('one', id, '2023-01-01', { ...edge, object: '北京' })
  const before = g.query('one', {
    entity: '上海',
    direction: 'in',
    predicate: 'works at',
    asOf: '2022-12-31T23:59:59Z',
  })
  assert.equal(before.rows[0].id, id)
  const after = g.query('one', { entity: 'alice', asOf: '2023-01-01' })
  assert.deepEqual(
    after.rows.map(r => r.object),
    ['北京'],
  )
  assert.equal(after.candidates[0].type, 'person')
  assert.equal(g.query('one', { entity: 'alice', history: true }).matches, 2)
  g.add('one', { subject: '北京', predicate: 'country', object: 'China' })
  g.add('one', { subject: 'China', predicate: 'knows', object: 'Alice' })
  g.add('two', { ...edge, object: 'private' })
  assert.deepEqual(
    g.query('one', { entity: 'ALICE', target: 'china', hops: 3, direction: 'out' }).rows.map(r => r.object),
    ['北京', 'China'],
  )
  assert.equal(g.query('one', { entity: 'alice', hops: 4 }).matches, 3)
  const prompt = await m.recall({ project: 'one' }, 'Alice')
  assert.match(prompt, /北京/)
  assert.doesNotMatch(prompt, /上海|private/)
  const old = g.add('one', { subject: 'Apple', predicate: 'type', object: 'fruit', validTo: '2020-01-01' })
  assert.equal(g.query('one', { entity: 'Apple', asOf: '2020-01-01T21:00:00Z' }).rows[0].id, old.id)
  assert.equal(g.query('one', { entity: 'Apple', asOf: '2020-01-02' }).matches, 0)
})
test('upstream SQLite graph import is idempotent and atomic', t => {
  const file = join(fixture(t), 'kg.db'),
    src = new DatabaseSync(file)
  src.exec(`CREATE TABLE entities(id,name,type,properties);
    INSERT INTO entities VALUES('a','Alice','person','{}'),('b','Bob','person','{}');
    CREATE TABLE triples(subject,predicate,object,valid_from,source_file,source_drawer_id,confidence);
    INSERT INTO triples VALUES('a','knows','b','2019-01-01','notes','drawer',0.9)`)
  const g = memory(t).graph
  assert.equal(g.importFile('one', file).added, 1)
  assert.equal(g.importFile('one', file).duplicate, 1)
  assert.equal(g.query('one', {}).rows[0].drawer, 'drawer')
  src.exec("INSERT INTO triples VALUES('a','owns','bad',null,null,null,1)")
  assert.throws(() => g.importFile('two', file))
  assert.equal(g.query('two', {}).total, 0)
  src.close()
})
test('incremental recursive mining, ignore rules, parsing, ownership, sync and cancellation', async t => {
  const dir = fixture(t),
    m = memory(t),
    miner = m.miner
  mkdirSync(join(dir, 'docs'))
  const file = (name, text) => writeFileSync(join(dir, name), text)
  file('.gitignore', 'private/\n*.bak.txt')
  file('docs/.gitignore', 'omit.txt')
  mkdirSync(join(dir, 'private'))
  for (const name of ['private/secret.md', 'a.bak.txt', 'docs/omit.txt', '.env.local', 'credentials.json'])
    file(name, 'bad')
  symlinkSync(join(dir, 'private/secret.md'), join(dir, 'leak.md'))
  file('docs/guide.md', 'Apple fruit.\n'.repeat(220))
  file('manual.txt', 'manual note')
  await m.save({ ...note('manual note'), room: 'docs', kind: 'file' })
  file('talk.jsonl', '{"role":"tool","content":"private tool output"}\n{"role":"user","content":"first user"}')
  const scan = () => miner.preview('one', '', dir)
  const run = async (prune = false) => miner.run((await scan()).id, prune)
  const first = await run()
  assert.equal(first.files, 3)
  assert.equal(first.failed, 0)
  assert.ok(first.added >= 3)
  assert.equal((await run()).unchanged, 3)
  assert.equal((await m.list({ query: 'private' })).matches, 0)
  file('omit-this.md', 'personal')
  const selection = await scan()
  const files = miner.files(selection.id, 'one', 0)
  await miner.run(selection.id, false, [files.indexOf('omit-this.md')])
  assert.equal((await m.list({ query: 'personal' })).matches, 0)
  rmSync(join(dir, 'omit-this.md'))
  file('docs/guide.md', '新文档')
  assert.ok((await run()).retired >= 2)
  assert.doesNotMatch(await m.recall({ project: 'one' }, 'Apple'), /fruit/)
  rmSync(join(dir, 'manual.txt'))
  rmSync(join(dir, 'docs/guide.md'))
  assert.equal((await run()).stale, 2)
  assert.equal((await run(true)).retired, 1)
  assert.equal((await m.list({ query: 'manual' })).rows[0].ended, null)
  const { id } = await scan()
  miner.cancel(id)
  await assert.rejects(miner.run(id, false))
})
test('worker extracts local office documents, EPUB and RTF; malformed files are isolated', async t => {
  const m = memory(t),
    dir = fixture(t)
  const docs = {
    'a.docx': ['word/document.xml', '<w:p><w:t>Word text</w:t></w:p>'],
    'b.pptx': ['ppt/slides/slide1.xml', '<a:p><a:t>Slide text</a:t></a:p>'],
    'c.xlsx': ['xl/worksheets/sheet1.xml', '<row><c><v>345</v></c></row>'],
    'd.epub': ['book.xhtml', '<html><p>Book text</p></html>'],
  }
  for (const [name, [path, text]] of Object.entries(docs))
    writeFileSync(join(dir, name), zipSync({ [path]: strToU8(text) }))
  writeFileSync(join(dir, 'e.rtf'), '{\\rtf1 Test text}')
  const pdf = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    '4 0 obj << /Length 37 >> stream',
    'BT /F1 12 Tf 10 50 Td (Sample) Tj ET',
    'endstream endobj',
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    'trailer << /Root 1 0 R /Size 6 >>',
    '%%EOF',
  ]
  writeFileSync(join(dir, 'text.pdf'), pdf.join('\n'))
  writeFileSync(join(dir, 'bad.pdf'), 'malformed document')
  const result = await m.miner.run((await m.miner.preview('one', '', dir)).id, false)
  assert.equal(result.failed, 1, JSON.stringify(result.errors))
  assert.equal(result.added, 6)
  assert.deepEqual((await m.list({})).rows.map(r => r.content).sort(), [
    '345',
    'Book text',
    'Sample',
    'Slide text',
    'Test text',
    'Word text',
  ])
})
test('native chat batch excludes tool output, subagents, automation and other projects', async t => {
  const m = memory(t)
  const task = {
    id: 't',
    role: 'worker',
    project: 'one',
    title: 'example',
    messages: [
      { role: 'user', text: 'hello' },
      { role: 'tool', text: 'private' },
    ],
  }
  const preview = await m.miner.preview('one', '', [
    task,
    { ...task, parent: 'p' },
    { ...task, project: 'two' },
    { ...task, github: {} },
  ])
  assert.equal(preview.files, 1)
  const result = await m.miner.run(preview.id, false)
  assert.equal(result.added, 1)
  assert.doesNotMatch((await m.list({})).rows[0].content, /private/)
})
test('three TLS replicas converge across offline edits, exact artifacts, explicit snapshots and reconnects', async t => {
  const a = memory(t),
    b = memory(t),
    c = memory(t)
  const host = () => a.team.host('one', a.team.status('one').rooms[0]?.id, 'team', '127.0.0.1')
  await host()
  const { id, invites } = a.team.status('one')
  await b.team.join('two', invites[0], 'team')
  await c.team.join('three', invites[0], 'team')
  const event = {
    kind: 'task',
    author: 'alice',
    body: 'ship',
    recipient: 'Bob',
    done: 'green',
    branch: 'x',
    base: 'abc',
  }
  a.team.append('one', id, event)
  const saved = await a.save(note('远端快照 original'))
  await a.save(note('远端快照 secret'))
  a.team.append('one', id, { author: 'Alice', kind: 'memory' }, a.drawer(saved.id))
  await b.team.refresh('two', id)
  assert.equal(b.team.status('two').total, 2)
  assert.equal(await b.recall({ project: 'two' }, '远端快照'), '远端快照')
  b.team.allow('two', id, true)
  const prompt = await b.recall({ project: 'two' }, '远端快照')
  assert.match(prompt, /original/)
  assert.doesNotMatch(prompt, /secret/)
  assert.equal(await b.recall({ project: 'three' }, '远端快照'), '远端快照')
  assert.throws(() => a.team.append('one', id, { kind: 'memory', author: 'A' }, note('private', 'two')))
  const artifact = '  test patch\n  '
  b.team.stop()
  b.team.select('two', id, 'team')
  b.team.append('two', id, { author: 'Bob', kind: 'patch', artifact })
  c.team.append('three', id, { author: 'C', kind: 'ack', status: 'done', thread: a.team.status('one').origin + ':1' })
  a.team.stop()
  await host()
  const code = a.team.status('one').invites[0]
  c.team.stop()
  await c.team.join('three', code, 'team')
  await b.team.join('two', code, 'team')
  await c.team.refresh('three', id)
  for (const [m, wing] of [
    [a, 'one'],
    [b, 'two'],
    [c, 'three'],
  ]) {
    const state = m.team.status(wing)
    assert.equal(state.total, 4)
    assert.equal(state.events.find(e => e.kind === 'patch').artifact, artifact)
  }
})
test('predicate normalization checks the preview, preserves provenance and uses one boundary', t => {
  const g = memory(t).graph
  const row = { subject: 'A', predicate: 'works at', object: 'B', drawer: 'origin', confidence: 0.4 }
  g.add('one', row)
  const preview = g.normalize('one', 'works at', 'employer')
  g.add('one', { ...row, subject: 'C' })
  assert.throws(() => g.normalize('one', 'works at', 'employer', preview.ids))
  const { ids } = g.normalize('one', 'works at', 'employer')
  assert.equal(g.normalize('one', 'works at', 'employer', ids).changed, 2)
  const rows = g.query('one', { history: true }).rows
  const [boundary] = rows.map(r => r.validTo).filter(Boolean)
  assert.equal(g.query('one', { asOf: boundary, predicate: 'employer' }).matches, 2)
  assert.equal(g.query('one', { asOf: boundary, predicate: 'works at' }).matches, 0)
  assert.ok(rows.every(r => r.drawer === 'origin' && r.confidence === 0.4))
})

test('a guest can relay events between otherwise disconnected devices', async t => {
  const a = memory(t),
    b = memory(t),
    c = memory(t)
  await a.team.host('one', '', 'group', '127.0.0.1')
  const { id, invites } = a.team.status('one')
  await b.team.join('two', invites[0], 'relay')
  await b.team.relay('two', id, '127.0.0.1')
  await c.team.join('three', b.team.status('two').invites[0], 'group')
  a.team.append('one', id, { author: 'A', kind: 'message', body: 'test' })
  await b.team.refresh('two', id)
  await c.team.refresh('three', id)
  assert.equal(c.team.status('three').events[0].body, 'test')
  a.pause()
  assert.equal(a.team.status('one').mode, 'offline')
})
