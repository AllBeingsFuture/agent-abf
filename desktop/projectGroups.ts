import { prompts } from './prompts.js'
import { randomUUID } from 'node:crypto'
import { localHead } from './git.js'
import type { Engine } from './engine.js'
import type { ProjectGroup, Workflow } from './shared.js'

type Member = { project: string; agent: string; branch: string; extra: string }
type Operation =
  | { action: 'save'; id?: string; revision?: number; name: string; projects: string[] }
  | { action: 'delete'; id: string; revision: number }
  | { action: 'dispatch'; id: string; revision: number; request: string; text: string; members: Member[]
      mode: 'read-only' | 'workspace-write' }

function repository(e: Engine, id: string) {
  const p = e.project(id)
  if (p.removed || !p.base || p.id === 'sample') throw Error('请选择已打开的 Git 仓库。')
  return p
}

function validateProjects(ids: string[]) {
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 6 || new Set(ids).size !== ids.length ||
      !ids.every(id => typeof id === 'string')) throw Error('请勾选 2 至 6 个不同的仓库。')
}

export async function projectGroup(e: Engine, d: Operation) {
  const groups = e.state.projectGroups ?? []
  const group = groups.find(g => g.id === d.id)
  if ((!group && (d.id || d.action !== 'save')) || (group && group.revision !== d.revision))
    throw Error('项目组已更改，请重新打开。')
  if (d.action === 'delete' && group) {
    e.state.projectGroups = groups.filter(g => g !== group)
    e.save()
    return true
  }
  if (d.action === 'save') {
    const name = typeof d.name === 'string' && d.name.trim()
    if (!name || name.length > 48 || /[\p{Cc}]/u.test(name)) throw Error('请输入 1 至 48 个字符的项目组名称。')
    if (groups.some(g => g !== group && g.name.toLowerCase() === name.toLowerCase()))
      throw Error('项目组名称已存在。')
    validateProjects(d.projects)
    for (const id of d.projects) repository(e, id)
    const entry: ProjectGroup = {
      id: group?.id ?? 'group-' + randomUUID(), name, projects: [...d.projects], revision: (group?.revision ?? 0) + 1,
    }
    e.state.projectGroups = group ? groups.map(g => g === group ? entry : g) : [entry, ...groups]
    e.save()
    return entry.id
  }
  if (!group || d.action !== 'dispatch') throw Error('无效的项目组操作。')
  if (!Array.isArray(d.members) || typeof d.text !== 'string' || !d.text.trim() || d.text.length > 24000 ||
      typeof d.request !== 'string' || !/^[0-9a-f-]{36}$/.test(d.request) ||
      !['read-only', 'workspace-write'].includes(d.mode)) throw Error('请检查分派内容与执行权限。')
  validateProjects(d.members.map(m => m?.project))
  const check = () => {
    if (e.quitting || !e.state.projectGroups?.includes(group)) throw Error('项目组已更改，请重新打开。')
    if (e.state.tasks.some(t => t.batch?.id === d.request)) throw Error('本次需求已经分派，请在看板查看。')
    return d.members.map(m => {
      if (!group.projects.includes(m.project) || typeof m.extra !== 'string' || m.extra.length > 4000)
        throw Error('请核对仓库和各自的要求。')
      const p = repository(e, m.project)
      if (m.branch !== (p.workflow?.baseBranch || p.base))
        throw Error(p.name + ' 的起始分支已更改，请重新打开。')
      e.agent(m.agent)
      return p
    })
  }
  // Validate all repositories before publishing the first task. Pin each local
  // commit so a later branch update cannot move a queued worker's starting point.
  const projects = check()
  const heads = await Promise.all(projects.map((p, i) => localHead(p, d.members[i].branch)
    .catch(() => { throw Error(p.name + ' 无法读取起始分支，请检查项目默认配置。') })))
  check()
  const ids = projects.map((p, i) => {
    const member = d.members[i]
    const defaults = p.workflow
    const workflow: Workflow = {
      executor: member.agent, codexMode: d.mode, baseBranch: member.branch,
      model: defaults?.executor === member.agent ? defaults.model : undefined,
      rules: defaults?.rules, workerRules: defaults?.workerRules,
      reviewer: defaults?.reviewer, reviewerModel: defaults?.reviewerModel, reviewerRules: defaults?.reviewerRules,
    }
    const extra = member.extra.trim()
    const prompt = d.text.trim() + (extra ? prompts.repository + extra : '')
    const t = e.create(p.id, member.agent, p.name + ' · ' + d.text.trim(), prompt, 'worker', workflow)
    t.batch = { id: d.request, group: group.name, head: heads[i] }
    return t.id
  })
  e.save()
  e.pump()
  return ids
}
