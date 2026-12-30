import { offline, removeOffline } from './offline.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { Engine } from '../build/engine.js'
import { sessionPolicyVersion } from '../build/prompts.js'
import { finishHeld, until } from './agentFixture.mjs'

test('a live chat reports prompt activity without publishing reasoning or carrying it into the next prompt', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-activity-'))
  const engine = new Engine(dir, offline(dir), process.execPath, () => {})
  ctx.after(async () => {
    engine.shutdown()
    await until(() => !engine.jobs.size)
    engine.db.close()
    await removeOffline(dir)
  })
  const text = '长消息'.repeat(2000) + ' reasoning-hold-test'
  const id = await engine.command('chat', { agent: 'codex', text })
  const task = engine.task(id)
  const activity = () => engine.command('modelActivity', { id }, true)
  const current = () => engine.links.get(id)?.modelActivity
  const update = (update, sessionId = 'test') => engine.links.get(id).child.stdin.write(JSON.stringify({
    jsonrpc: '2.0', method: '_fixture/update', params: { sessionId, update },
  }) + '\n')
  await until(() => current()?.kind === 'reasoning')
  const first = await activity()
  assert.deepEqual(first, { kind: 'reasoning', at: first.at })
  assert.ok(first.at >= task.messages[0].turn.started)
  assert.deepEqual(task.messages.map(m => m.text), [text])
  assert.doesNotMatch(JSON.stringify(engine.state), /private fixture thought/)
  assert.equal(await engine.command('modelActivity', { id: 'other' }, true), undefined)
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'wrong chat' } }, 'other')
  update({ sessionUpdate: 'tool_call', toolCallId: 'tool', title: 'test', status: 'completed' })
  await until(() => current()?.kind === 'work')
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'another thought' } })
  await until(() => current()?.kind === 'reasoning' && current().at > first.at)
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial ' } })
  await until(() => current()?.kind === 'reply')
  finishHeld(engine, task)
  await until(() => !engine.jobs.size)
  assert.equal(await activity(), undefined)
  assert.deepEqual(task.messages.filter(m => m.role === 'agent').map(m => m.text), ['partial local result'])
  await engine.command('send', { id, text: 'hold-test' })
  await until(() => current()?.kind === 'waiting')
  await engine.command('stop', { id }, true)
  assert.equal(await activity(), undefined)
})

test('independent chats have no workspace and retain separate session management', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-chats-'))
  const engine = new Engine(dir, offline(dir), process.execPath, () => {})
  ctx.after(() => {
    engine.shutdown()
    engine.db.close()
    return removeOffline(dir)
  })
  const agent = engine.state.agents[0]
  const chat = async text => engine.task(await engine.command('chat', { agent: agent.id, text }))
  const a = engine.task(await engine.command('chat', { agent: agent.id, text: 'first', team: true }))
  assert.equal(a.role, 'worker')
  assert.equal(a.auto, undefined)
  assert.equal(a.manual, undefined)
  const b = await chat('second')
  const change = (action, extra = {}) => engine.command('session', { id: b.id, action, ...extra })
  await assert.rejects(change('delete', { confirm: b.id }), /等待当前任务/)
  assert.equal(engine.state.projects.length, 0)
  assert.equal(engine.project('chat').path, '')
  for (const t of [a, b]) {
    assert.equal(t.cwd, '')
    assert.equal(t.branch, '')
    assert.equal(await engine.command('path', { id: t.id }), '')
    await assert.rejects(engine.command('fileList', { id: t.id }), /工作目录不可用/)
    await assert.rejects(engine.command('fileReferences', { id: t.id }, true), /工作目录不可用/)
  }
  assert.equal(existsSync(resolve(dir, 'chats')), false)
  assert.equal(existsSync(resolve(dir, 'trees')), false)
  for (let i = 0; i < 160 && engine.jobs.size; i++)
    await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(b.messages.at(-1).text, 'local result')
  await change('rename', { title: '  renamed  ' })
  assert.equal(b.title, 'renamed')
  await assert.rejects(change('rename', { title: ' ' }))
  await change('pin')
  assert.equal(b.pinned, true)
  const link = engine.links.get(b.id)
  await change('fold')
  assert.equal(b.archived, true)
  assert.equal(b.pinned, false)
  assert.equal(link.closed, true)
  assert.ok(engine.hasLiveSession(a))
  await assert.rejects(change('pin'), /恢复/)
  await change('restore')
  await change('pin')
  assert.equal(b.pinned, true)
  await assert.rejects(change('delete', { confirm: b.id }))
  await change('archive')
  assert.equal(b.archived, true)
  await assert.rejects(engine.command('send', { id: b.id, text: 'next' }))
  await change('restore')
  assert.equal(b.archived, false)
  await change('archive')
  await assert.rejects(change('delete'))
  await change('delete', { confirm: b.id })
  assert.throws(() => engine.task(b.id))
  assert.equal(existsSync(resolve(dir, 'chats')), false)
  assert.equal(engine.task(a.id), a)
  assert.equal(engine.state.lastSeq, b.seq)
})

