import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { Engine } from '../build/engine.js'
import { git } from '../build/git.js'

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-groups-'))
  const e = new Engine(dir, process.cwd(), process.execPath, () => {})
  t.after(async () => {
    e.shutdown()
    for (let n = 0; e.jobs.size && n < 400; n++) await wait(25)
    e.db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const ids = []
  for (const name of ['api', 'web', 'unrelated']) {
    const root = join(dir, name)
    mkdirSync(root)
    await git(root, 'init', '-qb', 'main')
    await git(root, 'config', 'user.name', 'Local')
    await git(root, 'config', 'user.email', 'local@example.invalid')
    await git(root, 'config', 'commit.gpgSign', 'false')
    await git(root, 'commit', '--allow-empty', '-m', name)
    const id = await e.command('add', { path: root })
    await e.command('workflow', { project: id, workflow: {
      executor: 'codex', model: 'local', workerRules: name, codexMode: 'agent-full-access',
      testCommand: 'npm test', setupCommand: 'npm ci', autoReview: true, autoCI: true,
    } })
    ids.push(id)
  }
  const call = d => e.command('projectGroup', d, true)
  const save = { action: 'save', name: 'Product', projects: ids.slice(0, 2) }
  const id = await call(save)
  return { dir, e, ids, id, save, call }
}

test('saved groups validate opened Git projects and stale revisions and never delete the repositories', async t => {
  const { e, ids, id, call, save } = await setup(t)
  await assert.rejects(e.command('projectGroup', save))
  for (const invalid of [{ name: 'Product' }, { name: ' ' }, { projects: [ids[0], ids[0]] },
    { projects: [ids[0], 'chat'] }, { projects: [ids[0]] }])
    await assert.rejects(call({ ...save, name: 'next', ...invalid }))
  await call({ ...save, id, revision: 1, name: 'next' })
  const saved = JSON.parse(e.db.prepare('SELECT data FROM state WHERE id=1').get().data)
  assert.equal(saved.projectGroups[0].name, 'next')
  assert.equal(saved.projectGroups[0].revision, 2)
  await assert.rejects(call({ action: 'dispatch', id, revision: 2 }))
  await assert.rejects(call({ action: 'delete', id, revision: 1 }), /已更改/)
  await call({ action: 'delete', id, revision: 2 })
  assert.equal(e.state.projectGroups.length, 0)
  assert.equal(e.state.projects.length, 3)
  assert.equal(e.state.tasks.length, 0)
})
