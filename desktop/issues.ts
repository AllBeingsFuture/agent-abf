import { cmd, git } from './git.js'
import type { Project } from './shared.js'

type Issue = { number: number; title: string; body: string; url: string }

export async function githubRepo(project: Pick<Project, 'base' | 'path' | 'removed'>): Promise<string> {
  if (!project?.base || project.removed) throw Error('请选择 Git 仓库。')
  const origin = await git(project.path, 'remote', 'get-url', 'origin').catch(() => '')
  const repo = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(origin)?.[1]
  if (!repo || /^\.+$/.test(repo.split('/')[1])) throw Error('请使用 origin 指向 github.com 的项目。')

  return repo
}

export async function issues(project: Project): Promise<Issue[]> {
  const repo = await githubRepo(project)
  // Pin the repository explicitly so an inherited GH_REPO cannot redirect the lookup.
  const raw = await cmd(
    project.path, 'gh', 'issue', 'list', '--repo', 'github.com/' + repo,
    '--state', 'open', '--limit', '30', '--json', 'number,title,body,url',
  ).catch((error: Error) => {
    if (error.message.includes('ENOENT')) throw Error('请先安装 GitHub CLI 并登录。')
    throw Error('读取 Issue 失败，请检查网络、GitHub CLI 登录状态和仓库权限。')
  })
  const results = JSON.parse(raw)
  if (!Array.isArray(results)) throw Error('无法识别 GitHub CLI 的返回结果。')
  return results.map((issue) => {
    if (
      !Number.isSafeInteger(issue?.number) || issue.number < 1 ||
      typeof issue.title !== 'string' || typeof issue.body !== 'string' ||
      issue.url?.toLowerCase() !== 'https://github.com/' + repo.toLowerCase() + '/issues/' + issue.number
    ) throw Error('Issue 内容或来源异常，请检查项目的 origin 地址。')
    const { number, title, body, url } = issue
    return { number, title, body, url }
  })
}
