import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Engine } from '../build/engine.js'
import { planPrompt, repairPrompt, teamMessage } from '../build/prompts.js'

test('built-in prompt catalogs contain no Chinese text', () => {
  for (const dir of ['desktop', 'src']) {
    const file = new URL('../' + dir + '/prompts.ts', import.meta.url)
    assert.doesNotMatch(readFileSync(file, 'utf8'), /\p{Script=Han}/u, file.pathname)
  }
})

test('worktree delivery instructions are scoped to branch workers and preserve custom rules', () => {
  const instructions = task => Engine.prototype.sessionInstructions(task)
  const task = { role: 'worker', branch: 'relay/task', base: 'main', workflow: { rules: '保留我的规则' } }
  const policy = instructions(task)
  assert.match(policy, /limit tests to new or changed functionality and directly affected behavior/)
  assert.match(policy, /保留我的规则/)
  assert.match(policy, /Never push directly from this worktree/)
  assert.match(policy, /only when the user explicitly requests that operation/)
  assert.match(policy, /A merge request alone does not authorize a push/)
  assert.match(policy, /"branch":"relay\/task","base":"main"/)
  assert.match(policy, /commit on the task branch, merge into the local target branch, then push from that local branch/)
  assert.match(policy, /uncommitted changes or conflicts, stop delivery/)
  for (const other of [{ role: 'reviewer' }, { role: 'lead' }, { branch: '' },
    { scheduleId: 'daily' }, { github: { sha: 'pin' } }, { legacyImport: {} }, { workflow: { codexMode: 'read-only' } }])
    assert.doesNotMatch(instructions({ ...task, ...other }), /isolated Git worktree/)
})

test('English prompts preserve non-English requirements, team messages and diagnostics', () => {
  const text = '请核对中文输入'
  assert.ok(planPrompt('codex', ['codex'], text).endsWith(text))
  assert.ok(teamMessage(7, text).endsWith(text))
  const repair = repairPrompt(['conflict'], text)
  assert.match(repair, /Analyze conflicts against the local target branch/)
  assert.ok(repair.endsWith(JSON.stringify(text)))
})
