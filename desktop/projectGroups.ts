import { randomUUID } from 'node:crypto'
import type { Engine } from './engine.js'
import type { ProjectGroup } from './shared.js'

type Operation =
  | { action: 'save'; id?: string; revision?: number; name: string; projects: string[] }
  | { action: 'delete'; id: string; revision: number }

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
  throw Error('无效的项目组操作。')
}
