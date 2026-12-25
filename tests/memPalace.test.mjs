import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Engine } from '../build/engine.js'
import { MemPalace } from '../build/memPalace.js'
import { offline, removeOffline } from './offline.mjs'

const note = (content, wing = 'alpha') => ({ wing, room: 'notes', kind: 'note', content })
const task = { project: 'alpha', role: 'worker', title: 'demo' }

function memory(t, model = '') {
  const db = new DatabaseSync(':memory:')
  const settings = { enabled: true, autoSave: false }
  const m = new MemPalace(db, model, () => settings)
  t.after(() => { m.close(); db.close() })
  return { m, settings }
}

function recalledRows(prompt) {
  const line = prompt.split('\n').find(line => line.startsWith('[{'))
  return line ? JSON.parse(line) : []
}

test('known matches leave space for the next relevant drawer', async t => {
  const { m } = memory(t)
  for (let i = 0; i < 5; i++) await m.save(note('routing destination ' + i))
  const selected = new Set()
  const first = recalledRows(await m.recall(task, 'routing', 'routing', { selected }))
  const second = recalledRows(await m.recall(task, 'routing', 'routing', { known: selected }))
  assert.equal(first.length, 4)
  assert.equal(second.length, 1)
  assert.equal(new Set([...first, ...second].map(row => row.id)).size, 5)
})

test('recall ignores conversational filler but leaves stored history searchable', async t => {
  const { m } = memory(t)
  await m.save(note('Hello, thanks!'))
  await m.save(note('We can help you with CSS gradients.'))
  await m.save(note('我的支付账号已经更新'))
  for (const query of ['Hello, thanks!', 'Can you please tell me about PostgreSQL connection pooling?', '我的秘密测试编号是多少？']) {
    assert.equal(await m.recall(task, query), query)
  }
  assert.equal((await m.list({ query: 'Hello, thanks!' })).matches, 1)
  await m.save(note('PostgreSQL connection pooling uses PgBouncer.'))
  assert.match(await m.recall(task, 'Can you please tell me about PostgreSQL connection pooling?'), /PgBouncer/)
})

test('one rare lexical overlap cannot bypass evidence for a longer recall query', async t => {
  const { m } = memory(t)
  await m.save(note('galactic muffins'))
  for (let i = 0; i < 8; i++) await m.save(note('ordinary archive entry ' + i))
  const query = 'galactic database migration rollback'
  assert.equal(await m.recall(task, query), query)
  assert.equal((await m.list({ query })).matches, 1)
  await m.save(note('database migration rollback uses a backup'))
  const prompt = await m.recall(task, query)
  assert.match(prompt, /uses a backup/)
  assert.doesNotMatch(prompt, /muffins/)
})

test('recall deduplicates across categories and scopes before filling its four slots', async t => {
  const { m } = memory(t)
  const content = 'deployment region is Tokyo'
  await m.save(note(content, 'global'))
  const local = await m.save(note(content))
  await m.save({ ...note('  deployment  region is Tokyo\n'), room: 'imported' })
  for (const detail of ['rollback uses a backup', 'requires approval', 'uses staging'])
    await m.save(note('deployment ' + detail))
  const rows = recalledRows(await m.recall(task, 'deployment'))
  assert.equal(rows.length, 4)
  assert.equal(rows.filter(row => /Tokyo/.test(row.content)).length, 1)
  const selected = rows.find(row => /Tokyo/.test(row.content))
  assert.equal(selected.scope, 'project')
  assert.ok(m.drawer(local.id))
  assert.equal((await m.list({})).total, 6)
})

test('recall includes provenance and places long excerpts around meaningful query words', async t => {
  const { m } = memory(t)
  const saved = await m.save({ ...note('my '.repeat(400) + 'PostgreSQL listens on port 5432.'), source: 'Database setup' })
  const query = 'What is my PostgreSQL port?'
  const prompt = await m.recall(task, query)
  const [row] = recalledRows(prompt)
  assert.equal(row.id, saved.id)
  assert.equal(row.source, 'Database setup')
  assert.equal(row.kind, 'note')
  assert.equal(row.updated, m.drawer(saved.id).updated)
  assert.equal(row.truncated, true)
  assert.match(row.content, /port 5432/)
  assert.ok(row.content.length <= 750)
  assert.ok(prompt.endsWith(query))
})

