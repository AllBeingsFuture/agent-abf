import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { Engine } from '../build/engine.js'

test('independent chats have distinct folders and safe session management', async ctx => {
  const dir = mkdtempSync(resolve(tmpdir(), 'abf-chats-'))
  const engine = new Engine(dir, process.cwd(), process.execPath, () => {})
  ctx.after(() => {
    engine.shutdown()
    engine.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const agent = engine.state.agents[0]
  agent.exe = process.execPath
  agent.args = [resolve('tests/fake.mjs')]
  const chat = async text => engine.task(await engine.command('chat', { agent: agent.id, text }))
  const a = await chat('first')
  const b = await chat('second')
  const change = (action, extra = {}) => engine.command('session', { id: b.id, action, ...extra })
  await assert.rejects(change('archive'), /先停止/)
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
  await change('fold')
  assert.equal(b.folded, true)
  assert.equal(b.pinned, false)
  for (const op of ['send', 'steer', 'resume', 'fresh']) {
    await assert.rejects(engine.command(op, { id: b.id, text: 'blocked' }, true), /归档/)
  }
  assert.equal(b.messages.at(-1).text, 'local result')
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
    const engine = new Engine(dir, process.cwd(), process.execPath, () => {})
    ctx.after(() => {
      engine.shutdown()
      engine.db.close()
      rmSync(dir, { recursive: true, force: true })
    })
    const agent = engine.state.agents[0]
    agent.exe = process.execPath
    agent.args = [resolve('tests/fake.mjs'), '--record', log, mode]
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
  const open = () => new Engine(dir, process.cwd(), process.execPath, () => {})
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
  for (const op of ['publish', 'merge']) await assert.rejects(engine.command(op, { id: task.id }, true), /快照/)
  await assert.rejects(engine.command('create', { project: 'p', agent: 'codex', text: 'stale', gitlab: source }, true), /已停用/)
  assert.equal(engine.state.tasks.length, 1)
})
