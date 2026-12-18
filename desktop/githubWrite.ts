import { nativeText } from './nativeLanguage.js'
import { execFile } from 'node:child_process'
import { macPath } from './discovery.js'
import { githubRepo } from './issues.js'
import type { Project } from './shared.js'

const actions = new Map(Object.entries({
  comment: '发布评论', close: '关闭', reopen: '重新打开', draft: '转为草稿',
  ready: '标记为就绪', review: '请求审查', resolve: '解决审查讨论',
  merge: '合并 PR', enqueue: '加入合并队列', dequeue: '退出合并队列',
}))
const controls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/
const valid = (v: unknown, re: RegExp) => typeof v === 'string' && re.test(v)

function reviewers(value: unknown) {
  if (typeof value !== 'string' || value.length > 500) throw Error('请填写 GitHub 用户名。')
  const names = [...new Set(value.split(/[,，\s]+/).filter(Boolean).map(x => x.replace(/^@/, '')))]
  if (!names.length || names.length > 10 || names.some(name => !/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(name)))
    throw Error('请填写 1 到 10 个 GitHub 用户名，以逗号分隔。')
  return names
}

// Both the native confirmation and the handler validate the exact same payload.
export function githubConfirmation(d: any): { message: string; detail: string } {
  const label = actions.get(d?.action)
  if (!label || !valid(d.repo, /^[\w-]{1,100}\/[\w.-]{1,100}$/) || /\/\.+$/.test(d.repo) ||
      !Number.isSafeInteger(d.number) || d.number <= 0 || !['issue', 'pull'].includes(d.kind) ||
      (d.kind === 'issue' && !['comment', 'close', 'reopen'].includes(d.action)) ||
      d.force || d.admin || d.jump)
    throw Error('无效的 GitHub 操作或目标。')
  const pull = d.kind === 'pull'
  const lines = ['https://github.com/' + d.repo + (pull ? '/pull/' : '/issues/') + d.number]
  if (pull) {
    if (!valid(d.sha, /^[a-f0-9]{40}$/)) throw Error('请刷新 PR 并确认目标提交。')
    lines.push(nativeText('目标提交 ') + d.sha)
  }
  if (['merge', 'enqueue', 'dequeue'].includes(d.action)) {
    if (!valid(d.base, /^[^\s]{1,255}$/) || controls.test(d.base)) throw Error('请确认目标分支。')
    lines.push(nativeText('合入分支 ') + d.base)
    if (d.action === 'enqueue') lines.push(nativeText('条件满足后 GitHub 将自动合并此 PR。'))
  }
  if (d.action === 'merge') {
    if (!['MERGE', 'SQUASH', 'REBASE'].includes(d.method)) throw Error('请选择合并方式。')
    lines.push(nativeText('合并方式 ') + d.method)
  } else if (d.action === 'review') {
    lines.push(nativeText('审查者 @') + reviewers(d.reviewers).join(nativeText('、@')))
  } else if (d.action === 'resolve') {
    if (!valid(d.thread, /^[\w=+/-]{1,160}$/)) throw Error('无效的讨论编号。')
    lines.push(nativeText('审查讨论 ') + d.thread)
  } else if (d.action === 'comment') {
    const body = d.body
    if (typeof body !== 'string' || !body.trim() || body.length > 60000 || controls.test(body))
      throw Error('评论不能为空，最多 60000 个字符，不能包含控制符。')
    lines.push(nativeText('评论内容（共 ') + body.length + nativeText(' 字符）'),
      body.length > 600 ? body.slice(0, 400) + '\n' + nativeText('… 中间已省略 …') + '\n' + body.slice(-160) : body)
  }
  return { message: nativeText('确认在 GitHub ') + nativeText(label) + nativeText('？'), detail: lines.join('\n') }
}

// Keep comment text and other untrusted values out of argv, shell and GraphQL source.
function graphql(cwd: string, query: string, variables: object): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = execFile('gh', ['api', '--hostname', 'github.com', '--method', 'POST', 'graphql', '--input', '-'], {
      cwd, timeout: 45000, maxBuffer: 1024 * 1024, encoding: 'utf8',
      env: { ...process.env, PATH: macPath(), GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
    }, (err, stdout) => {
      try {
        const response = JSON.parse(stdout)
        if (!err && !response.errors?.length && response.data) return resolve(response.data)
      } catch {}
      reject(Error(query.startsWith('mutation')
        ? 'GitHub 未确认操作结果，请刷新核实后再试，并检查权限及仓库规则。'
        : '无法核验 GitHub 目标，请刷新并检查登录及仓库权限。'))
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(JSON.stringify({ query, variables }))
  })
}