for (const mode of ['modern', 'legacy', 'resume-only']) {
  test('old project sessions refresh application policy once without losing their session · ' + mode, async ctx => {
    const dir = mkdtempSync(resolve(tmpdir(), 'abf-policy-update-'))
    const log = resolve(dir, 'requests')
    const root = offline(dir, ['--record', log, mode])
    let engine = new Engine(dir, root, process.execPath, () => {})
    ctx.after(() => { engine.shutdown(); engine.db.close(); return removeOffline(dir) })
    const project = await engine.command('add', { path: dir })
    const t = engine.create(project, 'codex', 'existing', '', 'worker', {
      codexMode: 'agent-full-access', workerRules: '仅部署到测试服务器',
    })
    const oldVersion = mode === 'resume-only' ? undefined : 9
    Object.assign(t, { session: 'test', cwd: dir, phase: 'review', sessionPolicyVersion: oldVersion })
    const id = t.id
    // Connecting for settings must not mark an unsent legacy update as delivered.
    await engine.connect(t, true)
    assert.equal(t.sessionPolicyVersion, oldVersion)
    engine.release(id)
    async function send(text) {
      await engine.command('send', { id, text })
      for (let i = 0; i < 200 && engine.jobs.size; i++) await new Promise(resolve => setTimeout(resolve, 25))
      assert.equal(engine.task(id).phase, 'review', engine.task(id).error)
      assert.equal(engine.task(id).session, 'test')
      assert.equal(engine.task(id).sessionPolicyVersion, sessionPolicyVersion)
    }
    await send('我已授权部署')
    engine.shutdown()
    engine.db.close()
    engine = new Engine(dir, root, process.execPath, () => {})
    assert.equal(engine.task(id).sessionPolicyVersion, sessionPolicyVersion)
    await send('继续')
    const requests = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const starts = requests.filter(r => ['session/new', 'session/load', 'session/resume'].includes(r.method))
    assert.equal(starts.length, 3)
    assert.ok(starts.every(r => r.method === (mode === 'resume-only' ? 'session/resume' : 'session/load')))
    const texts = requests.filter(r => r.method === 'session/prompt').map(r => r.params.prompt[0].text)
    assert.equal(texts.length, 2)
    assert.equal(texts[1], '继续')
    const policies = mode === 'modern' ? starts.map(r => r.params.systemPrompt.content[0].text) : [texts[0]]
    for (const policy of policies) {
      assert.match(policy, /already authorized SSH, remote deployment, publishing/)
      assert.match(policy, /try a permitted CLI or API for the underlying task/)
      assert.match(policy, /Keep replies concise by default/)
      assert.match(policy, /Outside PR workflows, default to main for commits/)
      assert.match(policy, /commit the requested changes and push to the same head without separate confirmation/)
      assert.match(policy, /仅部署到测试服务器/)
      assert.doesNotMatch(policy, /Work only in the current directory|No other publishing/)
    }
    if (mode === 'modern') assert.equal(texts[0], '我已授权部署')
    else {
      assert.match(texts[0], /^Updated abf application instructions follow/)
      assert.ok(texts[0].endsWith('\n\n我已授权部署'))
    }
  })

  test('fixed instructions stay out of follow-ups and restored chats · ' + mode, async ctx => {
    const dir = mkdtempSync(resolve(tmpdir(), 'abf-prompts-'))
    const log = resolve(dir, 'requests')
    const engine = new Engine(dir, offline(dir), process.execPath, () => {})
    ctx.after(() => {
      engine.shutdown()
      engine.db.close()
      return removeOffline(dir)
    })
    const agent = engine.state.agents[0]
    engine.root = offline(dir, ['--record', log, mode])
    const id = await engine.command('chat', { agent: agent.id, text: '你好' })
    async function finished() {
      for (let i = 0; i < 200 && engine.jobs.size; i++)
        await new Promise(resolve => setTimeout(resolve, 25))
      assert.equal(engine.task(id).phase, 'review')
    }
    await finished()
    await engine.command('send', { id, text: '??' })
    await finished()
    engine.release(id)
    await engine.command('send', { id, text: '继续' })
    await finished()
    const requests = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const starts = requests.filter(r => ['session/new', 'session/load', 'session/resume'].includes(r.method))
    assert.deepEqual(starts.map(r => r.method), ['session/new', mode === 'resume-only' ? 'session/resume' : 'session/load'])
    assert.equal(starts[1].params.sessionId, 'test')
    assert.ok(isAbsolute(starts[0].params.cwd))
    assert.equal(starts[0].params.cwd, starts[1].params.cwd)
    assert.equal(engine.task(id).cwd, '')
    assert.equal(existsSync(resolve(dir, 'chats')), false)
    const texts = requests.filter(r => r.method === 'session/prompt').map(r => r.params.prompt[0].text)
    assert.deepEqual(texts.slice(1), ['??', '继续'])
    if (mode === 'modern') {
      assert.equal(texts[0], '你好')
      for (const { params } of starts) {
        assert.equal(params.systemPrompt.mode, 'append')
        assert.match(params.systemPrompt.content[0].text, /standalone chat.*original paths/)
        assert.doesNotMatch(params.systemPrompt.content[0].text, /Work only in|isolated Git worktree/)
      }
    } else {
      assert.match(texts[0], /standalone chat.*original paths.*\n\n你好$/)
      assert.doesNotMatch(texts[0], /Work only in|isolated Git worktree/)
      assert.ok(starts.every(r => !r.params.systemPrompt))
    }
  })
}