test('automatic checkpoints preserve speaker attribution and remain within the storage limit', async t => {
  const { m, settings } = memory(t)
  settings.autoSave = true
  await m.checkpoint(task, 'Which editor do I use?', 'I think it is Cedar.')
  const rows = recalledRows(await m.recall(task, 'editor'))
  assert.equal(rows[0].kind, 'checkpoint')
  assert.equal(rows[0].source, task.title)
  assert.equal(rows[0].content, 'User:\nWhich editor do I use?\n\nAssistant:\nI think it is Cedar.')
  await m.checkpoint(task, 'q'.repeat(9000), 'a'.repeat(23000))
  assert.ok((await m.list({})).rows.every(row => row.content.length <= 32000))
})

test('project + shared recall, Chinese text, expiry, privacy and no model fallback', async t => {
  const { m, settings } = memory(t)
  const { id } = await m.save(note('支付方式默认微信支付。'))
  assert.equal((await m.save(note('支付方式默认微信支付。'))).duplicate, true)
  await m.save(note('支付方式不允许跨项目显示。', 'beta'))
  await m.save(note('支付方式需要用户确认。', 'global'))
  const query = '支付方式'
  const prompt = await m.recall(task, query)
  assert.match(prompt, /微信支付/)
  assert.match(prompt, /用户确认/)
  assert.doesNotMatch(prompt, /跨项目/)
  assert.ok(prompt.endsWith(query))
  assert.equal(await m.recall(task, '/status ' + query), '/status ' + query)
  assert.equal(await m.recall({ ...task, github: {} }, query), query)
  m.expire(id)
  assert.doesNotMatch(await m.recall(task, query), /微信支付/)
  assert.equal((await m.list({ query })).matches, 3)
  settings.enabled = false
  assert.equal(await m.recall(task, query), query)
})

test('editing, related drawers, deletion transaction and opt-in checkpoints', async t => {
  const { m, settings } = memory(t)
  await m.checkpoint(task, 'question', 'response')
  assert.equal((await m.list({})).total, 0)
  settings.autoSave = true
  await m.checkpoint(task, 'question', 'response')
  await m.checkpoint({ ...task, parent: 'agent' }, 'hidden', 'hidden')
  const page = await m.list({})
  assert.equal(page.total, 1)
  const a = page.rows[0].id
  const { id: b } = await m.save(note('a decision'))
  m.link(a, b, 'supports')
  await m.save({ ...note('new text'), id: b })
  assert.equal(m.related(a)[0].content, 'new text')
  assert.throws(() => m.remove([a, 'missing']))
  assert.equal(m.related(b)[0].id, a)
  m.remove([b])
  assert.equal(m.related(a).length, 0)
})

test('abf injects selected memory without MCP, persists settings and keeps original chat history', async t => {
  const dir = mkdtempSync(resolve('build/memory test-'))
  const log = join(dir, 'requests')
  const root = offline(dir, ['--record', log, 'modern'])
  const open = () => new Engine(dir, root, process.execPath, () => {})
  let engine = open()
  function close() { engine.shutdown(); engine.db.close() }
  t.after(() => { close(); return removeOffline(dir) })
  const settings = { action: 'settings', enabled: true, autoSave: false }
  await assert.rejects(engine.command('memPalace', settings))
  await engine.command('memPalace', settings, true)
  await engine.command('memPalace', { action: 'save', ...note('apple cider', 'chat') }, true)
  close()
  engine = open()
  for (const agent of ['codex', 'claude']) {
    const chat = engine.create('chat', agent, 'test', 'apple')
    await engine.run(chat)
    assert.equal(chat.messages[0].text, 'apple')
  }
  const calls = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(calls.filter(c => c.method === 'session/new').map(c => c.params.mcpServers), [[], []])
  assert.deepEqual(calls.filter(c => c.method === 'session/prompt').map(c => c.params.prompt[0].text.includes('apple cider')), [true, true])
  assert.ok(!JSON.stringify(engine.state.memPalace).includes('cider'))
})

