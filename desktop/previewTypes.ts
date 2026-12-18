export type BrowserAction =
  | { action: 'snapshot' | 'screenshot' | 'console' | 'network' | 'reload' | 'back' | 'forward' }
  | { action: 'navigate'; url: string }
  | { action: 'click'; selector: string }
  | { action: 'type'; selector: string; text: string }
  | { action: 'scroll'; dy: number }

export type BrowserResult = { text: string; image?: string }
export type PreviewState = {
  url: string
  title: string
  error: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  popped: boolean
  allowed: boolean
  profile: string
  profiles: string[]
  peers: { id: string; seq: number; title: string }[]
  console: string[]
  network: string[]
  networkUntil: number
}