test('folder references stay in the message, not a checkout or a permission grant', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-chat-paths-'))
  const engine = new Engine(dir, offline(dir, [], ['codex']), process.execPath, () => {})
  ctx.after(() => { engine.shutdown(); engine.db.close(); return removeOffline(dir) })
  const folder = resolve(dir, 'Desktop', 'agent-abf')
  mkdirSync(folder, { recursive: true })
  const text = 'Reference paths\n' + JSON.stringify(folder) + '\n修改原文件'
  const chat = mode => engine.command('chat', { agent: 'codex', text, mode })
  await assert.rejects(chat('write'), /权限模式/)
  const first = await chat()
  const workspace = await chat('workspace-write')
  const read = await chat('read-only')
  const full = await chat('agent-full-access')
  for (let i = 0; i < 200 && engine.jobs.size; i++) await new Promise(resolve => setTimeout(resolve, 25))
  for (const [id, expected] of [[first, 'agent'], [workspace, 'workspace-write'], [read, 'read-only'], [full, 'agent-full-access']]) {
    const t = engine.task(id)
    assert.equal(t.phase, 'review', t.error)
    assert.equal(t.cwd, '')
    assert.equal(t.controls.find(c => c.kind === 'mode').value, expected)
    assert.ok(t.messages.at(-1).text.endsWith(text))
  }
  assert.deepEqual(engine.state.projects, [])
  assert.equal(existsSync(resolve(dir, 'chats')), false)
})

