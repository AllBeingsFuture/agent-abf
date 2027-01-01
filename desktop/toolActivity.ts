import type { ToolCallUpdate } from '@agentclientprotocol/sdk/unstable'
import { stripVTControlCharacters } from 'node:util'
import { updateToolEdits } from './activity.js'
import type { Message } from './shared.js'

const limit = 8192
const omitted = '\n…（中间内容已截断）…\n'
function clip(text: string, max = limit) {
  if (text.length <= max) return text
  // Keep the last lines of a failed command as well as the start of the log.
  const tail = Math.floor((max - omitted.length) / 2)
  return text.slice(0, max - omitted.length - tail) + omitted + text.slice(-tail)
}

const privateField = /authorization|cookie|passw(or)?d|secret|api[_-]?key|token|(?:private|access)[_-]?key|^env$|^blob$/i

type TerminalStream = { tail: string; overflow: boolean; inKey: boolean }
const streams = new WeakMap<Message, TerminalStream>()

function cleanPlain(text: string, stream?: TerminalStream) {
  if (stream?.inKey) text = '-----BEGIN PRIVATE KEY-----\n' + text
  return text.replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(-----END [^\n]*PRIVATE KEY-----|$)/g, (_, end) => {
    if (stream) stream.inKey = !end
    return '***'
  })
    .replace(/(https?:\/\/)[^\s/@]+@/gi, '$1***@')
    .replace(/(?:github_pat_|gh[opusr]_|sk-)[\w-]{8,}/gi, '***')
    .replace(/((?:authorization|cookie|password|passwd|secret|api[_-]?key|token|access[_-]?key)\b["']?[ \t]*[:=][ \t]*|(?:bearer|--(?:password|token|api-key))[ \t]+).*/gi, '$1***')
}

function cleanJson(text: string, indent: number) {
  if (!/^\s*[{\[]/.test(text) || !/[}\]]\s*$/.test(text)) return
  try { return structuredText(JSON.parse(text), indent) }
  catch { /* Code or an incomplete JSON document. */ }
}

function clean(text: string, stream?: TerminalStream) {
  const plain = stripVTControlCharacters(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
  // Mask values before serialising JSON. A line-oriented replacement would
  // consume closing quotes and unrelated fields on the same line.
  if (!stream?.inKey && /^[ \t]*[{\[]/m.test(plain)) {
    const json = cleanJson(plain, stream ? 0 : 2)
    if (json != null) return json + (plain.endsWith('\n') ? '\n' : '')
    // Multiple JSON records can arrive in the same chunk as ordinary logs.
    if (plain.includes('\n') && !plain.includes('PRIVATE KEY-----'))
      return plain.split('\n').map(line => cleanJson(line, 0) ?? cleanPlain(line)).join('\n')
  }
  return cleanPlain(plain, stream)
}

// Only publish complete lines. A chunk can end inside a credential or an
// escape sequence. The bounded pending fragment never enters saved state.
function appendTerminal(message: Message, chunk: string, finished: boolean) {
  const stream = streams.get(message) ?? { tail: '', overflow: false, inKey: false }
  let text = stream.tail + chunk
  if (stream.overflow) {
    const newline = text.indexOf('\n')
    if (newline < 0) {
      if (finished) streams.delete(message)
      return
    }
    text = text.slice(newline)
    stream.overflow = false
  }
  const end = finished ? text.length : text.lastIndexOf('\n') + 1
  let ready = text.slice(0, end)
  stream.tail = text.slice(end)
  if (stream.tail.length > limit) {
    ready += stream.tail.slice(0, limit) + '…（长行已截断）'
    stream.tail = ''
    stream.overflow = true
  }
  if (ready) message.output = clip((message.output ?? '') + clean(ready, stream))
  if (finished) streams.delete(message)
  else streams.set(message, stream)
}

function record(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}
const string = (value: unknown) => typeof value === 'string' ? value : ''

// Only keep displayable arguments. Never serialise a whole call, environment,
// file replacement, attachment or arbitrary provider metadata into a message.
const fields = ['language', 'intent', 'file', 'path', 'file_path', 'pattern', 'query', 'queries', 'url',
  'action', 'source', 'command', 'commands', 'code']
function argumentsForDisplay(args: Record<string, unknown>) {
  const result: Record<string, string> = {}
  let remaining = limit
  for (const key of fields) {
    const value = args[key]
    const text = Array.isArray(value) ? value.map(string).filter(Boolean).join('\n') : string(value)
    if (!text) continue
    result[key] = clip(clean(text), remaining)
    remaining -= result[key].length
    if (remaining < 64) break
  }
  return result
}

function structuredText(value: unknown, indent = 2) {
  // A provider may return structured data instead of text. Exclude private
  // fields before formatting, including credentials nested in objects.
  try {
    return JSON.stringify(value, (key, item) =>
      privateField.test(key) ? '***' : typeof item === 'string' ? cleanPlain(item) : item, indent)
  } catch {
    return '无法显示结构化结果'
  }
}

function resultText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.flatMap(block =>
    block?.type === 'text' ? [string(block.text)] : []).join('\n')
  const result = record(value)
  if (!result) return ''
  const text = Array.isArray(result.content) ? resultText(result.content) : string(result.content)
  if (text) return text
  if (result.structuredContent != null) return structuredText(result.structuredContent)
  return [string(result.stdout), string(result.stderr)].filter(Boolean).join('\n') || string(result.output)
}

export function updateToolMessage(message: Message, update: ToolCallUpdate, title = update.title) {
  const meta = update._meta
  const input = record(update.rawInput)
  const raw = record(update.rawOutput)
  const mcp = meta?.is_mcp_tool_call === true || update.name?.startsWith('mcp__') ||
    (typeof input?.server === 'string' && typeof input.tool === 'string') || message.toolKind === 'mcp'
  message.toolKind = mcp ? 'mcp' : update.kind ?? message.toolKind
  const split = message.text.lastIndexOf(' · ')
  const previous = split < 0 ? message.text : message.text.slice(0, split)
  const previousStatus = split < 0 ? '准备中' : message.text.slice(split + 3)
  const result = record(raw?.result)
  const error = string(raw?.error) || string(record(raw?.error)?.message)
  const exit = record(meta?.terminal_exit)?.exit_code ?? raw?.exit_code ?? raw?.exitCode
  if (typeof exit === 'number' && Number.isInteger(exit)) message.exitCode = exit
  // A status-only completion can follow an explicit failure. Do not infer
  // failure from log text or from a search reporting no matches.
  const failed = previousStatus === '失败' || error || raw?.isError === true || raw?.is_error === true ||
    result?.isError === true || result?.is_error === true ||
    (message.toolKind === 'execute' && message.exitCode != null && message.exitCode !== 0)
  const status = failed ? '失败' : update.status
    ? { failed: '失败', completed: '完成', pending: '准备中', in_progress: '执行中' }[update.status]
    : previousStatus
  const command = message.toolKind === 'execute' && string(input?.command)
  if (command && /^(?:bash|shell|terminal|run command|工具)?$/i.test(title || previous)) title = command
  message.text = (title ? clip(clean(title)) : previous || '工具') + ' · ' + status

  if (message.toolKind === 'edit') updateToolEdits(message, update)
  if (input && (mcp || message.toolKind === 'search' || message.toolKind === 'read' || message.toolKind === 'fetch')) {
    const args = argumentsForDisplay(mcp ? record(input.arguments) ?? input : input)
    if (Object.keys(args).length) message.toolArgs = args
  }
  const cwd = string(record(meta?.terminal_info)?.cwd) || (!mcp && string(input?.cwd))
  if (cwd) message.toolCwd = clip(clean(cwd), 1024)

  // A command description at startup and MCP progress are not results.
  const finished = status === '完成' || status === '失败'
  const content = update.content?.flatMap(c =>
    c.type === 'content' && c.content.type === 'text' ? [c.content.text] : []).join('\n')
  const preview = !finished && update.rawOutput == null &&
    (message.toolKind === 'execute' || mcp || update.status === 'pending' || !!input)
  const progress = string(record(meta?.mcp_output_delta)?.data) || (preview && content)
  const output = error || (!preview && content) || (message.toolKind !== 'edit' && message.toolKind !== 'think'
    ? resultText(raw?.result ?? update.rawOutput) : '')
  const chunk = string(record(meta?.terminal_output_delta ?? meta?.terminal_output)?.data)
  if (finished || output || chunk) delete message.toolProgress
  else if (progress) message.toolProgress = clip(clean(progress))
  if (output) {
    streams.delete(message)
    message.output = clip(clean(output))
  } else if (chunk || (finished && streams.has(message))) appendTerminal(message, chunk, finished)
}
