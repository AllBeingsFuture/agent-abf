export type ReplyMedia = { kind: 'image' | 'video'; path: string; src: string }

export function mediaKind(path: string): ReplyMedia['kind'] | undefined {
  if (/\.(?:png|apng|jpe?g|gif|webp|avif|bmp|ico|svg|heic|heif|tiff?)$/i.test(path)) return 'image'
  if (/\.(?:mp4|m4v|mov|webm|ogv|mkv|avi)$/i.test(path)) return 'video'
}

// Recheck the destination in the main process before opening it.
export function replyTarget(href: unknown) {
  if (typeof href !== 'string' || href.length > 8192 || href !== href.trim() || /[\\\p{Cc}]/u.test(href)) return
  try {
    if (/^https?:\/\//i.test(href)) {
      const url = new URL(href)
      if (url.username || url.password) return
      return { url: url.href }
    }
    const local = href.replace(/^file:\/\/(?=\/)/i, '').split(/[?#]/, 1)[0]
    const decoded = decodeURIComponent(local).replace(/^(?:\.\/)+/, '')
    if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(decoded) || /[\\\p{Cc}]/u.test(decoded)) return
    const path = decoded.replace(/:\d+(?::\d+)?$/, '')
    if (!path || path.split('/').includes('..')) return
    return { path }
  } catch {
    return
  }
}
