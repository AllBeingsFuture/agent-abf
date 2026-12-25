import type { Grants, Limit } from './access.js'

export type MobileStatus = {
  enabled: boolean
  background: boolean
  awake: boolean
  url: string
  hasToken: boolean
  grants: Grants
  limit: Limit
  error: string
  connected: boolean
  authenticated: boolean
  device?: { name: string; lastSeen?: number }
  pairing?: { qr?: string; expiresAt: number; name?: string; code?: string; approving: boolean }
}
