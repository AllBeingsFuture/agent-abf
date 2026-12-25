import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Engine } from '../build/engine.js'
import { planPrompt, prompts, repairPrompt, teamMessage } from '../build/prompts.js'

test('built-in prompt catalogs contain no Chinese text', () => {
  for (const dir of ['desktop', 'src']) {
    const file = new URL('../' + dir + '/prompts.ts', import.meta.url)
    assert.doesNotMatch(readFileSync(file, 'utf8'), /\p{Script=Han}/u, file.pathname)
  }
})

test('agents identify abf independently of legacy workspace names', () => {
  for (const role of ['worker', 'lead']) {
    const policy = Engine.prototype.sessionInstructions({ role, branch: 'relay/task', base: 'main' })
    assert.match(policy, /host application as abf \(lowercase\)/)
    if (role === 'worker') assert.match(policy, /"branch":"relay\/task"/)
  }
  assert.match(prompts.sidechat, /host application as abf/)
})

test('standalone chats and project workers require explicit README requests and keep verification focused', () => {
  for (const scope of [{ project: 'chat' }, { project: 'folder' }, { project: 'repo', branch: 'abf/task', base: 'main' }]) {
    const policy = Engine.prototype.sessionInstructions({ role: 'worker', ...scope })
    assert.match(policy, /Never create or change README files unless the user explicitly requests that README change in this conversation/)
    assert.match(policy, /limit tool output and reuse valid results/)
    assert.match(policy, /limit tests to new or changed functionality and directly affected behavior/)
    assert.match(policy, /Run the full suite only when explicitly requested by the user/)
    assert.match(policy, /For simple UI changes, build and type checks are sufficient by default/)
    assert.match(policy, /Unless requested or required, skip verification files and links, log rereads, checksums and rollback scripts/)
  }
})

test('full access follows runtime permissions without blanket directory or publishing bans', () => {
  for (const scope of [{ project: 'chat' }, { project: 'folder' }, { project: 'repo', branch: 'abf/task', base: 'main' }]) {
    for (const mode of ['agent-full-access', 'agent', 'workspace-write', 'read-only']) {
      const policy = Engine.prototype.sessionInstructions({
        role: 'worker', ...scope, session: 'existing', controls: [{ kind: 'mode', value: mode }],
        workflow: { codexMode: mode },
      })
      assert.match(policy, /Follow the active runtime permission mode and the user’s requested scope/)
      assert.match(policy, /Full access permits network access, commands and file operations outside the working directory/)
      assert.match(policy, /already authorized SSH, remote deployment, publishing or work outside the working directory, proceed/)
      assert.match(policy, /In restricted modes, respect the actual sandbox and approval limits/)
      assert.doesNotMatch(policy, /Work only in the current directory|No other publishing|Do not merge, push, open pull requests or publish/)
    }
  }
})

test('full access preserves explicit project rules and read-only scheduled reports', () => {
  const task = { role: 'worker', project: 'folder', workflow: {
    codexMode: 'agent-full-access', rules: '仅部署到测试服务器', workerRules: '保留我的规则',
  } }
  const policy = Engine.prototype.sessionInstructions(task)
  assert.match(policy, /仅部署到测试服务器/)
  assert.match(policy, /保留我的规则/)
  assert.match(Engine.prototype.sessionInstructions({ ...task, scheduleId: 'report', workflow: { codexMode: 'read-only' } }),
    /This scheduled report is read-only.*Do not edit files, publish content, or change external state/)
})

