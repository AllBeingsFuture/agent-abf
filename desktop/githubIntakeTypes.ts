export type IntakeOptions = {
  enabled: boolean
  repo: string
  originHash: string
  label: string
  assignee: string
  next: number
  checked?: number
  received?: number
  failures?: number
  error?: string
}
