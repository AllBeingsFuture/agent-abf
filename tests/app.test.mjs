import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Engine, parsePlan } from '../build/engine.js'
import { git } from '../build/git.js'
const wait = async (f) => {
  for (let i = 0; i < 160; i++) {
    if (f()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.fail('timeout ' + f)
}
async function setup(ctx) {
  const dir = mkdtempSync(resolve(tmpdir(), 'relay-test-'))
  const repo = resolve(dir, 'repo')
  mkdirSync(repo)
  await git(repo, 'init', '-b', 'main')
  await git(repo, 'config', 'user.name', 'Local fixture')
  await git(repo, 'config', 'user.email', 'test@example.invalid')
  await git(repo, 'config', 'commit.gpgSign', 'false')
  await git(repo, 'commit', '--allow-empty', '-m', 'init')
  const restart = () => new Engine(dir, process.cwd(), process.execPath, () => {})
  const e = restart()
  ctx.after(() => {
    e.shutdown()
    e.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const id = await e.command('add', { path: repo })
  for (const agent of e.state.agents) {
    agent.exe = process.execPath
    agent.args = [fileURLToPath(new URL('./fake.mjs', import.meta.url))]
  }
  const create = async (text, team = false, manual = false) =>
    e.task(await e.command('create', { project: id, agent: 'codex', text, team, manual }))
  return { e, repo, create, restart }
}
test('No invalid dependencies or unregistered providers', () => {
  assert.throws(() => parsePlan('{"tasks":[{"title":"a","brief":"b","agent":"fake"}]}', []))
  assert.throws(() =>
    parsePlan('{"tasks":[{"title":"a","brief":"b","agent":"a","after":1}]}', [{ id: 'a' }]),
  )
})
test('independent sessions in one local folder start while approval is pending', async (ctx) => {
  const { e, repo } = await setup(ctx)
  const path = resolve(repo, '..', 'shared')
  mkdirSync(path)
  const project = await e.command('add', { path })
  const start = async text => e.task(await e.command('create', { project, agent: 'codex', text }))
  const first = await start('permission-test')
  await wait(() => first.phase === 'waiting')
  const second = await start('independent')
  assert.equal(second.phase, 'running')
  await wait(() => second.phase === 'review')
  assert.equal(second.cwd, first.cwd)
  assert.equal(first.phase, 'waiting')
  await e.command('permission', { id: first.id, key: first.approvals[0].id, choice: 'yes' })
  await wait(() => first.phase === 'review')
})
test('streaming, permission decision, follow-up and stale request', async (ctx) => {
  const { e, create } = await setup(ctx)
  const t = await create('permission-test')
  await wait(() => t.phase === 'waiting')
  const key = t.approvals[0].id
  await e.command('permission', { id: t.id, key, choice: 'yes' })
  await wait(() => t.phase === 'review')
  assert.equal(t.messages.at(-1).text, 'yes')
  await assert.rejects(e.command('permission', { id: t.id, key, choice: 'yes' }))
  await e.command('send', { id: t.id, text: 'next' })
  await wait(() => t.phase === 'review')
  assert.equal(t.messages.at(-1).text, 'local result')
})
test('independent worktrees, parallel workers, aggregation, diff, commit and merge', async (ctx) => {
  const { e, create, repo } = await setup(ctx)
  const lead = await create('build', true, true)
  await wait(() => lead.phase === 'plan' || lead.phase === 'failed')
  assert.equal(lead.phase, 'plan', lead.error)
  assert.equal(e.state.tasks.length, 1)
  await e.command('launch', { id: lead.id })
  const [a, b] = e.state.tasks
  await wait(() => lead.phase === 'done')
  assert.equal(lead.messages.at(-1).text, '合计 2 项')
  assert.notEqual(a.cwd, b.cwd)
  assert.equal(existsSync(resolve(repo, 'result.txt')), false)
  assert.match(await e.command('diff', { id: b.id }), /code-a/)
  await e.command('commit', { id: b.id })
  writeFileSync(resolve(repo, 'unstaged'), 'mine')
  await assert.rejects(e.command('merge', { id: b.id }))
  rmSync(resolve(repo, 'unstaged'))
  await e.command('merge', { id: b.id })
  assert.equal(readFileSync(resolve(repo, 'result.txt'), 'utf8'), 'code-a')
})
test('auto dispatch and aggregation', async (ctx) => {
  const { e, create } = await setup(ctx)
  const t = await create('build', true)
  await wait(() => t.phase === 'done')
  assert.equal(e.state.tasks.length, 3)
})
test('stop and session recovery after restart', async (ctx) => {
  const { e, create, restart } = await setup(ctx)
  const t = await create('hold-test')
  await wait(() => !!t.session)
  await e.command('stop', { id: t.id })
  await wait(() => !e.jobs.size)
  assert.equal(t.phase, 'paused')
  e.shutdown()
  const next = restart()
  try {
    assert.equal(next.task(t.id).phase, 'paused')
    await next.command('send', { id: t.id, text: 'continue' })
    await wait(() => next.task(t.id).phase === 'review')
    assert.equal(next.task(t.id).messages.at(-1).text, 'local result')
  } finally {
    next.shutdown()
    next.db.close()
  }
})

test('conflicting changes are rejected without touching the base checkout', async (ctx) => {
  const { e, repo, create } = await setup(ctx)
  const a = await create('code-a'),
    b = await create('code-b')
  await wait(() => a.phase === 'review' && b.phase === 'review')
  await e.command('commit', { id: a.id })
  await e.command('commit', { id: b.id })
  await e.command('merge', { id: a.id })
  await assert.rejects(e.command('merge', { id: b.id }), /冲突/)
  assert.equal(await git(repo, 'status', '--porcelain'), '')
  assert.equal(readFileSync(resolve(repo, 'result.txt'), 'utf8'), 'code-a')
})

test('six independent tasks run concurrently and reuse sessions', async (ctx) => {
  const { e, create } = await setup(ctx)
  const rounds = Number(process.env.RELAY_SOAK_ROUNDS || 2)
  assert.ok(Number.isSafeInteger(rounds) && rounds > 0)
  const tasks = []
  const children = new Set()
  const original = new Map()
  let peakJobs = 0, peakLinks = 0, peakRSS = 0
  e.emit = () => {
    peakJobs = Math.max(peakJobs, e.jobs.size)
    peakLinks = Math.max(peakLinks, e.links.size)
    for (const link of e.links.values()) {
      if (children.has(link.child)) continue
      children.add(link.child)
      link.child.once('close', () => children.delete(link.child))
    }
  }
  for (let round = 0; round < rounds; round++) {
    if (!round) {
      for (let i = 0; i < 6; i++) tasks.push(await create('batch ' + i))
    } else {
      for (const t of tasks) {
        await e.command('send', { id: t.id, text: 'continue' })
      }
    }
    await wait(() => !e.jobs.size)
    for (const t of tasks) {
      assert.equal(t.phase, 'review', t.error)
      assert.equal(t.messages.at(-1).text, 'local result')
    }
    assert.equal(e.links.size, tasks.length)
    assert.equal(children.size, tasks.length)
    for (const t of tasks) {
      const link = e.links.get(t.id)
      assert.ok(link && !link.closed)
      if (!round) original.set(t.id, link)
      else assert.equal(link, original.get(t.id))
    }
    peakRSS = Math.max(peakRSS, process.memoryUsage.rss())
  }
  assert.equal(peakJobs, tasks.length)
  assert.equal(peakLinks, tasks.length)
  ctx.diagnostic(JSON.stringify({ rounds, peakJobs, peakLinks, peakEngineRSSBytes: peakRSS }))
  e.shutdown()
  await wait(() => !children.size)
})

test('adapter crash during approval invalidates the request without blocking independent tasks', async (ctx) => {
  const { e, create } = await setup(ctx)
  const t = await create('permission-test')
  const others = [await create('hold-test'), await create('hold-test')]
  const fourth = await create('independent')
  await wait(() => t.phase === 'waiting')
  await wait(() => fourth.phase === 'review')
  assert.equal(t.phase, 'waiting')
  const key = t.approvals[0].id
  e.links.get(t.id).child.kill('SIGKILL')
  await wait(() => t.phase === 'failed')
  assert.equal(e.resolving.size, 0)
  assert.equal(t.approvals.length, 0)
  await assert.rejects(e.command('permission', { id: t.id, key, choice: 'yes' }))
  await e.command('send', { id: t.id, text: 'verify-load' })
  await wait(() => t.phase === 'review')
  for (const task of others) await e.command('stop', { id: task.id })
  await wait(() => !e.jobs.size)
})
test('queued messages support removal, FIFO and ACP image payloads without streaming the full image', async (ctx) => {
  const { e, create } = await setup(ctx)
  const t = await create('permission-test')
  await wait(() => t.phase === 'waiting')
  const id = t.id
  const images = [{ data: '/9j/AA==', preview: 'data:image/jpeg;base64,/9j/AA==' }]
  await e.command('send', { id, text: 'cancel', images })
  await e.command('send', { id, text: 'first' })
  await e.command('send', { id, text: 'second', images })
  await e.command('unqueue', { id, key: t.followups[0].id })
  assert.equal(t.followups.length, 2)
  assert.equal(t.followups[1].images[0].data, undefined)
  assert.equal(e.db.prepare('SELECT count(*) AS n FROM attachments').get().n, 1)
  await e.command('permission', { id, key: t.approvals[0].id, choice: 'yes' })
  await wait(() => t.phase === 'review' && !t.followups.length)
  assert.deepEqual(t.messages.filter(m => m.role === 'user').map(m => m.text),
    ['permission-test', 'first', 'second'])
  assert.equal(t.messages.at(-1).text, 'received image/jpeg /9j/AA==')
  assert.equal(e.db.prepare('SELECT count(*) AS n FROM attachments').get().n, 0)
})
