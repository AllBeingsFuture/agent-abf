import { create } from 'zustand'

type Language = 'zh-CN' | 'en'
type Catalog = typeof import('../desktop/english').english
let english: Catalog | undefined

// App subscribes at the root so switching languages preserves mounted forms and drafts.
export const useLanguage = create<Language>(() => 'zh-CN')
export const locale = useLanguage.getState

export async function setLanguage(value?: string) {
  const language = value ?? await window.relay.call<Language>('language')
  if (language === 'en') english ??= (await import('../desktop/english')).english
  if (value) await window.relay.call('language', { value })
  useLanguage.setState(language === 'en' ? 'en' : 'zh-CN')
}

export function ui(key: keyof Catalog): string {
  return locale() === 'en' && english ? english[key] : key
}

// Only for built-in labels from shared status tables. User text is rendered directly.
export function uiLabel(label: string): string {
  if (locale() !== 'en' || !english) return label
  if (Object.hasOwn(english, label)) return english[label as keyof Catalog]
  const round = /^自动修复中 · 第 (\d+) 轮$/.exec(label)
  return round ? ui('自动修复中 · 第 {count} 轮').replace('{count}', round[1]) : label
}
