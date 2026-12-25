export type Entity = { name: string; type: string; properties: string }
export type Fact = {
  id: string
  subject: string
  predicate: string
  object: string
  validFrom: number | null
  validTo: number | null
  confidence: number
  source: string
  drawer: string
  adapter: string
  closet: string
  extracted: number
}
export type GraphPage = {
  rows: Fact[]
  candidates: Entity[]
  matches: number
  entities: number
  total: number
  active: number
  future: number
  predicates: string[]
  distances: Record<string, number>
}
export type MineStatus = {
  id: string
  wing: string
  source: string
  phase: 'scanning' | 'ready' | 'running' | 'finished' | 'cancelled' | 'failed'
  files: number
  processed: number
  unchanged: number
  skipped: number
  failed: number
  added: number
  retired: number
  stale: number
  errors: string[]
  current: string
}
export type TeamEvent = {
  origin: string
  seq: number
  time: number
  author: string
  recipient: string
  kind: 'message' | 'task' | 'ack' | 'patch' | 'artifact' | 'memory'
  thread: string
  topic: string
  body: string
  status: string
  branch: string
  base: string
  done: string
  artifact: string
  name: string
  memory: string
}
export type TeamState = {
  id: string
  wing: string
  mode: 'host' | 'guest' | 'offline'
  last: number
  error: string
  invites: string[]
  origin: string
  peers: number
  total: number
  events: TeamEvent[]
  rooms: { id: string; wing: string; label: string; recall: number }[]
}
