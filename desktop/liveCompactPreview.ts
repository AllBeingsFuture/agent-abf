// Budgets are in UTF-8 bytes, including for CJK logs. Only encode a bounded
// slice, even for a single very long line of JSON or minified code.
function clip(text: string, limit: number, tail = false) {
  const bytes = Buffer.from(tail ? text.slice(-limit - 1) : text.slice(0, limit + 1))
  if (bytes.length <= limit) return text
  const content = limit - Buffer.byteLength('…')
  let cut = tail ? bytes.length - content : content
  while ((bytes[cut] & 0xc0) === 0x80) cut += tail ? 1 : -1
  return tail ? '…' + bytes.toString('utf8', cut) : bytes.toString('utf8', 0, cut) + '…'
}

function edge(lines: string[], limit: number, tail = false) {
  const groups: { text: string; count: number }[] = []
  let complete = 0
  // Charge repeated rows only for their count marker. Keep the edges disjoint.
  const span = Math.max(1, Math.min(24, Math.floor((lines.length - 1) / 2)))
  for (const row of tail ? lines.slice(-span).reverse() : lines.slice(0, span)) {
    const last = groups.at(-1)
    if (last?.text === row) {
      if (last.count === 1) limit -= Buffer.byteLength('[×24] ')
      if (limit < 0) break
      last.count++
    } else {
      const size = row.length > limit ? row.length : Buffer.byteLength(row)
      if (size > limit) {
        if (!complete) return { text: clip(row, limit, tail), complete }
        break
      }
      groups.push({ text: row, count: 1 })
      limit -= size + 1
    }
    complete++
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
  const limit = Math.min(384, Math.floor(bytes / 14))
  const head = edge(lines, limit), tail = edge(lines, limit, true)
  const first = head.complete + 1, last = lines.length - tail.complete
  const gap = first === last ? 'L' + first : 'L' + first + '-L' + last
  const parts = [clip(structured(text, lines), Math.min(192, limit)), head.text, '[… ' + gap + ' …]']
  const seen = new Set<string>()
  let room = Math.min(576, limit * 2)
  // A stack trace or diff can precede the actual failure by hundreds of rows.
  let traceRoom = Math.floor(room / 3)
  for (let i = first - 1; i < last && room > 80; i++) {
    const row = lines[i]
    let at = row.search(diagnostic)
    if (at < 0) at = row.search(/错误|异常|失败/)
    if (at < 0 || seen.has(row)) continue
    const trace = at === 0 && /^(?:\s*(?:at |File ")|diff --git|@@|[+-]{3} )/.test(row)
    if (trace && traceRoom < 48) continue
    // Reserve space for the diagnostic itself even after a long path.
    const label = '[L' + (i + 1) + '] '
    const available = (trace ? Math.min(room, traceRoom) : room) - label.length - 1
    const prefix = clip(row.slice(0, at), Math.min(64, Math.floor(available / 4)), true)
    const snippet = prefix + clip(row.slice(at), Math.min(224, available - Buffer.byteLength(prefix)))
    if (head.text.includes(snippet) || tail.text.includes(snippet)) continue
    seen.add(row)
    parts.push(label + snippet)
    const cost = label.length + Buffer.byteLength(snippet) + 1
    room -= cost
    if (trace) traceRoom -= cost
  }
  parts.push(tail.text)
  if (stderr) {
    const end = clip(stderr.trimEnd(), Math.min(256, limit), true)
    const content = end.replace(/^…/, '')
    if (!tail.text.includes(content) && !head.text.includes(content)) parts.push('[stderr]\n' + end)
  }
  if (code != null) parts.push('[exit code ' + code + ']')
  parts.push('[shadow:' + target + '] ' + lines.length + ' lines, ' + bytes + ' B · live_compact_context read/find')
  return parts.filter(Boolean).join('\n') + '\n'
}
