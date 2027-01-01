import { isIP } from 'node:net'

// The link comes from magpie web. Never load its key-bearing URL in Chromium.
export function magpiePage(link: string) {
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/\?k=([\w.~-]{16,})$/.exec(link)
  if (!match || Number(match[1]) > 65535) return
  const [, port, key] = match
  return { origin: new URL(link).origin, cookie: 'magpie_web_' + port, key }
}

// HTTP cookies are shared across ports. Apply this to every resource, including
// redirects, subframes and background requests in the dedicated session.
export function magpieRequest(origin: string, address: string, type: string) {
  const url = URL.parse(address)
  if (!url || url.username || url.password) return false
  if (url.protocol === 'http:') return url.origin === origin
  if (type === 'mainFrame') return false
  if (type === 'subFrame') return address === 'about:blank' || address === 'about:srcdoc'
  if (url.protocol === 'blob:') return url.origin === origin
  return type !== 'download' && url.protocol === 'data:'
}

// The system browser has its own cookies. Only an explicit user confirmation
// can open this URL, and only the destination origin belongs in that prompt.
export function magpieExternal(address: string, key: string, gateway?: string) {
  if (/[\s\\\u0000-\u001f\u007f]/.test(address)) return
  const url = URL.parse(address)
  if (!url || url.username || url.password || url.searchParams.has('k')) return
  if (url.protocol === 'http:') {
    // Match the raw path to exclude URL normalization, query strings and any
    // fragment except the official artifact install action. IDs are base32.
    if (!gateway || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(gateway) || !address.startsWith(gateway)) return
    const path = address.slice(gateway.length)
    if (path !== '/deepseek-chat/' && !/^\/a\/[a-z2-7]{26}(?:@[1-9]\d*)?\/(?:#install)?$/.test(path)) return
  } else {
    if (!/^https:\/\//i.test(address)) return
    const host = url.hostname.replace(/\.$/, '')
    if (!host.includes('.') || host.endsWith('.localhost') || isIP(host)) return
  }
  try {
    if (!decodeURIComponent(url.href).includes(key)) return url
  } catch {}
}
