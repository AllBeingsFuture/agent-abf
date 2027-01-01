import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath, rename, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, posix, sep, win32 } from 'node:path'
import { homedir } from 'node:os'
import type { Task, Project, ReferenceList } from './shared.js'
import { git, taskBranch } from './git.js'

const limit = 1024 * 1024
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const output = /\.(pdf|docx?|xlsx?|pptx?|pages|numbers|key|md|csv|html?|png|jpe?g|webp|gif|svg|mp[34]|mov|wav|zip)$/i
const ignored = new Set(['node_modules', 'vendor', 'target', '__pycache__'])
const valid = (name: string) => name && name !== '.' && name !== '..' &&
  name.toLowerCase() !== '.git' && !name.includes('\0')

// Always pass slash-separated components to checkedItem, including on Windows.
export function workspaceReplyPath(cwd: string, path: string, paths = process.platform === 'win32' ? win32 : posix) {
  const local = paths.isAbsolute(path) ? paths.relative(cwd, path) : path
  const normalized = local.split(paths.sep).join('/')
  if (paths.isAbsolute(local) || normalized.split('/').includes('..')) throw Error('链接不在当前会话的工作区内。')
  return normalized
}

async function checkedItem(root: string, path: string) {
  if (path === '') return { full: root, directory: true }
  if (typeof path !== 'string' || !path.split('/').every(valid)) throw Error('文件路径无效')
  let full = root
  let info
  for (const name of path.split('/')) {
    full = join(full, name)
    info = await lstat(full)
    if (info.isSymbolicLink()) throw Error('不支持符号链接')
  }
  if (!info || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1)))
    throw Error('仅支持普通文件和目录')
  return { full, directory: info.isDirectory(), size: info.size, mtimeMs: info.mtimeMs }
}

async function checked(root: string, path: string, directory = false) {
  const { full, directory: isDirectory } = await checkedItem(root, path)
  if (isDirectory !== directory) throw Error('仅支持普通文件和目录')
  return full
}

async function list(root: string, start: string, mode: 'folder' | 'artifacts' | 'references') {
  const recursive = mode !== 'folder'
  const references = mode === 'references'
  const rows: { path: string; folder: boolean }[] = []
  const pending = [start]
  let visited = 0, truncated = false, skipped = 0
  scan: for (const path of pending) {
    try {
      const dir = await opendir(await checked(root, path, true))
      for await (const item of dir) {
        if (++visited > 20000 || rows.length >= (references ? 5000 : 2000)) {
          truncated = true
          break scan
        }
        if (!valid(item.name) || !(item.isFile() || item.isDirectory())) continue
        // UI paths, references and folder breadcrumbs always use /, even on Windows.
        const child = posix.join(path, item.name)
        if (recursive) {
          if (item.name.startsWith('.') || ignored.has(item.name)) continue
          if (references && (/[\p{Cc}\p{Cf}]/u.test(item.name) || child.length > 512 ||
              (item.isDirectory() && ['dist', 'build', 'coverage', 'out'].includes(item.name)))) continue
          if (item.isDirectory()) {
            if (pending.length < 1000) pending.push(child)
            else truncated = true
            continue
          }
          if (!references && !output.test(item.name)) continue
        }
        rows.push({ path: child, folder: item.isDirectory() })
      }
    } catch (e) {
      if (!path || !recursive) throw e
      skipped++
    }
  }
  rows.sort((a, b) => Number(b.folder) - Number(a.folder) || a.path.localeCompare(b.path))
  return { rows, truncated, skipped }
}

// Mentions enumerate names in the current checkout only. Never read file
// contents, user-level skills or arbitrary hidden configuration for completion.
async function references(root: string): Promise<ReferenceList> {
  if (root === '/' || root === await realpath(homedir())) throw Error('请在具体工作目录中引用文件。')
  const paths: string[] = []
  let truncated = false
  for (const base of ['.agents/skills', '.claude/skills', '.codex/skills']) {
    const skills = await list(root, base, 'folder').catch(() => undefined)
    if (skills?.truncated) truncated = true
    for (const row of skills?.rows ?? []) {
      if (!row.folder || !/^[\w-]{1,64}$/.test(row.path.split('/').at(-1)!)) continue
      if (paths.length >= 100) { truncated = true; break }
      const path = row.path + '/SKILL.md'
      if (await checked(root, path).catch(() => false)) paths.push(path)
    }
  }
  const listing = await list(root, '', 'references')
  paths.push(...listing.rows.map(row => row.path))
  return { paths, truncated: truncated || listing.truncated || listing.skipped > 0 }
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
    if (image) return { type: 'image' as const, version: digest(bytes), src: 'data:image/' +
      image[1].toLowerCase().replace(/^jpg$/, 'jpeg') + ';base64,' + bytes.toString('base64') }
    const text = bytes.toString('utf8')
    if (text.includes('\0') || !Buffer.from(text).equals(bytes)) return { type: 'external' as const }
    return { type: 'text' as const, text, version: digest(bytes), mode: info.mode & 0o777 }
  } finally {
    await fd.close()
  }
}