test('Claude permissions are explicit, confirmed before sending, and scoped to one desktop conversation', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-claude-mode-'))
  const log = resolve(dir, 'requests')
  const root = offline(dir, ['--record', log, 'modern', '--claude-modes'])
  const engine = new Engine(dir, root, process.execPath, () => {})
  ctx.after(() => { engine.shutdown(); engine.db.close(); return removeOffline(dir) })
  const data = { agent: 'claude', text: 'hello', claudeMode: 'bypassPermissions' }
  const current = id => engine.task(id).controls.find(c => c.kind === 'mode').value
  await assert.rejects(engine.command('chat', data), /权限模式/)
  await assert.rejects(engine.command('chat', { ...data, agent: 'codex' }, true), /权限模式/)
  const id = await engine.command('chat', data, true)
  const change = mode => engine.command('chatMode', { id, mode }, true)
  await assert.rejects(change('auto'), /正在执行/)
  for (let i = 0; i < 160 && engine.jobs.size; i++) await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(engine.task(id).phase, 'review', engine.task(id).error)
  const requests = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(requests.slice(0, 3).map(r => r.method), ['session/new', 'session/set_config_option', 'session/prompt'])
  assert.equal(requests[1].params.value, 'bypassPermissions')
  assert.equal(current(id), 'bypassPermissions')
  await assert.rejects(change('agent-full-access'), /权限模式/)
  for (const mode of ['default', 'plan', 'auto', 'acceptEdits']) {
    await change(mode)
    assert.equal(current(id), mode)
  }
  engine.release(id)
  await engine.connect(engine.task(id), true)
  assert.equal(current(id), 'acceptEdits')
  assert.equal(engine.task(id).workflow.codexMode, 'agent')
  const other = engine.create('chat', 'claude', 'default', '')
  await engine.connect(other, true)
  assert.equal(current(other.id), 'auto')
  const project = await engine.command('add', { path: dir })
  const blank = await engine.command('create', { ...data, project, text: '' }, true)
  assert.equal(engine.task(blank).claudeMode, 'bypassPermissions')
  await engine.command('chatMode', { id: blank }, true)
  assert.equal(engine.task(blank).claudeMode, undefined)
  await engine.command('chatMode', { id: blank, mode: 'bypassPermissions' }, true)
  await engine.connect(engine.task(blank), true)
  assert.equal(current(blank), 'bypassPermissions')
  engine.task(blank).controls.find(c => c.kind === 'mode').value = 'plan'
  engine.release(blank)
  await engine.connect(engine.task(blank), true)
  assert.equal(current(blank), 'plan')
  engine.links.get(id).setControl = async () => ({ controls: engine.task(id).controls })
  await assert.rejects(change('bypassPermissions'), /未确认/)
  assert.equal(engine.task(id).claudeMode, 'acceptEdits')
  assert.equal(engine.hasLiveSession(engine.task(id)), false)
  engine.root = offline(dir, ['--modes'])
  await assert.rejects(change('bypassPermissions'), /不可用/)
  assert.equal(engine.task(id).claudeMode, 'acceptEdits')
})

