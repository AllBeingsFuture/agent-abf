import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse as parsePath, posix, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { applyEdits, modify } from 'jsonc-parser'
import { parse } from 'smol-toml'
import { parseTOML } from 'toml-eslint-parser'
import type { Project } from './shared.js'

const roots = ['.agents/skills', '.claude/skills', '.codex/skills']
const limit = 256 * 1024
// Claude stores other account and project state in the same JSON file.
const sharedLimit = 4 * 1024 * 1024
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
      throw Error('扩展目录必须是普通文件夹，不能使用链接。')
  }
  return path
}

function read(path: string, max = limit) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return { text: '', version: '', mode: 0o600 }
  if (!info.isFile() || info.nlink !== 1) throw Error('仅支持普通配置文件，不能使用链接。')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > max) throw Error('仅支持 ' + max / 1024 + ' KB 以内的配置文件。')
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
  return { other, servers, names: Object.keys(servers) }
}

// Work with syntax ranges so comments, quoted keys and multiline values outside
// the MCP tables survive a save. Root dotted assignments must precede tables.
function tomlSections(text: string) {
  let body
  try { body = parseTOML(text).body[0].body } catch { throw Error('请检查 TOML 格式。') }
  let mcp = '', rest = '', offset = 0
  let insert: number | undefined
  for (const node of body) {
    const [start, end] = node.range
    rest += text.slice(offset, start)
    if (node.type === 'TOMLTable') insert ??= rest.length
    const key = node.key.keys[0]
    if ((key.type === 'TOMLBare' ? key.name : key.value) === 'mcp_servers') {
      const newline = text.indexOf('\n', end)
      offset = newline < 0 ? text.length : newline + 1
      mcp += text.slice(start, offset)
    } else {
      offset = start
    }
  }
  rest += text.slice(offset)
  insert ??= rest.length
  return { mcp, before: rest.slice(0, insert), after: rest.slice(insert) }
}

// Never send unrelated user settings to the renderer or accept changes to them.
function globalMcp(path: string, text: string, update?: string) {
  const current = config(path, text)
  if (update == null) return path.endsWith('.json')
    ? JSON.stringify({ mcpServers: current.servers }, null, 2) + '\n'
    : tomlSections(text).mcp
  const next = config(path, update)
  if (Object.keys(next.other).length) throw Error('此处仅允许更改 MCP 服务配置。')
  let result
  if (path.endsWith('.json')) {
    result = applyEdits(text, modify(text, ['mcpServers'], next.servers, {}))
  } else {
    const { before, after } = tomlSections(text)
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    const separator = before && !before.endsWith('\n') ? eol : ''
    result = before + separator + update.trimEnd().replace(/\r?\n/g, eol) + eol + after
  }
  const merged = config(path, result)
  if (!isDeepStrictEqual(current.other, merged.other) || !isDeepStrictEqual(next.servers, merged.servers))
    throw Error('无法保留原有配置，未保存。')
  return result
}

// The renderer selects a scope and a known relative path, never a filesystem root.
export function extensions(project: Project | undefined, d: any) {
  const global = d.scope === 'global'
  if (global ? project || d.project != null : !project || (d.scope != null && d.scope !== 'project'))
    throw Error('请选择有效的配置范围。')
  const home = realpathSync(homedir())
  const root = project?.path ?? home
  if (root === '/' || (!global && (root === home || project?.removed || project?.id === 'chat')))
    throw Error('请选择具体项目。')
  if (realpathSync(root) !== root) throw Error('目录已移动，请重新打开。')
  const configs = [global ? '.claude.json' : '.mcp.json', '.codex/config.toml']
  function location(path: string) {
    const custom = global && (path.startsWith('.codex/') ? process.env.CODEX_HOME
      : path.startsWith('.claude') ? process.env.CLAUDE_CONFIG_DIR : undefined)
    if (!custom) return { root, path, label: (global ? '~/' : '') + path }
    if (!isAbsolute(custom) || custom === parsePath(custom).root) throw Error('Agent 配置目录必须是有效的绝对路径。')
    const label = join(custom, path.replace(/^\.(codex|claude)\//, ''))
    const volume = parsePath(label).root
    return { root: volume, path: label.slice(volume.length).split(sep).join('/'), label }
  }
  if (d.action === 'list') {
    const skills: string[] = []
    const warnings: string[] = []
    const labels: Record<string, string> = {}
    for (const base of roots) {
      try {
        const dirPath = location(base)
        labels[base] = dirPath.label
        const dir = folder(dirPath.root, dirPath.path)
        if (!dir) continue
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (!entry.isDirectory() || !skillName.test(entry.name)) continue
          const path = posix.join(base, entry.name, 'SKILL.md')
          if (lstatSync(join(dir, entry.name, 'SKILL.md'), { throwIfNoEntry: false })?.isFile()) {
            labels[path] = join(dirPath.label, entry.name, 'SKILL.md')
            skills.push(path)
          }
        }
      } catch { warnings.push(base) }
    }
    const mcp = configs.map((path) => {
      try {
        const target = location(path)
        labels[path] = target.label
        if (folder(target.root, dirname(target.path))) {
          const file = read(join(target.root, target.path), global ? sharedLimit : limit)
          if (file.version) return { path, names: config(path, file.text).names, exists: true }
        }
        return { path, names: [], exists: false }
      } catch {
        warnings.push(path)
        return { path, names: [], exists: true }
      }
    })
    return { skills: skills.sort(), roots, labels, mcp, warnings }
  }

  const path = d.path
  if (typeof path !== 'string') throw Error('缺少扩展路径。')
  const name = path.split('/')[2]
  const skill = !!name && skillName.test(name) && roots.some((base) => path === base + '/' + name + '/SKILL.md')
  if (!skill && !configs.includes(path)) throw Error('不支持此扩展路径。')
  const file = location(path)
  const target = join(file.root, file.path)
  const shared = global && !skill
  const max = shared ? sharedLimit : limit
  folder(file.root, posix.dirname(file.path))
  const before = read(target, max)
  if (d.action === 'read') {
    const text = shared && before.version ? globalMcp(path, before.text) : before.text
    if (Buffer.byteLength(text) > limit) throw Error('MCP 配置超过 256 KB。')
    return { version: before.version, text, label: file.label }
  }
  if (d.action !== 'save' || d.confirmed !== true) throw Error('保存前请确认扩展内容。')
  if (typeof d.text !== 'string' || !d.text.trim() || Buffer.byteLength(d.text) > limit)
    throw Error('请输入 256 KB 以内的内容。')
  if (d.version !== before.version) throw Error('文件已变更，请关闭编辑器并重新读取。')
  let text = d.text
  if (shared) {
    text = globalMcp(path, before.version ? before.text : path.endsWith('.json') ? '{}' : '', text)
    if (Buffer.byteLength(text) > max) throw Error('配置文件过大，未保存。')
  } else if (!skill) {
    const next = config(path, d.text)
    const previous = before.version ? config(path, before.text).other : {}
    if (!isDeepStrictEqual(previous, next.other)) throw Error('此处仅允许更改 MCP 服务配置。')
  }
  folder(file.root, posix.dirname(file.path), true)
  const tmp = join(dirname(target), '.abf-' + randomUUID())
  const fd = openSync(tmp, 'wx', before.mode)
  try {
    try { writeFileSync(fd, text) } finally { closeSync(fd) }
    if (read(target, max).version !== before.version) throw Error('文件已变更，请重新读取。')
    if (before.version) renameSync(tmp, target)
    else linkSync(tmp, target)
  } finally {
    if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp)
  }
  return true
}