// Standalone chats only resolve explicit links. They have no base for browsing or editing.
async function chatReplyPath(path: string) {
  if (typeof path !== 'string' || /[\\\p{Cc}]/u.test(path)) throw Error('文件路径无效')
  const local = path.startsWith('~/') ? homedir().split(sep).join('/') + path.slice(1) : path
  const windows = process.platform === 'win32'
  const root = (windows ? /^[a-z]:\//i : /^\//).exec(local)?.[0]
  if (!root) throw Error('独立聊天没有工作区，请使用文件或文件夹的绝对路径。')
  const relative = local.slice(root.length)
  if (!relative || (windows && relative.includes(':'))) throw Error('文件路径无效')
  // macOS aliases these system directories to /private. Still check every subsequent component.
  const alias = process.platform === 'darwin' && /^(tmp|var|etc)(?:\/|$)/.exec(relative)
  if (alias) return checkedItem(await realpath('/' + alias[1]), relative.slice(alias[0].length))
  return checkedItem(root, relative)
}

const writing = new Set<string>()
export async function files(op: string, t: Task, d: any) {
  if (op === 'replyPath' && t.project === 'chat') return chatReplyPath(d.path)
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
  if (op === 'fileList') return list(root, path ?? '', 'folder')
  if (op === 'fileArtifacts') return list(root, '', 'artifacts')
  if (op === 'fileReferences') return references(root)
  if (op === 'replyPath') return checkedItem(root, path)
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
export async function cleanupTree(t: Task, p: Project, tasks: Task[], dir: string,
  recheck?: () => void) {
  const cwd = t.cwd
  if (writing.has(cwd)) throw Error('工作区正在保存或清理，请稍后重试。')
  writing.add(cwd)
  try {
    await checkTree(t, p, tasks, dir)
    recheck?.()
    await git(p.path, 'worktree', 'remove', '--', cwd)
    t.cwd = ''
    t.session = undefined
  } finally {
    writing.delete(cwd)
  }
}

export async function checkTree(t: Task, p: Project, tasks: Task[], dir: string) {
  const target = join(dir, 'trees', p.id, t.id)
  if (!(t.archived || t.folded) || !['ready', 'done', 'review'].includes(t.phase))
    throw Error('请先完成任务。')
  if (t.cwd !== target || !p.base || ![taskBranch(t), taskBranch(t, 'relay')].includes(t.branch))
    throw Error('仅可清理已完成任务的独立工作区')
  const full = await realpath(target).catch(() => '')
  if (!full || full !== join(await realpath(dir), 'trees', p.id, t.id))
    throw Error('工作区不存在或路径已变化。')
  if (tasks.some((x) => x.id !== t.id && (x.cwd === target || (x.after === t.id && !x.archived && x.phase !== 'done'))))
    throw Error('其他任务仍依赖此工作区')
  if ((await git(target, 'branch', '--show-current')) !== t.branch)
    throw Error('工作分支已变更')
  const entries = (await git(p.path, 'worktree', 'list', '--porcelain', '-z')).split('\0\0')
  // Git's porcelain uses forward slashes even for Windows worktrees.
  const registered = 'worktree ' + full.split(sep).join('/')
  const entry = entries.map(e => e.split('\0')).find(fields => fields[0] === registered)
  if (!entry?.includes('branch refs/heads/' + t.branch)) throw Error('Git 工作区登记不匹配。')
  if (entry.some(field => /^locked(?: |$)/.test(field))) throw Error('工作区已被 Git 锁定。')
  // A clean, untouched imported snapshot has no local work to merge.
  const snapshot = t.github?.sha
  if (!snapshot || await git(target, 'rev-parse', 'HEAD') !== snapshot)
    await git(p.path, 'merge-base', '--is-ancestor', 'refs/heads/' + t.branch, 'refs/heads/' + (t.base || p.base))
      .catch(() => { throw Error('分支尚未合并至目标分支 ' + (t.base || p.base)) })
  if ((await git(target, 'ls-files', '-v', '-z')).split('\0').some(row => /^[a-zS] /.test(row)))
    throw Error('Git 索引有跳过检查的文件，请手动核对。')
  if (await git(target, '--no-optional-locks', '-c', 'core.fsmonitor=false', 'status', '--porcelain',
      '--ignored', '--untracked-files=all', '--ignore-submodules=none'))
    throw Error('工作区仍有改动、未跟踪或被忽略的文件，已取消清理。')
}
