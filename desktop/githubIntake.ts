import { prompts } from './prompts.js'
import { createHash } from 'node:crypto'
import type { Engine } from './engine.js'
import { cmd, git } from './git.js'
import { githubRepo } from './issues.js'
import type { Project } from './shared.js'
import type { IntakeOptions } from './githubIntakeTypes.js'

const interval = 5 * 60_000
const batch = 5
const windowSize = 30
const changed = 'origin 已变更或不可用，收件已停止。请核对仓库后重新启用。'

function filters(d: any) {
  const label = typeof d.label === 'string' ? d.label.trim() : ''
  const assignee = typeof d.assignee === 'string' ? d.assignee.trim() : ''
  if (!label && !assignee) throw Error('至少填写一个标签或负责人。')
  if (label.length > 50 || /[,\x00-\x1f\x7f]/.test(label)) throw Error('请填写一个标签，最多 50 个字符，不含逗号。')
  if (assignee && !/^[a-z\d][a-z\d_-]{0,99}$/i.test(assignee))
    throw Error('请填写 GitHub 登录名，不含 @。')
  return { label, assignee }
}

// Preserve the exact remote identity without persisting a second copy of its URL.
async function originHash(p: Project) {
  const origin = await git(p.path, 'remote', 'get-url', 'origin')
  return createHash('sha256').update(origin).digest('hex')
}

export async function githubIntake(engine: Engine, d: any) {
  const project = engine.project(d.project)
  if (project.removed || !project.base) throw Error('请选择 Git 仓库。')
  const previous = project.githubIntake
  if (d.action === 'disable') {
    // Replace, rather than mutate, to invalidate any in-flight poll.
    if (previous) project.githubIntake = { ...previous, enabled: false, error: undefined }
  } else if (d.action === 'save') {
    const criteria = filters(d)
    const hash = await originHash(project).catch(() => '')
    if (previous?.enabled && hash !== previous.originHash && previous === project.githubIntake && !engine.quitting) {
      project.githubIntake = { ...previous, enabled: false, error: changed }
      engine.save()
      throw Error(changed)
    }
    const repo = await githubRepo(project)
    if (!hash || hash !== await originHash(project).catch(() => '')) throw Error('请核对仓库的 origin 后重试。')
    if (engine.quitting || project.removed || project.githubIntake !== previous) throw Error('项目或设置已更改，请重试。')
    project.githubIntake = {
      enabled: true, repo, originHash: hash, ...criteria,
      next: previous?.next ?? 0,
    }
  } else throw Error('未知的 Issue 收件操作。')
  engine.save()
}

type Issue = {
  number: number; title: string; body: string; url: string; state: string
  labels: { name: string }[]; assignees: { login: string }[]
}
async function list(p: Project, options: IntakeOptions) {
  const { label, assignee } = filters(options)
  const raw = await cmd(p.path, 'gh', 'issue', 'list', '--repo', 'github.com/' + options.repo,
    '--state', 'open', '--limit', String(windowSize), '--json', 'number,title,body,url,state,labels,assignees',
    ...(label ? ['--label', label] : []), ...(assignee ? ['--assignee', assignee] : []))
  const rows: Issue[] = JSON.parse(raw)
  if (!Array.isArray(rows) || rows.length > windowSize) throw Error('Invalid Issue list')
  return rows.filter(item => {
    const url = 'https://github.com/' + options.repo + '/issues/' + item?.number
    if (!Number.isSafeInteger(item?.number) || item.number < 1 || typeof item.title !== 'string' ||
        typeof item.body !== 'string' || item.url?.toLowerCase() !== url.toLowerCase())
      throw Error('Invalid Issue source')
    return item.state === 'OPEN' &&
      (!label || item.labels.some(l => l.name.toLowerCase() === label.toLowerCase())) &&
      (!assignee || item.assignees.some(a => a.login.toLowerCase() === assignee.toLowerCase()))
  })
}

type Receipt = Pick<Issue, 'number' | 'title' | 'body' | 'url'>
function receive(engine: Engine, project: Project, repo: string, items: Receipt[]) {
  // Keep receipts after a task is archived or deleted, and respect existing manual imports.
  const db = engine.db
  db.exec('CREATE TABLE IF NOT EXISTS issue_receipts (project TEXT, repo TEXT, number INTEGER, PRIMARY KEY(project,repo,number))')
  const record = db.prepare('INSERT OR IGNORE INTO issue_receipts VALUES (?,?,?)')
  const known = new Set(engine.state.tasks.filter(t => t.project === project.id &&
    t.github?.kind === 'issue' && t.github.repo.toLowerCase() === repo.toLowerCase()).map(t => t.github!.number))
  let received = 0
  for (const item of items) {
    if (!record.run(project.id, repo.toLowerCase(), item.number).changes || known.has(item.number)) continue
    const title = item.title.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 200)
    const text = [
      item.url,
      prompts.issue,
      JSON.stringify({ title, body: item.body.slice(0, 12000), truncated: item.body.length > 12000 }),
    ].join('\n')
    const task = engine.create(project.id, 'codex', '#' + item.number + ' · ' + title, text, 'worker', { codexMode: 'read-only' })
    task.github = { kind: 'issue', number: item.number, repo, url: item.url }
    task.phase = 'paused'
    task.messages.push({ role: 'system', text: '自动收件 · 尚未启动。请先核对 Issue 内容，点击继续后 Codex 将以只读模式分析。' })
    if (++received >= batch) break
  }
  return received
}

export async function pollIntake(engine: Engine, now = Date.now()) {
  for (const p of engine.state.projects) {
    if (engine.quitting || engine.detached) return
    const options = p.githubIntake
    if (!options?.enabled || p.removed || !p.base || now < options.next) continue
    const active = () => !engine.quitting && !engine.detached && !p.removed && p.githubIntake === options && options.enabled
    const pinned = async () => {
      const hash = await originHash(p).catch(() => '')
      if (!active()) return false
      if (hash && hash === options.originHash) return true
      options.enabled = false
      options.error = changed
      engine.save()
      return false
    }
    // Persist the next check before awaiting I/O, including across restarts.
    options.next = now + interval
    engine.save()
    if (!(await pinned())) continue
    let rows: Receipt[]
    try {
      rows = await list(p, options)
    } catch {
      if (!active() || !(await pinned())) continue
      options.failures = Math.min(4, (options.failures ?? 0) + 1)
      options.next = now + Math.min(60 * 60_000, interval * 2 ** options.failures)
      options.error = '无法读取 Issue，请检查 gh 登录状态、仓库权限与网络。将自动重试。'
      engine.save()
      continue
    }
    if (!active() || !(await pinned())) continue
    const count = engine.state.tasks.length
    const lastSeq = engine.state.lastSeq
    const prior = { ...options }
    engine.db.exec('BEGIN')
    try {
      options.received = receive(engine, p, options.repo, rows)
      options.checked = now
      options.error = undefined
      options.failures = 0
      engine.save()
      engine.db.exec('COMMIT')
    } catch (e) {
      engine.db.exec('ROLLBACK')
      engine.state.tasks.splice(0, engine.state.tasks.length - count)
      engine.state.lastSeq = lastSeq
      p.githubIntake = prior
      throw e
    }
  }
}
