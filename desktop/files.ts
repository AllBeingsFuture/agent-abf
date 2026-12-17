import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath, rename, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import type { Task, Project } from './shared.js'
import { git } from './git.js'

const limit = 1024 * 1024
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const output = /\.(pdf|docx?|xlsx?|pptx?|pages|numbers|key|md|csv|html?|png|jpe?g|webp|gif|svg|mp[34]|mov|wav|zip)$/i
const ignored = new Set(['node_modules', 'vendor', 'target', '__pycache__'])
const valid = (name: string) => name && name !== '.' && name !== '..' &&
  name.toLowerCase() !== '.git' && !name.includes('\0')

async function checked(root: string, path: string, directory = false) {
  if (directory && path === '') return root
  if (typeof path !== 'string' || !path.split('/').every(valid)) throw Error('文件路径无效')
  let full = root
  for (const name of path.split('/')) {
    full = join(full, name)
    if ((await lstat(full)).isSymbolicLink()) throw Error('不支持符号链接')
  }
  const info = await lstat(full)
  if (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)
    throw Error('仅支持普通文件和目录')
  return full
}

async function list(root: string, start: string, artifacts: boolean) {
  const rows: { path: string; folder: boolean }[] = []
  const pending = [start]
  let visited = 0, truncated = false, skipped = 0
  scan: for (const path of pending) {
    try {
      const dir = await opendir(await checked(root, path, true))
      for await (const item of dir) {
        if (++visited > 20000 || rows.length >= 2000) {
          truncated = true
          break scan
        }
        if (!valid(item.name) || !(item.isFile() || item.isDirectory())) continue
        const child = join(path, item.name)
        if (artifacts) {
          if (item.name.startsWith('.') || ignored.has(item.name)) continue
          if (item.isDirectory()) {
            if (pending.length < 1000) pending.push(child)
            else truncated = true
            continue
          }
          if (!output.test(item.name)) continue
        }
        rows.push({ path: child, folder: item.isDirectory() })
      }
    } catch (e) {
      if (!path || !artifacts) throw e
      skipped++
    }
  }
  rows.sort((a, b) => Number(b.folder) - Number(a.folder) || a.path.localeCompare(b.path))
  return { rows, truncated, skipped }
}

async function read(root: string, path: string) {
  const full = await checked(root, path)
  const fd = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await fd.stat()
    if (!info.isFile() || info.nlink !== 1) throw Error('仅支持普通文件')
    if (info.size > limit) return { type: 'external' as const }
    const data = Buffer.alloc(info.size + 1)
    let count = 0
    while (count < data.length) {
      const { bytesRead } = await fd.read(data, count, data.length - count)
      if (!bytesRead) break
      count += bytesRead
    }
    if (count !== info.size) throw Error('读取时文件发生变化，请刷新')
    const bytes = data.subarray(0, count)
    const image = /\.(png|jpe?g|gif|webp)$/i.exec(path)
    if (image) return { type: 'image' as const, src: 'data:image/' +
      image[1].toLowerCase().replace(/^jpg$/, 'jpeg') + ';base64,' + bytes.toString('base64') }
    const text = bytes.toString('utf8')
    if (text.includes('\0') || !Buffer.from(text).equals(bytes)) return { type: 'external' as const }
    return { type: 'text' as const, text, version: digest(bytes), mode: info.mode & 0o777 }
  } finally {
    await fd.close()
  }
}

const writing = new Set<string>()
export async function files(op: string, t: Task, d: any) {
  if (op !== 'fileSave') return accessWorkspace(op, t, d)
  const cwd = t.cwd
  if (writing.has(cwd)) throw Error('工作区正在保存或清理，请稍后重试。')
  writing.add(cwd)
  try {
    return await accessWorkspace(op, t, d)
  } finally {
    writing.delete(cwd)
  }
}

async function accessWorkspace(op: string, t: Task, d: any) {
  if (!t.cwd || !isAbsolute(t.cwd) || !(await lstat(t.cwd)).isDirectory())
    throw Error('工作目录不可用')
  const root = await realpath(t.cwd)
  const path = d.path
  if (op === 'fileList') return list(root, path ?? '', false)
  if (op === 'fileArtifacts') return list(root, '', true)
  if (op === 'filePath') return checked(root, path)
  if (op === 'fileRead') return read(root, path)
  if (op !== 'fileSave') throw Error('未知操作')
  if (typeof d.text !== 'string' || d.text.includes('\0') || Buffer.byteLength(d.text) > limit)
    throw Error('仅支持 1 MB 以内的文本文件')
  const full = await checked(root, path)
  const temp = join(dirname(full), '.abf-' + randomUUID())
  const fd = await open(temp, 'wx', 0o600)
  try {
    await fd.writeFile(d.text)
    const old = await read(root, path)
    if (old.type !== 'text' || old.version !== d.version)
      throw Error('磁盘上的文件已更改，请复制草稿并重新打开文件后再保存。')
    await fd.chmod(old.mode)
    await rename(temp, full)
    return { version: digest(Buffer.from(d.text)) }
  } finally {
    await fd.close()
    await unlink(temp).catch(() => {})
  }
}

// Keep the branch and task transcript so a later follow-up can reopen the same branch.
export async function cleanupTree(t: Task, p: Project, tasks: Task[], dir: string) {
  const cwd = t.cwd
  if (writing.has(cwd)) throw Error('工作区正在保存或清理，请稍后重试。')
  writing.add(cwd)
  try {
    await removeMerged(t, p, tasks, dir)
  } finally {
    writing.delete(cwd)
  }
}

async function removeMerged(t: Task, p: Project, tasks: Task[], dir: string) {
  const target = join(dir, 'trees', p.id, t.id)
  if (t.role !== 'worker' || t.phase !== 'done' || t.cwd !== target || !p.base ||
      !t.branch || t.branch !== 'relay/' + t.seq + '-' + t.id.slice(0, 6) ||
      (await realpath(target)) !== join(await realpath(dir), 'trees', p.id, t.id))
    throw Error('仅可清理已完成任务的独立工作区')
  if (tasks.some((x) => x.id !== t.id && (x.cwd === target || (x.after === t.id && x.phase !== 'done'))))
    throw Error('其他任务仍依赖此工作区')
  if ((await git(target, 'branch', '--show-current')) !== t.branch)
    throw Error('工作分支已变更')
  await git(p.path, 'merge-base', '--is-ancestor', 'refs/heads/' + t.branch, 'refs/heads/' + p.base)
    .catch(() => { throw Error('分支尚未合并至项目主分支') })
  if (await git(target, 'status', '--porcelain', '--ignored', '--untracked-files=all'))
    throw Error('工作区仍有改动、未跟踪或被忽略的文件，已取消清理。')
  await git(p.path, 'worktree', 'remove', '--', target)
  t.cwd = ''
  t.session = undefined
}
