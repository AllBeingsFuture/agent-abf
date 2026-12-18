import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { english } from './english.js'

let englishEnabled = false
let file: string

// Read before creating the tray, including when abf starts without a window.
export function loadLanguage(dir: string) {
  file = join(dir, 'english.enabled')
  englishEnabled = existsSync(file)
}

export function language() {
  return englishEnabled ? 'en' : 'zh-CN'
}

export function saveLanguage(value: unknown) {
  if (value === 'en') writeFileSync(file, '', { mode: 0o600 })
  else if (value === 'zh-CN') rmSync(file, { force: true })
  else throw Error('Invalid language')
  englishEnabled = value === 'en'
}

export function nativeText(label: string): string {
  return englishEnabled && Object.hasOwn(english, label) ? english[label as keyof typeof english] : label
}
