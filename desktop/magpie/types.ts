export type MagpieStage = 'check' | 'pull' | 'toolchain' | 'build' | 'verify' | 'activate' | 'start' | 'stop'
export type MagpieStatus = {
  source?: 'system' | 'managed'
  executable?: string
  native?: boolean
  nativeManaged?: boolean
  version?: string
  latest?: string
  revision?: string
  previous?: string
  checkedAt?: number
  automatic: boolean
  deferred?: boolean
  autoStart: boolean
  connected: boolean
  gateway?: string
  gatewayVersion?: string
  external?: boolean
  generation: number
  busy?: MagpieStage
  progress?: number
  error?: string
  updateError?: string
  gatewayError?: string
  viewError?: string
}
