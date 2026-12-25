export type ReplyMedia = { kind: 'image' | 'video'; path: string; src: string }
export type ReplyFile = { kind: 'file'; path: string; size: number; mtimeMs: number; canQuickLook: boolean }

export function mediaKind(path: string): ReplyMedia['kind'] | undefined {
  if (/\.(?:png|apng|jpe?g|gif|webp|avif|bmp|ico|svg|heic|heif|tiff?)$/i.test(path)) return 'image'
  if (/\.(?:mp4|m4v|mov|webm|ogv|mkv|avi)$/i.test(path)) return 'video'
}

const documents = /\.(?:pdf|txt|md|markdown|rtfd?|epub|docx?|xlsx?|pptx?|pages|numbers|key|odt|ods|odp|csv|tsv)$/i
const webPage = /\.(?:html?|xhtml|webarchive)$/i
const audio = /\.(?:mp3|m4[ab]|aac|wav|aiff?|flac|ogg|opus|caf)$/i
const archive = /\.(?:zip|7z|rar|tar|tgz|gz|bz2|xz)$/i

// Open known deliverables like Finder. Keep source, configuration and unknown files in Quick Look.
export function replyFileAction(path: string, directory = false) {
  if (/\.(?:command|app)$/i.test(path)) return 'run'
  if (directory || documents.test(path) || webPage.test(path) || audio.test(path) || archive.test(path) ||
      /\.(?:dmg|pkg)$/i.test(path)) return 'open'
  return mediaKind(path) ?? 'quickLook'
}

// Recheck the destination in the main process before opening it.
export function replyTarget(href: unknown, windows = false) {
  if (typeof href !== 'string' || href.length > 8192 || href !== href.trim() || /\p{Cc}/u.test(href)) return
  if (href.includes('\\') && (!windows || /^https?:/i.test(href))) return
  try {
    if (/^https?:\/\//i.test(href)) {
      const url = new URL(href)
      if (url.username || url.password) return
      return { url: url.href }
    }
    const local = href.replace(/^file:\/\/(?=\/)/i, '').split(/[?#]/, 1)[0]
    let decoded = decodeURIComponent(local)
    if (windows) {
      decoded = decoded.replaceAll('\\', '/')
      if (/^file:\/\/\//i.test(href)) decoded = decoded.replace(/^\/(?=[a-z]:\/)/i, '')
    }
    decoded = decoded.replace(/^(?:\.\/)+/, '')
    if (decoded.startsWith('//') || /[\\\p{Cc}]/u.test(decoded)) return
    const drive = windows && /^[a-z]:\/(?!\/)/i.test(decoded)
    const path = drive && decoded.length === 3 ? decoded : decoded.replace(/:\d+(?::\d+)?$/, '').replace(/\/+$/, '')
    if (windows && path.slice(drive ? 2 : 0).includes(':')) return
    // README.md:13 looks like a URI. Only allow it if removing the location leaves the filename itself.
    const scheme = drive ? undefined : /^([a-z][\w+.-]*):/i.exec(decoded)?.[1]
    if (scheme && (scheme !== path || !/\.\w+$/.test(path))) return
    // Keep the displayed filename consistent with the path resolved in the main process.
    if (!path || path.split('/').some(part => part === '.' || part === '..')) return
    return { path }
  } catch {
    return
  }
}
