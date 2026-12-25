export const isWindows = window.relay.platform === 'win32'
export const isMac = window.relay.platform === 'darwin'
export const fileManager = isMac ? '访达' : isWindows ? '资源管理器' : '文件管理器'

// Plain-text menus and option labels cannot use flex gap.
export const metaGap = isWindows ? '\u2002' : ' · '