test('standalone Codex permission changes reach the idle session and survive restart without changing defaults', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-chat-mode-'))
  const root = offline(dir, [], ['codex'])
  const open = () => new Engine(dir, root, process.execPath, () => {})
  let engine = open()
  ctx.after(() => { engine.shutdown(); engine.db.close(); return removeOffline(dir) })
  const chat = () => engine.command('chat', { agent: 'codex', text: 'hello' })
  const id = await chat()
  const change = mode => engine.command('chatMode', { id, mode }, true)
  const current = id => engine.task(id).controls.find(c => c.kind === 'mode').value
  async function finish() {
    for (let i = 0; i < 200 && engine.jobs.size; i++) await new Promise(resolve => setTimeout(resolve, 25))
    assert.equal(engine.task(id).phase, 'review', engine.task(id).error)
  }
  await assert.rejects(change('agent-full-access'), /正在执行/)
  await finish()
  const link = engine.links.get(id)
  const count = engine.task(id).messages.length
  await assert.rejects(change('write'), /权限模式/)
  for (const mode of ['workspace-write', 'read-only', 'agent', 'agent-full-access']) {
    await change(mode)
    assert.equal(current(id), mode)
    assert.equal(engine.task(id).workflow.codexMode, mode)
    assert.equal(engine.links.get(id), link)
  }
  assert.equal(engine.task(id).messages.length, count)
  engine.shutdown()
  engine.db.close()
  engine = open()
  await engine.command('send', { id, text: 'continue' })
  const other = await chat()
  await finish()
  assert.equal(current(id), 'agent-full-access')
  assert.equal(current(other), 'agent')
  engine.release(id)
  delete engine.task(id).controls
  await change('read-only')
  assert.equal(current(id), 'read-only')
  engine.links.get(id).setControl = async () => ({ controls: engine.task(id).controls })
  await assert.rejects(change('agent-full-access'), /未确认/)
  assert.equal(engine.task(id).workflow.codexMode, 'read-only')
  assert.equal(engine.hasLiveSession(engine.task(id)), false)
})

test('single-agent and auto project tasks can switch Codex permissions before and between turns', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-project-mode-'))
  const engine = new Engine(dir, offline(dir, [], ['codex']), process.execPath, () => {})
  ctx.after(() => { engine.shutdown(); engine.db.close(); return removeOffline(dir) })
  const project = await engine.command('add', { path: dir })
  await engine.command('workflow', { project, workflow: { codexMode: 'workspace-write' } })
  for (const auto of [false, true]) {
    const id = await engine.command('create', { project, agent: 'codex', auto })
    const task = engine.task(id)
    const change = mode => engine.command('chatMode', { id, mode }, true)
    const current = () => task.controls.find(c => c.kind === 'mode').value
    await change('read-only')
    assert.equal(task.session, undefined)
    await engine.command('send', { id, text: 'hello' })
    await assert.rejects(change('agent-full-access'), /正在执行/)
    for (let i = 0; i < 200 && engine.jobs.size; i++) await new Promise(resolve => setTimeout(resolve, 25))
    assert.equal(task.phase, 'review', task.error)
    assert.equal(current(), 'read-only')
    const link = engine.links.get(id)
    await change('agent')
    assert.equal(engine.links.get(id), link)
    assert.equal(current(), 'agent')
    assert.equal(task.workflow.codexMode, 'agent')
    assert.equal(engine.project(project).workflow.codexMode, 'workspace-write')
  }
})

test('Codex permission changes respect restricted sessions and modes offered by the adapter', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-chat-limits-'))
  const engine = new Engine(dir, offline(dir), process.execPath, () => {})
  ctx.after(() => { engine.shutdown(); engine.db.close(); return removeOffline(dir) })
  const t = engine.create('chat', 'codex', 'paused', '', 'worker', { codexMode: 'agent' })
  const change = mode => engine.command('chatMode', { id: t.id, mode }, true)
  await change('read-only')
  assert.equal(t.workflow.codexMode, 'read-only')
  assert.equal(t.session, undefined)
  for (const [key, value] of [
    ['agent', 'claude'], ['role', 'lead'], ['parent', 'team'], ['scheduleId', 'report'], ['phase', 'plan'],
  ]) {
    const before = t[key]
    t[key] = value
    await assert.rejects(change('agent-full-access'), /权限模式/)
    t[key] = before
  }
  t.session = 'test'
  await assert.rejects(change('agent-full-access'), /不可用/)
  assert.equal(t.workflow.codexMode, 'read-only')
})

