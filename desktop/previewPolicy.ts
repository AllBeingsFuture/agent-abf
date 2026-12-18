import type { Rectangle } from 'electron'

export function localPage(address: string, base?: string) {
  try {
    if (typeof address !== 'string' || !address.trim() || address.length > 8192) return
    const url = new URL(address, base)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return url
  } catch {}
}

export function localAddress(address: string) {
  const page = localPage(address) ?? localPage('http://' + address)
  if (!page) throw Error('仅支持本机地址，例如 http://localhost:5173')
  return page.href
}

// Avoid sending URL parameters, fragments or credentials with captures and diagnostics.
export function pageLabel(address: string) {
  try {
    const url = new URL(address)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin + url.pathname
  } catch {}
  return ''
}

export function logLine(value: string) {
  return value.slice(0, 1000)
    .replace(/https?:\/\/[^\s"'<>]+/gi, pageLabel)
    .replace(/(authorization|bearer|cookie|password|secret|token|api[_-]?key)\b["']?\s*[:= ]\s*.*/gi, '$1 [已省略]')
    .slice(0, 500)
}

export function validateProfile(name: string) {
  if (typeof name !== 'string' || name !== name.trim() || !/^[\p{L}\p{N} _-]{1,32}$/u.test(name))
    throw Error('档案名限 1 至 32 个字母、汉字、数字、空格、下划线或短横线。')
  return name
}

export function viewRect(rect: Rectangle, [width, height]: number[], zoom: number) {
  const { x, y, width: w, height: h } = rect
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0)
    throw Error('预览区域无效。')
  const left = Math.round(x * zoom), top = Math.round(y * zoom)
  const right = Math.min(width, Math.round((x + w) * zoom))
  const bottom = Math.min(height, Math.round((y + h) * zoom))
  if (right <= left || bottom <= top) throw Error('预览区域超出窗口。')
  return { x: left, y: top, width: right - left, height: bottom - top }
}
