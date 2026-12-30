import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Engine } from '../build/engine.js'
import { planPrompt, prompts, repairPrompt, teamMessage } from '../build/prompts.js'
import { drafts } from '../src/prompts.ts'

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

test('chats, project agents and side chats default to concise replies', () => {
  const policies = [{ role: 'worker', project: 'chat' }, { role: 'worker' }, { role: 'lead' }]
    .map(task => Engine.prototype.sessionInstructions(task))
  for (const policy of [...policies, prompts.sidechat]) {
    assert.ok(policy.includes('Keep replies concise by default.'))
    assert.doesNotMatch(policy, /lead with the answer|avoid repetition|expand only when/i)
  }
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

test('tool-specific restrictions allow permitted alternatives without retrying a denied operation', () => {
  const fallback = /try a permitted CLI or API for the underlying task before reporting it blocked/
  for (const project of ['chat', 'folder', 'repo']) {
    const policy = Engine.prototype.sessionInstructions({ role: 'worker', project })
    assert.match(policy, /Do not infer a system-wide block from one tool’s failure/)
    assert.match(policy, fallback)
  }
  assert.match(prompts.continueAfterFailure, fallback)
  assert.match(prompts.continueAfterFailure, /Do not repeat completed actions, retry a denied operation or bypass restrictions/)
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
  assert.match(policy, /"branch":"abf\/task","base":"main"/)
  assert.match(policy, /For a new PR, default to these branches as head and base/)
  assert.match(policy, /outgoing commits against the remote base, reuse a matching PR and return its URL/)
  for (const other of [{ role: 'lead' }, { branch: '' }, { base: '' },
    { scheduleId: 'daily' }, { github: { sha: 'pin' } }, { workflow: { codexMode: 'read-only' } },
    { session: 'restored', controls: [{ kind: 'mode', value: 'read-only' }] }])
    assert.doesNotMatch(instructions({ ...task, ...other }), /isolated Git worktree|default to these branches|clean target checkout/)
})

test('commits default to main outside PRs and pushing the target requires a request', () => {
  for (const scope of [{ project: 'chat' }, { project: 'folder' }, { project: 'repo', branch: 'abf/task', base: 'main' }]) {
    const policy = Engine.prototype.sessionInstructions({ role: 'worker', ...scope })
    assert.match(policy, /Outside PR workflows, default to main for commits unless the user or project rules specify otherwise/)
    assert.match(policy, /merge the task commit into the target branch and push that branch only if requested/)
    assert.match(policy, /A commit or local merge alone does not imply a push/)
  }
})

test('a local task merge includes the necessary commit without a second approval or push', () => {
  const policy = Engine.prototype.sessionInstructions({ role: 'worker', branch: 'abf/task', base: 'main' })
  assert.match(policy, /For a local merge, commit pending task changes unless asked to merge existing commits only/)
  assert.match(policy, /Merge into the clean target checkout and push from there if requested/)
  assert.match(policy, /Preserve unrelated work/)
  assert.match(policy, /A commit or local merge alone does not imply a push/)
})

test('updating PR code targets the verified head, even from an imported snapshot or unrelated task branch', () => {
  const repo = { project: 'repo', branch: 'abf/task', base: 'main' }
  for (const scope of [{ project: 'chat' }, { project: 'folder' }, repo, { ...repo, github: { kind: 'pull', sha: 'pin' } }]) {
    const policy = Engine.prototype.sessionInstructions({ role: 'worker', ...scope })
    assert.match(policy, /existing PR, verify its current head repository, branch, commit and write access, including for forks/)
    assert.match(policy, /commit the requested changes and push to the same head without separate confirmation/)
    assert.match(policy, /Opening a new PR includes pushing its head branch/)
    assert.match(policy, /Merge a PR or push its base only when requested/)
    assert.doesNotMatch(policy, /For a PR, use the assigned task branch|Never push directly from this worktree|Commit only on explicit user request|push the assigned task branch only on explicit request/)
  }
})

test('GitHub review drafts limit the review without barring later PR changes in the same session', () => {
  assert.match(drafts.prReview, /For this review, use read-only access/)
  assert.match(drafts.githubLimits, /For this request only, do not commit, push, post comments, or change remote state/)
  const task = { role: 'worker', github: { kind: 'pull', sha: 'pin' }, workflow: { codexMode: 'read-only' } }
  const policy = Engine.prototype.sessionInstructions(task)
  assert.match(policy, /A review alone is read-only\. Earlier GitHub draft limits apply only to that request/)
  assert.match(policy, /When asked to change code in an existing PR/)
})

test('English prompts preserve non-English requirements, team messages and diagnostics', () => {
  const text = '请核对中文输入'
  assert.ok(planPrompt('codex', ['codex'], text).endsWith(text))
  assert.ok(teamMessage(7, text).endsWith(text))
  const repair = repairPrompt(['conflict'], text)
  assert.match(repair, /Analyze conflicts against the local target branch/)
  assert.ok(repair.endsWith(JSON.stringify(text)))
})
