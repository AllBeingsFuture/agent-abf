// Budgets are in UTF-8 bytes, including for CJK logs. Only encode a bounded
// slice, even for a single very long line of JSON or minified code.
function clip(text: string, limit: number, tail = false) {
  const bytes = Buffer.from(tail ? text.slice(-limit - 1) : text.slice(0, limit + 1))
  if (bytes.length <= limit) return text
  let cut = tail ? bytes.length - limit : limit
  while ((bytes[cut] & 0xc0) === 0x80) cut += tail ? 1 : -1
  return tail ? '…' + bytes.toString('utf8', cut) : bytes.toString('utf8', 0, cut) + '…'
}

function edge(lines: string[], limit: number, tail = false) {
  const groups: { text: string; count: number }[] = []
  let complete = 0
  for (const row of tail ? lines.slice(-24).reverse() : lines.slice(0, 24)) {
    const size = row.length > limit ? row.length : Buffer.byteLength(row)
    if (size > limit) {
      if (!complete) return { text: clip(row, limit, tail), complete }
      break
    }
    const last = groups.at(-1)
    if (last && last.text === row) last.count++
    else groups.push({ text: row, count: 1 })
    complete++
    limit -= size + 1
  }
  if (tail) groups.reverse()
  const text = groups.map(({ text, count }) => count > 1 ? '[×' + count + '] ' + text : text).join('\n')
  return { text, complete }
}

// The original bytes are archived by Live Compact before this sample is sent.
// Keep the target once. The MCP tool describes the read range and find syntax.
export function concisePreview(text: string, target: string, bytes: number, code: number | undefined,
  stderr: string | undefined, diagnostic: RegExp, structured: (text: string, lines: string[]) => string) {
  const lines = text.replace(/\n$/, '').split('\n')
  const limit = Math.min(720, Math.floor(bytes / 9))
  const head = edge(lines, limit), tail = edge(lines, limit, true)
  const first = head.complete + 1, last = lines.length - tail.complete
  const gap = first === last ? 'L' + first : 'L' + first + '-L' + last
  const parts = [structured(text, lines), head.text, '[… ' + gap + ' …]']
  const seen = new Set<string>()
  let room = Math.min(1200, limit * 2)
  for (let i = first - 1; i < last && room > 80; i++) {
    const row = lines[i]
    let at = row.search(diagnostic)
    if (at < 0) at = row.search(/错误|异常|失败/)
    if (at < 0) continue
    // Keep the diagnostic itself even when a long path precedes it.
    const snippet = clip(row.slice(0, at), 96, true) + clip(row.slice(at), 320)
    if (seen.has(snippet) || head.text.includes(snippet) || tail.text.includes(snippet)) continue
    if (Buffer.byteLength(snippet) > room) continue
    seen.add(snippet)
    const part = '[L' + (i + 1) + '] ' + snippet
    parts.push(part)
    room -= Buffer.byteLength(part) + 1
  }
  parts.push(tail.text)
  if (stderr && !tail.text.includes(stderr.trimEnd())) parts.push('[stderr]\n' + stderr)
  if (code != null) parts.push('[exit code ' + code + ']')
  parts.push('[shadow:' + target + '] ' + lines.length + ' lines, ' + bytes + ' B · live_compact_context read/find')
  return parts.filter(Boolean).join('\n') + '\n'
}
