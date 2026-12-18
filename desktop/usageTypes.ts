export type ReportedTokens = {
  totalTokens: number
  inputTokens: number
  outputTokens: number
  cachedReadTokens?: number | null
  cachedWriteTokens?: number | null
}
export type UsageRow = {
  day: string; task: string; agent: string; model: string
  calls: number; reported: number
  total: number; input: number; output: number; reads: number; writes: number
}
export type UsageReport = { dates: string[]; rows: UsageRow[] }