const model = resolve('build/memory-model')
for (const withModel of [false, true]) test('short follow-ups use the nearest user topic and avoid incidental matches · ' +
  (withModel ? 'MiniLM' : 'FTS'), { skip: withModel && !existsSync(join(model, 'model_quantized.onnx')) }, async t => {
  const { m } = memory(t, withModel ? model : '')
  for (const content of ['修复语音设置布局。', '修复手机图片预览。', '修复 Git 推送权限。', '修复窗口滚动重叠。',
    '上下文归档默认保留预览。', '登录方式改为指纹。']) await m.save(note(content))
  if (withModel) assert.equal((await m.list({})).indexed, 6)
  assert.equal(await m.recall(task, '修复一下吧'), '修复一下吧')
  const generic = '在排查一下。还有修复的点没 如果没有。就继续修复'
  assert.equal(await m.recall(task, generic), generic)
  assert.match(await m.recall(task, '上下文'), /上下文归档/)
  await m.save(note('C++ 模块使用 CMake'))
  assert.match(await m.recall(task, 'C++'), /CMake/)
  const messages = [{ role: 'user', text: '修复登录' }, { role: 'agent', text: '修复语音设置' },
    { role: 'user', text: '修复一下吧' }]
  for (const text of ['修复登录', '修复一下吧']) {
    const prompt = await m.prepare({ ...task, messages, pending: text }, text, text)
    assert.match(prompt, /指纹/)
    assert.doesNotMatch(prompt, /语音|手机图片|推送权限|窗口滚动/)
    assert.ok(prompt.endsWith(text))
  }
  assert.ok((await m.list({ query: '修复' })).matches >= 4)
})

test('active memory dedup resets after compaction and reconnect, with updates and auto-saved turns', async t => {
  const dir = mkdtempSync(resolve('build/memory-context-'))
  const log = join(dir, 'requests')
  const engine = new Engine(dir, offline(dir, ['--record', log, 'modern']), process.execPath, () => {})
  t.after(() => { engine.shutdown(); engine.db.close(); return removeOffline(dir) })
  await engine.command('memPalace', { action: 'settings', enabled: true, autoSave: true }, true)
  const m = engine.memPalace
  const record = await m.save(note('登录方式改为指纹', 'chat'))
  const chat = engine.create('chat', 'codex', 'test', '修复登录')
  const run = async text => {
    if (text) {
      chat.pending = text
      chat.messages.push({ role: 'user', text })
      chat.phase = 'queued'
    }
    await engine.run(chat)
    assert.equal(chat.phase, 'review', chat.error)
    return readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .findLast(r => r.method === 'session/prompt').params.prompt[0].text
  }
  assert.match(await run(), /指纹/)
  assert.equal(await run('修复一下吧'), '修复一下吧')
  await m.save({ ...note('登录方式改为扫码', 'chat'), id: record.id })
  assert.match(await run('登录'), /扫码/)
  assert.equal(await run('登录'), '登录')
  await run('activity-test')
  assert.match(await run('登录'), /扫码/)
  engine.release(chat.id)
  assert.match(await run('登录'), /扫码/)
  assert.ok((await m.list({ wing: 'chat' })).rows.some(row => row.kind === 'checkpoint'))
})

test('automatic memory respects remaining context, including JSON quoting, without truncating the request', async t => {
  const { m } = memory(t)
  for (let i = 0; i < 4; i++) await m.save(note('登录 ' + i + ' ' + '引号"\\'.repeat(170)))
  const query = '登录'
  const text = '请处理登录问题' + '保留原文'.repeat(50)
  const prompt = await m.recall(task, text, query)
  assert.ok(prompt.endsWith(text))
  assert.match(prompt, /引号/)
  assert.ok(Buffer.byteLength(prompt) - Buffer.byteLength(text) <= 1200 * 3)
  assert.equal(await m.recall({ ...task, contextUsage: { used: 127900, size: 128000 } }, text, query), text)
  const long = '原始要求'.repeat(3000) + '保留最后一句'
  assert.equal(await m.recall(task, long, query), long)
})

