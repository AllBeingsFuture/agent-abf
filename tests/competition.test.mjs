import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { Engine } from '../build/engine.js'

async function wait(check) {
  for (let i = 0; i < 600; i++) {
    if (check()) return
    await delay(15)
  }
  assert.fail(String(check))
}

async function project(ctx, git = true) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-contest-'))
  const path = join(dir, 'sample')
  mkdirSync(path)
  if (git) {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: path })
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgSign=false', 'commit', '-qm', 'test', '--allow-empty'], { cwd: path })
  }
  const engine = new Engine(dir, process.cwd(), process.execPath, () => {})
  ctx.after(() => {
    engine.shutdown()
    engine.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const id = await engine.command('add', { path })
  return { engine, path, create: input => engine.command('create', {
    agent: 'codex', team: true, text: 'design the form', project: id, ...input,
  }) }
}

const contenders = [{ agent: 'codex' }, { agent: 'claude' }]
const images = [{ data: '/9j/AA==', preview: 'data:image/jpeg;base64,/9j/AA==' }]

test('parallel solutions share the same starting commit but isolated diffs, manual choice and re-evaluation', async ctx => {
  const { engine, path, create } = await project(ctx)
  const calls = []
  engine.connect = async t => ({ send: async (text, images) => {
    calls.push({ t, text, images })
    if (t.role === 'worker') writeFileSync(join(t.cwd, 'plan'), 'local-' + t.agent)
    t.messages.push({ role: 'agent', text: t.role === 'worker' ? 'implemented' : 'recommend B' })
  } })
  const id = await create({ contenders, images, workflow: { executor: 'codex', model: 'hidden-default' } })
  const lead = engine.task(id)
  await wait(() => lead.phase === 'done')
  const group = engine.state.tasks.filter(t => t.parent === id)
  assert.equal(group.length, 2)
  assert.equal(new Set([...group, lead].map(t => t.cwd)).size, 3)
  assert.equal(new Set([...group, lead].map(t => t.start)).size, 1)
  assert.ok(!existsSync(join(path, 'plan')))
  assert.equal(lead.competition.winner, undefined)
  assert.equal(lead.teamLog, undefined)
  assert.equal(calls.length, 3)
  for (const call of calls) {
    assert.deepEqual(call.images, [images[0].data])
    assert.match(call.text, /design the form/)
    if (call.t.role === 'worker') {
      assert.doesNotMatch(call.text, /ABF-|local-|implemented/)
      assert.equal(call.t.model, undefined)
    } else {
      assert.match(call.text, /local-codex/)
      assert.match(call.text, /local-claude/)
    }
  }
  await assert.rejects(engine.command('competitionWinner', { id, winner: id }))
  await engine.command('competitionWinner', { id, winner: group[0].id })
  assert.equal(lead.competition.winner, group[0].id)
  assert.ok(!existsSync(join(path, 'plan')))
  writeFileSync(join(group[1].cwd, 'plan'), 'revised')
  await engine.command('compareAgain', { id })
  await wait(() => lead.phase === 'done')
  assert.match(calls.at(-1).text, /revised/)
  assert.equal(calls.length, 4)
})

test('distinct model choices are respected; a failed proposal cannot prevent comparison or win', async ctx => {
  const { engine, create } = await project(ctx)
  engine.connect = async t => ({ send: async () => {
    if (t.model === 'two') throw Error('unavailable')
    t.messages.push({ role: 'agent', text: 'ok' })
  } })
  await assert.rejects(create({ contenders: [contenders[0], contenders[0]] }), /不同的模型/)
  await assert.rejects(create({ contenders: [{ agent: 'codex', model: 'one' }, contenders[0]] }))
  assert.equal(engine.state.tasks.length, 0)
  const id = await create({ contenders: ['one', 'two'].map(model => ({ agent: 'codex', model })) })
  const lead = engine.task(id)
  await wait(() => lead.phase === 'done')
  const failed = engine.state.tasks.find(t => t.phase === 'failed')
  assert.equal(failed.model, 'two')
  await assert.rejects(engine.command('competitionWinner', { id, winner: failed.id }))
})

test('ordinary folders support reusable templates with plan confirmation and reject competitions', async ctx => {
  const { engine, create } = await project(ctx, false)
  const calls = []
  engine.connect = async t => ({ send: async text => {
    calls.push(text)
    t.messages.push({ role: 'agent', text: 'done' })
  } })
  await assert.rejects(create({ contenders }), /Git/)
  const template = [
    { title: 'Design', agent: 'codex', brief: 'design only' },
    { title: 'Build', agent: 'claude', brief: 'implement form' },
  ]
  const id = await create({ template, manual: true })
  const lead = engine.task(id)
  assert.equal(lead.phase, 'plan')
  assert.equal(calls.length, 0)
  assert.match(lead.steps[0].brief, /design only.*design the form/s)
  await engine.command('launch', { id, steps: lead.steps })
  await wait(() => lead.phase === 'done')
  assert.equal(calls.length, 3)
  assert.ok(calls.slice(0, 2).every(text => text.includes('ABF-')))
  assert.deepEqual(engine.state.tasks.filter(t => t.parent === id).map(t => t.agent).sort(), ['claude', 'codex'])
})
