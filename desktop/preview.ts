import type { BrowserWindow, Rectangle } from 'electron'

export async function capturePreview(win: BrowserWindow, rect: Rectangle) {
  const contents = win.webContents
  const frame = contents.mainFrame.frames.find((child) => child.name === 'abf-preview')
  if (!frame || !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(frame.url)) {
    throw Error('请先加载本地页面，再框选。')
  }
  const url = new URL(frame.url)
  const { x, y, width, height } = rect
  const [w, h] = win.getContentSize()
  if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 ||
      width < 1 || height < 1 || x + width > w || y + height > h) {
    throw Error('预览区域无效，请重新框选。')
  }
  const image = await contents.capturePage({ x, y, width, height })
  if (image.isEmpty()) throw Error('无法截取预览，请重试。')
  // Strip query strings and fragments from the message draft.
  return { page: url.origin + url.pathname, bytes: image.toPNG() }
}