test('packaged MiniLM computes local embeddings and permits semantic search', {
  skip: !existsSync(join(model, 'model_quantized.onnx')),
}, async t => {
  const { m } = memory(t, model)
  await m.save(note('The kitten is sleeping on the blue pillow.'))
  await m.save(note('The car is in a parking garage.'))
  const result = await m.list({ query: 'A cat sleeps on a cushion' })
  assert.equal(result.indexed, 2)
  assert.equal(result.semantic, true)
  assert.match(result.rows[0].content, /kitten/)
})

test('explicit saves and versioned facts preserve history and never follow links outside the project', async t => {
  const { m } = memory(t)
  const pending = '记住：支付方式默认使用微信'
  const record = await m.prepare({ ...task, pending, messages: [{ role: 'user', text: pending }] }, pending, pending)
  assert.match(record, /has saved/)
  assert.match(await m.recall(task, '这个项目用什么支付方式？'), /默认使用微信/)
  const { id } = await m.save({ ...note('support email v1'), kind: 'fact' })
  const next = await m.save({ ...note('support email v2'), kind: 'fact', id })
  assert.notEqual(id, next.id)
  assert.ok(m.related(next.id)[0].ended)
  const privateNote = await m.save(note('other private detail', 'beta'))
  m.link(next.id, privateNote.id, 'alias')
  const recall = await m.recall(task, 'support email')
  assert.match(recall, /email v2/)
  assert.doesNotMatch(recall, /email v1|private detail/)
})

test('explicit global and local saves span new sessions without widening automatic or existing notes', async t => {
  const dir = mkdtempSync(resolve('build/memory scope-'))
  const root = offline(dir, ['modern'])
  const start = () => new Engine(dir, root, process.execPath, () => {})
  let e = start()
  const close = () => { e.shutdown(); e.db.close() }
  t.after(() => { close(); return removeOffline(dir) })
  const capture = async (project, text, expected, duplicate = false) => {
    const message = { role: 'user', text }
    const turn = { ...task, project, pending: text, messages: [message] }
    const prompt = await e.memPalace.prepare(turn, text, text)
    assert.ok(prompt.endsWith(text))
    assert.equal(message.text, text)
    assert.deepEqual(message.memorySaved, { scope: expected, duplicate })
    await e.memPalace.checkpoint(turn, text, 'acknowledged')
    return prompt
  }
  await e.command('memPalace', {action:'settings',enabled:true,autoSave:true}, true)
  await e.memPalace.save(note('原有项目格式：旧版'))
  assert.match(await capture('alpha', '记住：默认格式为蓝色', 'global'), /global memory/)
  await capture('beta', '请记住: 默认格式为蓝色', 'global', true)
  assert.match(await capture('alpha', '项目记住：默认格式为红色', 'project'), /this project only/)
  assert.match(await capture('chat', '项目记住：默认格式为白色', 'chat'), /standalone chats only/)
  await capture('chat', 'remember: preferred editor is Orchid', 'global')
  await capture('beta', 'project remember: preferred editor is Cedar', 'project')
  await e.memPalace.checkpoint(task, '默认格式如何配置', '仅本项目保留')
  await e.memPalace.checkpoint({ ...task, project: 'chat' }, '默认格式怎么变更', '仅独立聊天保留')
  close()
  e = start()
  const m = e.memPalace
  assert.equal((await m.list({})).total, 8)
  assert.deepEqual((await m.list({ wing: 'global' })).rows.map(r => r.content).sort(), ['preferred editor is Orchid', '默认格式为蓝色'])
  const recall = project => m.recall({ ...task, project }, '默认格式')
  const alpha = await recall('alpha')
  assert.match(alpha, /红色.*蓝色/s)
  assert.match(alpha, /仅本项目保留/)
  assert.doesNotMatch(alpha, /白色|仅独立聊天保留/)
  const chat = await recall('chat')
  assert.match(chat, /白色.*蓝色/s)
  assert.match(chat, /仅独立聊天保留/)
  assert.doesNotMatch(chat, /红色|仅本项目保留/)
  const beta = await recall('beta')
  assert.match(beta, /蓝色/)
  assert.doesNotMatch(beta, /旧版|红色|白色|保留/)
  assert.match(await m.recall({ ...task, project: 'beta' }, 'preferred editor'), /Cedar.*Orchid/s)
})

