import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { Engine } from '../build/engine.js'
import { transcript } from '../build/history.js'

test('history uses read-only replay from the selected project, binds preview and defers prompts', async ctx => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-history-'))
  const e = new Engine(dir, process.cwd(), process.execPath, () => {})
  ctx.after(async () => {
    e.shutdown()
    for (let i = 0; i < 100 && e.jobs.size; i++) await wait(20)
    e.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const path = join(dir, 'project')
  mkdirSync(path)
  const project = await e.command('add', { path })
  for (const name of ['compatible', 'legacy'])
    await e.command('adapter', { name, exe: process.execPath, args: [resolve('tests/fake.mjs'), name === 'compatible' ? '--history' : ''] })
  const agent = e.state.agents.at(-2).id
  const probe = await e.command('probe', { id: agent })
  for (const field of ['load', 'images', 'history', 'steering', 'systemPrompt']) assert.equal(probe[field], true)
  const legacy = await e.command('probe', { id: e.state.agents.at(-1).id })
  for (const field of ['history', 'steering', 'systemPrompt']) assert.equal(legacy[field], false)
  const call = (action, extra) => e.command('history', { action, project, agent, ...extra }, true)
  await assert.rejects(e.command('history', { action: 'list', project, agent }))
  await assert.rejects(call('list', { agent: e.state.agents.at(-1).id }), /只读历史/)
  const list = await call('list')
  assert.equal(list.length, 1)
  assert.equal(list[0].title, '接口改版')
  assert.equal(list[0].source, undefined)
  const key = list[0].key
  await assert.rejects(call('preview', { key: 'other' }), /不可用/)
  const preview = await call('preview', { key })
  assert.deepEqual(preview.messages.map(m => m.text), ['检查接口', '已完成检查。'])
  assert.equal(e.state.tasks.length, 0)
  assert.equal(e.probes.size, 0)
  const input = { key, token: preview.token, context: true }
  await assert.rejects(call('copy', { ...input, token: 'changed' }), /过期/)
  const task = e.task(await call('copy', input))
  await assert.rejects(call('copy', input), /过期/)
  assert.equal((await call('list'))[0].imported, true)
  assert.equal(task.phase, 'done')
  assert.equal(task.session, undefined)
  assert.equal(task.cwd, '')
  assert.equal(task.workflow.codexMode, 'workspace-write')
  for (const op of ['resume', 'fresh']) await assert.rejects(e.command(op, { id: task.id }), /先输入新消息/)
  assert.equal(e.jobs.size, 0)
  const sent = []
  e.connect = async () => ({ send: async text => { sent.push(text) } })
  await e.command('send', { id: task.id, text: '检查遗漏' })
  for (let i = 0; i < 100 && e.jobs.size; i++) await wait(20)
  assert.equal(task.phase, 'review')
  assert.match(sent[0], /检查接口.*已完成检查。.*Current request.*检查遗漏/s)
  assert.equal(task.handoff, undefined)
})

test('transcript drops non-text updates and bounds a single long response and the total turn count', () => {
  const t = transcript('a')
  t.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'ignored' } })
  assert.throws(t.result)
  t.update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'X'.repeat(100000) } })
  assert.equal(t.result().messages[0].text.length, 64000)
  for (let i = 0; i < 200; ++i) t.update({
    sessionUpdate: i % 2 ? 'user_message_chunk' : 'agent_message_chunk', content: { type: 'text', text: String(i) },
  })
  assert.equal(t.result().messages.length, 100)
  assert.equal(t.result().messages.at(-1).text, '199')
  assert.equal(t.result().clipped, true)
})
