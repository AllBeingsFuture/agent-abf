import { prompts } from './prompts.js'

// An estimate for choosing excerpts, not a tokenizer or a billing counter.
// UTF-8 bytes account for CJK and emoji instead of assuming four characters/token.
export const estimateTokens = (text: string) => Math.ceil(Buffer.byteLength(text) / 3)

// Bound automatic additions only. Current requests, quoted selections, custom
// rules and required handoffs are protected even when they exceed this target.
export class PromptBudget {
  remaining: number
  constructor(protectedText: string, usage?: { size: number; used: number }, cap = 6000) {
    const target = usage && usage.size > 0
      ? Math.min(cap, Math.floor(usage.size / 16), usage.size - usage.used) : cap
    this.remaining = Math.max(0, target - estimateTokens(protectedText))
  }
  include(text: string) {
    const cost = estimateTokens(text)
    if (cost > this.remaining) return false
    this.remaining -= cost
    return true
  }
}

// Keep the start and the latest conclusion without splitting UTF-8 characters.
export function tokenExcerpt(text: string, tokens: number) {
  const bytes = Buffer.from(text)
  if (bytes.length <= tokens * 3) return text
  const half = Math.floor((tokens * 3 - Buffer.byteLength(prompts.excerptGap)) / 2)
  if (half < 4) return ''
  let end = half, start = bytes.length - half
  while ((bytes[end] & 0xc0) === 0x80) end--
  while ((bytes[start] & 0xc0) === 0x80) start++
  return bytes.toString('utf8', 0, end) + prompts.excerptGap + bytes.toString('utf8', start)
}

// Retrieval-only stop words. Stored content and the user's request stay verbatim.
const generic = /修复|修改|处理|优化|调整|检查(?!点)|排查|看看|看下|继续|一下|这个|这些|那个|那些|还有|除了|帮我|麻烦|我们|等下|集中|一起|然后|如果没有|好的|\b(?:please|fix|check|continue|proceed|do|it|this|that|these|those|again|also|next|go ahead|and|then|more|the)\b/giu
function topic(text: string) {
  // Retain technical names (C++, GPT-6.3) and single characters inside words.
  const cleaned = text.slice(0, 1000).normalize('NFKC').replace(generic, ' ')
  const words = cleaned.match(/[\p{L}\p{N}_][\p{L}\p{N}_+#-]*(?:\.[\p{L}\p{N}_+#-]+)*/gu) ?? []
  return words.filter(word => word.length > 1 && !/^(?:的|有|没|点|吗|呢|吧|了|先|再|就|还|在|不|是)+$/.test(word)).join(' ')
}

export function recallQuery(query: string, history: { role: string; text: string }[] = []) {
  const current = topic(query)
  if (current || !query.match(generic)) return current
  // A generic follow-up refers to the nearest substantive user request, never
  // an assistant suggestion or a coincidental word in an unrelated memory.
  for (let i = history.length - 1, left = 3; i >= 0 && left; i--) {
    const message = history[i]
    if (message.role !== 'user' || /^\s*\//.test(message.text) || message.text === query) continue
    left--
    const previous = topic(message.text)
    if (previous) return previous
  }
  return ''
}

export function terms(text: string) {
  const result: string[] = []
  for (const token of text.toLowerCase().match(/[\p{Script=Han}]+|[\p{L}\p{N}_]+/gu) ?? []) {
    if (/\p{Script=Han}/u.test(token)) {
      if (token.length === 1) result.push(token)
      for (let i = 1; i < token.length; i++) result.push(token.slice(i - 1, i + 1))
    } else if (token.length > 1) result.push(token)
  }
  return result
}
