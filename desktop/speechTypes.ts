export type SpeechProvider = 'deepseek' | 'compatible' | 'magpie'
export type SpeechSettings = {
  input: SpeechProvider
  output: SpeechProvider
  voice: 'stella' | 'tide'
  baseUrl: string
  inputModel: string
  outputModel: string
  outputVoice: string
  magpieInputModel: string
  magpieOutputModel: string
  magpieOutputVoice: string
}

export type SpeechStatus = SpeechSettings & {
  configured: { deepseek: boolean; compatible: boolean; magpie?: boolean }
}

export type MagpieSpeechModels = { transcription: string[]; speech: string[] }
export const magpieUnavailable = 'Magpie 网关未连接或已失效，请在「设置 → Magpie」中连接。不会自动切换到其他语音服务。'
export const recordingLimit = 120
export const playbackRate = 24000