export async function githubWrite(project: Project, d: any) {
  githubConfirmation(d)
  const repo = await githubRepo(project)
  if (d.repo !== repo) throw Error('项目的 origin 已变化，请重新打开仓库。')
  const [owner, name] = repo.split('/')
  const pull = d.kind === 'pull'
  const resolve = d.action === 'resolve'
  const query = `query($owner:String!, $name:String!, $number:Int!${resolve ? ', $thread:ID!' : ''}) {
    repository(owner:$owner,name:$name) {
      nameWithOwner
      target:${pull ? 'pullRequest' : 'issue'}(number:$number) {
        id number state url
        ${pull ? 'headRefOid baseRefName isDraft isInMergeQueue isMergeQueueEnabled mergeable mergeStateStatus' : ''}
      }
    }
    ${resolve ? 'thread:node(id:$thread) { ... on PullRequestReviewThread { id isResolved viewerCanResolve pullRequest { id } } }' : ''}
  }`
  const { repository, thread } = await graphql(project.path, query, {
    owner, name, number: d.number, ...(resolve && { thread: d.thread }),
  })
  const t = repository?.target
  const url = 'https://github.com/' + repo + (pull ? '/pull/' : '/issues/') + d.number
  if (repository?.nameWithOwner?.toLowerCase() !== repo.toLowerCase() || !t?.id ||
      t.number !== d.number || t.url?.toLowerCase() !== url.toLowerCase())
    throw Error('目标仓库或编号不匹配，请刷新后重试。')
  if (pull && t.headRefOid !== d.sha) throw Error('PR 提交已变化，请刷新后重新确认。')
  const action = d.action
  if (action !== 'comment' && t.state !== (action === 'reopen' ? 'CLOSED' : 'OPEN'))
    throw Error('目标状态已变化，请刷新后重试。')
  if (['merge', 'enqueue', 'dequeue'].includes(action) &&
      (t.baseRefName !== d.base || t.isDraft || t.isInMergeQueue !== (action === 'dequeue')))
    throw Error('PR 分支、草稿或队列状态已变化，请刷新后重试。')
  if (action === 'merge' && (t.mergeable !== 'MERGEABLE' ||
      !['CLEAN', 'HAS_HOOKS', 'UNSTABLE'].includes(t.mergeStateStatus) || t.isMergeQueueEnabled))
    throw Error('PR 不能直接合并，请检查冲突、合并队列和分支保护。')
  if (action === 'enqueue' && !t.isMergeQueueEnabled) throw Error('目标分支未开启合并队列。')
  if ((action === 'draft' && t.isDraft) || (action === 'ready' && !t.isDraft))
    throw Error('PR 草稿状态已变化，请刷新后重试。')
  if (resolve && (thread?.id !== d.thread || thread.pullRequest?.id !== t.id ||
      thread.isResolved || !thread.viewerCanResolve)) throw Error('讨论已解决、无操作权限或不属于此 PR。')

  const pr = { pullRequestId: t.id }
  let operation: string, input: object
  switch (action) {
    case 'comment': operation = 'addComment'; input = { subjectId: t.id, body: d.body }; break
    case 'close':
    case 'reopen':
      operation = action + (pull ? 'PullRequest' : 'Issue')
      input = pull ? pr : { issueId: t.id }
      break
    case 'draft': operation = 'convertPullRequestToDraft'; input = pr; break
    case 'ready': operation = 'markPullRequestReadyForReview'; input = pr; break
    case 'review':
      operation = 'requestReviewsByLogin'
      input = { ...pr, userLogins: reviewers(d.reviewers), union: true }
      break
    case 'resolve': operation = 'resolveReviewThread'; input = { threadId: thread.id }; break
    case 'merge':
      operation = 'mergePullRequest'
      input = { ...pr, expectedHeadOid: d.sha, mergeMethod: d.method }
      break
    case 'enqueue': operation = 'enqueuePullRequest'; input = { ...pr, expectedHeadOid: d.sha }; break
    case 'dequeue': operation = 'dequeuePullRequest'; input = { id: t.id }; break
    default: throw Error('无效的 GitHub 操作。')
  }
  const type = operation[0].toUpperCase() + operation.slice(1) + 'Input'
  const mutation = `mutation($input:${type}!) { result:${operation}(input:$input) { __typename } }`
  const data = await graphql(project.path, mutation, { input })
  if (!data.result?.__typename) throw Error('GitHub 未返回结果，请刷新后核实。')
  return true
}
