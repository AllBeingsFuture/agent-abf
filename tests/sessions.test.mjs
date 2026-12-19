import { offline } from './offline.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { Engine } from '../build/engine.js'

test('independent chats have distinct folders and safe session management', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-chats-'))
  const engine = new Engine(dir, offline(dir), process.execPath, () => {})
  ctx.after(() => {
    engine.shutdown()
    engine.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const agent = engine.state.agents[0]
  const chat = async text => engine.task(await engine.command('chat', { agent: agent.id, text }))
  const a = await chat('first')
  const b = await chat('second')
  const change = (action, extra = {}) => engine.command('session', { id: b.id, action, ...extra })
  await assert.rejects(change('archive'), /等待当前任务/)
  assert.equal(engine.state.projects.length, 0)
  assert.notEqual(a.cwd, b.cwd)
  assert.equal(b.cwd, resolve(dir, 'chats', b.id))
  for (let i = 0; i < 160 && engine.jobs.size; i++)
    await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(b.messages.at(-1).text, 'local result')
  await change('rename', { title: '  renamed  ' })
  assert.equal(b.title, 'renamed')
  await assert.rejects(change('rename', { title: ' ' }))
  await change('pin')
  assert.equal(b.pinned, true)
  await change('fold')
  assert.equal(b.folded, true)
  assert.equal(b.pinned, false)
  await change('pin')
  assert.equal(b.folded, false)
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
  assert.ok(existsSync(b.cwd))
  assert.equal(engine.task(a.id), a)
  assert.equal(engine.state.lastSeq, b.seq)
})

for (const mode of ['modern', 'legacy', 'resume-only']) {
  test('fixed instructions stay out of follow-ups and restored chats · ' + mode, async ctx => {
    const dir = mkdtempSync(resolve(tmpdir(), 'abf-prompts-'))
    const log = resolve(dir, 'requests')
    const engine = new Engine(dir, offline(dir), process.execPath, () => {})
    ctx.after(() => {
      engine.shutdown()
      engine.db.close()
      rmSync(dir, { recursive: true, force: true })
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
    assert.equal(starts[0].params.cwd, starts[1].params.cwd)
    const texts = requests.filter(r => r.method === 'session/prompt').map(r => r.params.prompt[0].text)
    assert.deepEqual(texts.slice(1), ['??', '继续'])
    if (mode === 'modern') {
      assert.equal(texts[0], '你好')
      for (const { params } of starts) {
        assert.equal(params.systemPrompt.mode, 'append')
        assert.match(params.systemPrompt.content[0].text, /Work only in the current working directory/)
      }
    } else {
      assert.match(texts[0], /^Work only in the current working directory.*\n\n你好$/)
      assert.ok(starts.every(r => !r.params.systemPrompt))
    }
  })
}

test('retired imports keep their history and local snapshot protections after restart', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-import-'))
  const open = () => new Engine(dir, offline(dir), process.execPath, () => {})
  let engine = open()
  ctx.after(() => {
    engine.shutdown()
    engine.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const githubIntake = { enabled: true, repo: 'example/project' }
  engine.state.projects.push({ id: 'p', path: dir, base: 'main', name: 'Example', githubIntake,
    gitlabIntake: { enabled: true }, gitlabServer: 'example.org' })
  const source = { kind: 'mr', sha: 'b'.repeat(40) }
  const task = engine.create('p', 'codex', 'review', 'saved history')
  Object.assign(task, { phase: 'paused', branch: 'topic', gitlab: source, gitlabWatch: { state: 'opened' } })
  engine.shutdown()
  engine.db.close()
  engine = open()
  const restored = engine.task(task.id)
  assert.equal(restored.messages[0].text, 'saved history')
  assert.equal(restored.legacyImport.sha, source.sha)
  assert.equal(restored.gitlabWatch, undefined)
  assert.equal(engine.project('p').gitlabIntake, undefined)
  assert.equal(engine.project('p').gitlabServer, undefined)
  assert.deepEqual(engine.project('p').githubIntake, githubIntake)
  for (const op of ['publish', 'merge']) await assert.rejects(engine.command(op, { id: task.id }, true), /未知操作/)
  await assert.rejects(engine.command('create', { project: 'p', agent: 'codex', text: 'stale', gitlab: source }, true), /已停用/)
  assert.equal(engine.state.tasks.length, 1)
})

test('upgrade keeps history without launching old providers, queued messages or team work', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-upgrade-'))
  const open = () => new Engine(dir, offline(dir), process.execPath, () => {})
  let engine = open()
  ctx.after(() => { engine.shutdown(); engine.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const old = engine.create('chat', 'codex', 'Existing', '原始请求')
  Object.assign(old, {
    phase: 'waiting', agent: 'custom', approvals: [{ id: 'obsolete' }],
    followups: [{ text: '未发送' }], prTracking: 'linked',
  })
  engine.state.agents.push({ id: 'custom', name: 'Old', exe: 'removed' })
  engine.state.projects.push({ id: 'p', workflow: { executor: 'custom', model: 'old', rules: '保留规则' } })
  engine.state.schedules = [{ id: 's', agent: 'custom', enabled: true, next: 1 }]
  const lead = engine.create('chat', 'codex', 'Lead', '不要自动发送', 'lead')
  lead.phase = 'team'
  lead.teamLog = [{ key: 'internal', status: 'queued' }]
  const member = engine.create('chat', 'claude', 'Member', 'result')
  Object.assign(member, { phase: 'review', parent: lead.id, teamInbox: [{ id: 'internal', text: 'check', sender: 2 }] })
  engine.save()
  engine.db.close()
  engine = open()
  assert.deepEqual(engine.state.agents.map(a => a.id), ['codex', 'claude'])
  assert.equal(engine.state.schedules[0].enabled, false)
  assert.deepEqual(engine.project('p').workflow, { rules: '保留规则' })
  assert.equal(engine.task(old.id).prTracking, 'watch')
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