test('restored chats detach old folders without deleting files or requiring the folder to exist', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-legacy-chat-'))
  const open = () => new Engine(dir, offline(dir, [], ['codex']), process.execPath, () => {})
  let engine = open()
  ctx.after(() => { engine.shutdown(); engine.db.close(); return removeOffline(dir) })
  const old = engine.create('chat', 'codex', 'Existing', 'first')
  const folder = resolve(dir, 'chats', old.id)
  mkdirSync(folder, { recursive: true })
  const file = resolve(folder, 'keep.txt')
  writeFileSync(file, 'keep')
  Object.assign(old, { cwd: folder, session: 'session', phase: 'review',
    controls: [{ kind: 'mode', value: 'read-only' }] })
  const missing = engine.create('chat', 'codex', 'Missing', 'second')
  Object.assign(missing, { cwd: resolve(dir, 'chats', missing.id), phase: 'review' })
  engine.shutdown()
  engine.db.close()
  engine = open()
  for (const { id } of [old, missing]) {
    assert.equal(engine.task(id).cwd, '')
    await engine.command('send', { id, text: 'continue' })
  }
  for (let i = 0; i < 200 && engine.jobs.size; i++) await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(engine.task(old.id).messages[0].text, 'first')
  assert.equal(engine.task(old.id).controls.find(c => c.kind === 'mode').value, 'read-only')
  assert.equal(engine.task(missing.id).phase, 'review')
  assert.equal(existsSync(missing.cwd), false)
  assert.equal(readFileSync(file, 'utf8'), 'keep')
})

test('upgrade keeps history without launching old providers, queued messages or team work', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-upgrade-'))
  const open = () => new Engine(dir, offline(dir), process.execPath, () => {})
  let engine = open()
  ctx.after(() => { engine.shutdown(); engine.db.close(); return removeOffline(dir) })
  const old = engine.create('chat', 'codex', 'Existing', '原始请求')
  Object.assign(old, {
    phase: 'waiting', agent: 'custom', questions: [{ id: 'expired' }],
    outbox: [{ role: 'user', text: '未发送' }],
  })
  engine.state.agents.push({ id: 'custom', name: 'Old', exe: 'removed' })
  engine.state.projects.push({ id: 'p', workflow: { executor: 'custom', model: 'old', rules: '保留规则' } })
  engine.state.schedules = [{ id: 's', agent: 'custom', enabled: true, next: 1 }]
  const lead = engine.create('p', 'codex', 'Lead', '不要自动发送', 'lead')
  lead.phase = 'team'
  lead.teamLog = [{ key: 'internal', status: 'queued' }]
  const member = engine.create('p', 'claude', 'Member', 'result')
  Object.assign(member, { phase: 'review', parent: lead.id, teamInbox: [{ id: 'internal', text: 'check', sender: 2 }] })
  engine.save()
  engine.db.close()
  engine = open()
  assert.deepEqual(engine.state.agents.map(a => a.id), ['codex', 'claude'])
  assert.equal(engine.state.schedules[0].enabled, false)
  assert.deepEqual(engine.project('p').workflow, { rules: '保留规则' })
  assert.equal(engine.task(old.id).messages[0].text, '原始请求')
  assert.match(engine.task(old.id).messages[1].text, /未发送/)
  assert.deepEqual(engine.task(old.id).questions, [])
  assert.equal(engine.task(lead.id).phase, 'paused')
  assert.equal(engine.task(lead.id).teamLog[0].status, 'cancelled')
  await assert.rejects(engine.command('send', { id: old.id, text: 'new' }), /Agent/)
  engine.pump()
  assert.equal(engine.jobs.size, 0)
  assert.equal(engine.links.size, 0)
  assert.equal(engine.task(old.id).messages.length, 2)
})