test('abf development rules apply once to its own checkout, not other projects or chats', () => {
  const cwd = resolve(import.meta.dirname, '..')
  const instructions = task => Engine.prototype.sessionInstructions({ cwd, branch: 'abf/task', base: 'main', ...task })
  for (const role of ['worker', 'lead']) {
    const policy = instructions({ role })
    assert.match(policy, /built-in agent instructions, prompt templates and generated draft text in English/)
    assert.match(policy, /desktop\/prompts\.ts.*src\/prompts\.ts.*localized UI labels/)
    assert.match(policy, /user input, custom rules and history in their original languages/)
    for (const rule of ['host application as abf', 'Reply in the user’s language', 'built-in agent instructions'])
      assert.equal(policy.split(rule).length - 1, 1, rule)
    assert.equal(policy.split('Run the full suite').length - 1, role === 'worker' ? 1 : 0)
  }
  for (const task of [{ cwd: import.meta.dirname }, { project: 'chat' }])
    assert.doesNotMatch(instructions({ role: 'worker', ...task }), /desktop\/prompts|src\/prompts|generated draft text/)
})

test('worktree delivery instructions are scoped to branch workers and preserve custom rules', () => {
  const instructions = task => Engine.prototype.sessionInstructions(task)
  const task = { role: 'worker', branch: 'abf/task', base: 'main', workflow: { rules: '保留我的规则' } }
  const policy = instructions(task)
  assert.match(policy, /保留我的规则/)
  assert.match(policy, /Never push directly from this worktree/)
  assert.match(policy, /only when the user explicitly requests that operation/)
  assert.match(policy, /A merge request alone does not authorize a push/)
  assert.match(policy, /"branch":"abf\/task","base":"main"/)
  assert.match(policy, /commit on the task branch if needed, merge into the local target branch, then push from that local branch/)
  assert.match(policy, /uncommitted changes or conflicts, stop delivery/)
  for (const other of [{ role: 'lead' }, { branch: '' }, { base: '' },
    { scheduleId: 'daily' }, { github: { sha: 'pin' } }, { workflow: { codexMode: 'read-only' } },
    { session: 'restored', controls: [{ kind: 'mode', value: 'read-only' }] }])
    assert.doesNotMatch(instructions({ ...task, ...other }), /isolated Git worktree|also authorizes committing|You may push the assigned task branch/)
})

test('a local task merge includes the necessary commit without a second approval or push', () => {
  const policy = Engine.prototype.sessionInstructions({ role: 'worker', branch: 'abf/task', base: 'main' })
  assert.doesNotMatch(policy, /Commit only when the user explicitly requests it\./)
  assert.match(policy, /explicit request to merge this task.*also authorizes committing pending changes for this task/)
  assert.match(policy, /commit those changes on the assigned task branch if needed and merge without asking for separate confirmation/)
  assert.match(policy, /Respect requests to merge only existing commits/)
  assert.match(policy, /Commit only the requested task changes/)
  assert.match(policy, /A commit request does not authorize a push/)
  assert.match(policy, /A merge request alone does not authorize a push/)
})

test('explicit PR requests allow the required task branch push while keeping target delivery separate', () => {
  const task = { role: 'worker', branch: 'relay/task', base: 'release' }
  const policy = Engine.prototype.sessionInstructions(task)
  assert.doesNotMatch(policy, /Do not publish or create a PR/)
  assert.ok(policy.includes('Create a pull request (PR) only when the user explicitly requests it in this conversation'))
  assert.match(policy, /push the assigned task branch only on explicit request or when needed to open the requested PR/)
  assert.match(policy, /A PR request alone does not authorize a new commit, a merge, or a push to the target branch/)
  assert.match(policy, /remote base even after a local merge/)
  assert.match(policy, /assigned task branch as head and the target branch as base/)
  assert.match(policy, /Reuse a matching open PR.*return its URL/)
})

test('English prompts preserve non-English requirements, team messages and diagnostics', () => {
  const text = '请核对中文输入'
  assert.ok(planPrompt('codex', ['codex'], text).endsWith(text))
  assert.ok(teamMessage(7, text).endsWith(text))
  const repair = repairPrompt(['conflict'], text)
  assert.match(repair, /Analyze conflicts against the local target branch/)
  assert.ok(repair.endsWith(JSON.stringify(text)))
})
