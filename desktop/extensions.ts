import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parse } from 'smol-toml'
import type { Project } from './shared.js'

const roots = ['.agents/skills', '.claude/skills', '.codex/skills']
const configs = ['.mcp.json', '.codex/config.toml']
const limit = 256 * 1024
const skillName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/

function folder(root: string, relative: string, create = false) {
  let path = root
  for (const part of relative.split('/')) {
    if (part === '.') continue
    path = join(path, part)
    let info = lstatSync(path, { throwIfNoEntry: false })
    if (!info && create) {
      mkdirSync(path, { mode: 0o700 })
      info = lstatSync(path)
    }
    if (!info) return
    if (!info.isDirectory() || realpathSync(path) !== path)
      throw Error('扩展目录必须是项目内的普通文件夹。')
  }
  return path
}

function read(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return { text: '', version: '', mode: 0o600 }
  if (!info.isFile() || info.nlink !== 1) throw Error('仅支持普通配置文件，不能使用链接。')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw Error('仅支持 256 KB 以内的配置文件。')
    const data = readFileSync(fd)
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
    return { text, version: createHash('sha256').update(data).digest('hex'), mode: stat.mode & 0o777 }
  } finally {
    closeSync(fd)
  }
}

function object(value: unknown) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function config(path: string, text: string) {
  const toml = path === '.codex/config.toml'
  const key = toml ? 'mcp_servers' : 'mcpServers'
  let data
  try {
    data = toml ? parse(text) : JSON.parse(text)
  } catch {
    throw Error(toml ? '请检查 TOML 格式。' : '请检查 JSON 格式。')
  }
  if (!object(data)) throw Error('配置必须为对象。')
  const { [key]: servers = {}, ...other } = data
  if (!object(servers) || !Object.values(servers).every(object)) throw Error('请检查 ' + key + ' 的结构。')
  return { other, names: Object.keys(servers) }
}

// Configuration is edited explicitly in the project checkout, never loaded as executable code.
export function extensions(project: Project, d: any) {
  const root = project.path
  if (root === realpathSync(homedir()) || root === '/') throw Error('请选择具体项目，不能编辑全局扩展配置。')
  if (realpathSync(root) !== root) throw Error('项目目录已移动，请重新打开。')
  if (d.action === 'list') {
    const skills: string[] = []
    const warnings: string[] = []
    for (const base of roots) {
      try {
        const dir = folder(root, base)
        if (!dir) continue
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (!entry.isDirectory() || !skillName.test(entry.name)) continue
          const path = join(base, entry.name, 'SKILL.md')
          if (lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile()) skills.push(path)
        }
      } catch { warnings.push(base) }
    }
    const mcp = configs.map((path) => {
      try {
        if (folder(root, dirname(path))) {
          const file = read(join(root, path))
          if (file.version) return { path, names: config(path, file.text).names, exists: true }
        }
        return { path, names: [], exists: false }
      } catch {
        warnings.push(path)
        return { path, names: [], exists: true }
      }
    })
    return { skills: skills.sort(), mcp, warnings }
  }

  const path = d.path
  if (typeof path !== 'string') throw Error('缺少扩展路径。')
  const name = path.split('/')[2]
  const skill = !!name && skillName.test(name) && roots.some((base) => path === base + '/' + name + '/SKILL.md')
  if (!skill && !configs.includes(path)) throw Error('不支持此扩展路径。')
  const target = join(root, path)
  folder(root, dirname(path))
  const before = read(target)
  if (d.action === 'read') return { version: before.version, text: before.text }
  if (d.action !== 'save' || d.confirmed !== true) throw Error('保存前请确认扩展内容。')
  if (typeof d.text !== 'string' || !d.text.trim() || Buffer.byteLength(d.text) > limit)
    throw Error('请输入 256 KB 以内的内容。')
  if (d.version !== before.version) throw Error('文件已变更，请关闭编辑器并重新读取。')
  if (!skill) {
    const next = config(path, d.text)
    const previous = before.version ? config(path, before.text).other : {}
    if (!isDeepStrictEqual(previous, next.other)) throw Error('此处仅允许更改 MCP 服务配置。')
  }
  folder(root, dirname(path), true)
  const tmp = join(dirname(target), '.abf-' + randomUUID())
  const fd = openSync(tmp, 'wx', before.mode)
  try {
    try { writeFileSync(fd, d.text) } finally { closeSync(fd) }
    if (read(target).version !== before.version) throw Error('文件已变更，请重新读取。')
    if (before.version) renameSync(tmp, target)
    else linkSync(tmp, target)
  } finally {
    if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp)
  }
  return true
}
