import { git } from './git.js'
import type { Project } from './shared.js'

export async function githubRepo(project: Pick<Project, 'base' | 'path' | 'removed'>): Promise<string> {
  if (!project?.base || project.removed) throw Error('请选择 Git 仓库。')
  const origin = await git(project.path, 'remote', 'get-url', 'origin').catch(() => '')
  const repo = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(origin)?.[1]
  if (!repo || /^\.+$/.test(repo.split('/')[1])) throw Error('请使用 origin 指向 github.com 的项目。')

  return repo
}
