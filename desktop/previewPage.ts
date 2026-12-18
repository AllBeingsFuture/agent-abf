import type { WebContents } from 'electron'
import type { BrowserAction } from './previewTypes.js'

// This function runs in an isolated Chromium world. Keep it self-contained and
// pass only data, without exposing an evaluator or a bridge to page scripts.
function inspectPage(a: BrowserAction, origin: string, expires: number) {
  if (location.origin !== origin || !document.body || Date.now() > expires)
    return { error: 'Page changed or action expired. Request a fresh snapshot.' }

  function visible(el: Element) {
    if (el.closest('[hidden],[inert],[aria-hidden="true"],[data-private],[data-sensitive]')) return false
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0 &&
      r.left < innerWidth && r.right > 0 &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  }

  function sensitive(el: Element) {
    const target = el.matches('input,textarea,[contenteditable],[role=textbox]') ? el : el.closest('label')?.control
    if (!target) return false
    if (target.matches('input[type=password],input[type=file],input[type=hidden]') || !visible(target)) return true
    const label = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
      ? target.labels?.[0]?.innerText.slice(0, 160) : ''
    const hint = ['id', 'name', 'autocomplete', 'placeholder', 'aria-label']
      .map(key => target.getAttribute(key)).concat(label || '').join(' ')
    return /passw|passwd|pwd|secret|token|otp|one.time|api.?key|cc-|card|cvv|cvc|\bpin\b|密码|密钥|验证码|卡号/i.test(hint)
  }

  if (a.action === 'scroll') {
    const options = { top: a.dy, behavior: 'instant' } as const
    const start = scrollY
    window.scrollBy(options)
    // Some apps scroll their central pane and keep the viewport fixed.
    if (scrollY === start) {
      let pane = document.elementFromPoint(innerWidth / 2, innerHeight / 2)
      while (pane && pane !== document.body) {
        if (pane.scrollHeight > pane.clientHeight && /auto|scroll/.test(getComputedStyle(pane).overflowY)) {
          pane.scrollBy(options)
          break
        }
        pane = pane.parentElement
      }
    }
  }
  if (a.action === 'click' || a.action === 'type') {
    let matches
    try {
      matches = document.querySelectorAll(a.selector)
    } catch {
      return { error: 'Invalid CSS selector.' }
    }
    const el = matches[0]
    if (matches.length !== 1 || !(el instanceof HTMLElement))
      return { error: 'Select exactly one element using a selector from the snapshot.' }
    if (!visible(el) || sensitive(el) || el.closest(':disabled,[aria-disabled=true]'))
      return { error: 'Hidden, disabled, or sensitive elements cannot be targeted.' }
    const r = el.getBoundingClientRect()
    const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2
    const y = (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2
    if (!el.contains(document.elementFromPoint(x, y))) return { error: 'Element obscured. Scroll or close the overlay first.' }
    if (a.action === 'click') {
      if (el.closest('a')?.protocol === 'javascript:') return { error: 'Script links are unsupported.' }
      el.click()
    } else {
      if (!(el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement &&
          ['text', 'search', 'email', 'url', 'tel', 'number'].includes(el.type))) || el.readOnly)
        return { error: 'Select an editable plain text field.' }
      el.focus()
      if (!el.isConnected || sensitive(el) || el.readOnly || el.matches(':disabled')) return { error: 'The input field changed.' }
      el.value = a.text
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: a.text }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }
  }

  function selector(target: Element) {
    let path = ''
    for (let el: Element | null = target; el; el = el.parentElement) {
      if (el.id && el.id.length <= 80) {
        const id = '#' + CSS.escape(el.id)
        if (document.querySelectorAll(id).length === 1) return id + path
      }
      if (!el.parentElement) return 'html' + path
      const index = Array.prototype.indexOf.call(el.parentElement.children, el) + 1
      path = '>:nth-child(' + index + ')' + path
      if (path.length > 256) break
    }
    return ''
  }

  const controls = 'button,a[href],input,textarea,summary,[role=button],[role=link],[role=checkbox]'
  const labels = new Map<Element, string>()
  let text = ''
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = 0; n < 1500 && text.length < 2000; n++) {
    const node = walker.nextNode()
    if (!node) break
    const el = node.parentElement
    if (!el || el.closest('script,style,input,textarea,select,[contenteditable],[role=textbox]') || !visible(el)) continue
    const part = node.nodeValue?.slice(0, 500).trim().replace(/\s+/g, ' ')
    if (!part) continue
    text += part + ' '
    const item = el.closest(controls)
    if (item) labels.set(item, (labels.get(item) || '') + part)
  }

  const items = document.querySelectorAll(controls)
  const lines = [origin + location.pathname.slice(0, 300) + ' · scroll ' + Math.round(scrollY) + 'px', text.trim()]
  for (let i = 0; i < Math.min(items.length, 500) && lines.length < 32; i++) {
    const el = items[i]
    if (!visible(el) || sensitive(el) || el.matches(':disabled,[aria-disabled=true]')) continue
    const css = selector(el)
    if (!css || css.length > 256) continue
    const name = el.getAttribute('aria-label') || el.getAttribute('placeholder') || labels.get(el) || ''
    lines.push(el.localName + ' ' + css + ' ' + name.slice(0, 80).replace(/\s+/g, ' '))
  }
  return { text: lines.join('\n').slice(0, 6000) }
}

export async function pageOperation(contents: WebContents, action: BrowserAction): Promise<string> {
  let command: BrowserAction
  if (action.action === 'click' || action.action === 'type') {
    const { selector } = action
    if (typeof selector !== 'string' || !selector.trim() || selector.length > 256)
      throw Error('Use a CSS selector of 1 to 256 characters.')
    if (action.action === 'type') {
      if (typeof action.text !== 'string' || action.text.length > 2000) throw Error('Input text cannot exceed 2000 characters.')
      command = { action: 'type', selector, text: action.text }
    } else command = { action: 'click', selector }
  } else if (action.action === 'scroll') {
    if (!Number.isSafeInteger(action.dy) || Math.abs(action.dy) > 5000) throw Error('The scroll distance must be an integer between -5000 and 5000.')
    command = { action: 'scroll', dy: action.dy }
  } else if (action.action === 'snapshot') command = { action: 'snapshot' }
  else throw Error('Unsupported page action.')

  if (contents.isLoadingMainFrame()) throw Error('Page loading. Try again shortly.')
  const origin = new URL(contents.getURL()).origin
  const args = JSON.stringify([command, origin, Date.now() + 5000])
  const code = '(' + inspectPage.toString() + ')(...' + args + ')'
  const result = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code }], false)
  if (typeof result?.text !== 'string') throw Error(result?.error || 'Cannot read the page.')
  return result.text
}
