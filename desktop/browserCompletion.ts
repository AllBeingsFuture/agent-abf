import type { Message } from './shared.js'

const prefix = '::browser-complete{'
const marker = /^::browser-complete\{[ \t]*title[ \t]*=[ \t]*("(?:[^"\\\r\n]|\\.)*")[ \t]*\}/

// Parse the accumulated ACP message, never individual chunks. Keep the original
// transcript and its indices intact for history, forks and provider cursors.
export function browserReply({ role, agent, text }: Pick<Message, 'role' | 'agent' | 'text'>, live = false) {
  const titles: string[] = []
  if (role !== 'agent' || (agent && agent !== 'codex')) return { text, titles }
  const tail = live && text.slice(text.lastIndexOf('\n') + 1).replace(/^ {0,3}/, '')
  if (!text.includes(prefix) && !(tail && prefix.startsWith(tail))) return { text, titles }

  // A completion starts a line, but the next message may follow its closing
  // brace immediately. Leave quoted, indented and fenced examples alone.
  const lines = text.split('\n')
  const body: string[] = []
  let fence = ''
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1]
      if (close?.startsWith(fence)) fence = ''
      body.push(line)
      continue
    }
    let rest = line.replace(/^ {0,3}/, '')
    while (rest.startsWith(':')) {
      const match = marker.exec(rest)
      if (!match) {
        // Keep an unfinished last line out of the streaming Markdown. On
        // completion any unrecognized syntax is returned verbatim.
        if (live && i === lines.length - 1 && (prefix.startsWith(rest) || rest.startsWith(prefix))) line = ''
        break
      }
      let title: string
      try { title = JSON.parse(match[1]).trim() } catch { break }
      if (!title || /\p{Cc}/u.test(title)) break
      titles.push(title)
      line = rest = rest.slice(match[0].length).replace(/^[ \t]*/, '')
    }
    if (!line.trim() && (line !== lines[i] || (!body.length && titles.length))) continue
    fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? ''
    body.push(line)
  }
  return { text: body.join('\n'), titles }
}