test('only a direct user command can save, including when the message has quoted references', async t => {
  const { m, settings } = memory(t)
  const { withQuotes } = await import('../build/prompts.js')
  const message = {role:'user', text:'记住：示例偏好', quotes:['记住：引用内容不能保存']}
  const pending = withQuotes(message.text, message.quotes)
  const turn = { ...task, pending, messages:[message] }
  for (const extra of [{parent:'other'}, {scheduleId:'x'}, {github:{}}, {pending:'synthetic'}]) {
    await m.prepare({...turn, ...extra}, pending, message.text)
  }
  settings.enabled = false
  await m.prepare(turn, pending, message.text)
  settings.enabled = true
  assert.equal((await m.list({})).total, 0)
  await m.prepare(turn, pending, message.text)
  assert.deepEqual((await m.list({})).rows.map(row=>row.content), ['示例偏好'])
  assert.equal(message.memorySaved.scope,'global')
})

test('live memory commands use the same scope rules and preserve the original user message', async t => {
  const dir = mkdtempSync(resolve('build/memory steering-'))
  const log = join(dir, 'requests')
  const e = new Engine(dir, offline(dir, ['--record', log, '--steering']), process.execPath, () => {})
  t.after(() => { e.shutdown(); e.db.close(); return removeOffline(dir) })
  const chat = e.create('chat','codex','demo','steer-test')
  const run = e.run(chat)
  const text = '记住：常用编辑器是月光'
  await e.command('send', {id:chat.id,text,images:[{data:'/9j/AA==',preview:'data:image/jpeg;base64,/9j/AA=='}]}, true)
  await run
  assert.equal(chat.phase,'review',chat.error)
  const message = chat.messages.find(m=>m.text===text)
  assert.deepEqual(message.memorySaved, {scope:'global',duplicate:false})
  const calls = readFileSync(log, 'utf8').trim().split('\n').map(line=>JSON.parse(line))
  assert.match(calls.find(c=>c.method==='_session/steering').params.prompt[0].text, /global memory/)
  assert.match(await e.memPalace.recall(task,'常用编辑器'), /月光/)
})

test('both scopes keep their best direct hit in a crowded recall, with local context first', async t => {
  const { m } = memory(t, model)
  const text = '记住：我的秘密测试编号是 Blue-June'
  await m.prepare({ ...task, pending: text, messages: [{ role: 'user', text }] }, text, text)
  for (const content of ['这次测试结果是多少？', '测试集大小是多少？', '测试编号是自动生成的', '登录时的测试手机号是随机值', '我的本地服务器端口是多少？']) {
    await m.save({ ...note(content, 'chat'), kind: 'checkpoint' })
  }
  const question = '我的秘密测试编号是多少？'
  const chat = { ...task, project: 'chat' }
  assert.match(await m.recall(chat, question), /Blue-June/)
  const local = await m.save(note('我的秘密测试编号是 Green-May', 'chat'))
  const other = await m.save(note('unrelated linked information', 'chat'))
  m.link(local.id, other.id, 'linked')
  for (let i = 0; i < 3; i++) m.graph.add('chat', {subject:'测试编号',predicate:'type',object:'example-'+i})
  const prompt = await m.recall(chat, question)
  assert.match(prompt, /"scope":"chat".*Green-May.*"scope":"global".*Blue-June/s)
  assert.equal(prompt.match(/"scope":/g).length, 4)
  const remote = await m.recall({ ...task, project: 'beta' }, question)
  assert.match(remote, /Blue-June/)
  assert.doesNotMatch(remote, /Green-May|example-|linked/)
})
