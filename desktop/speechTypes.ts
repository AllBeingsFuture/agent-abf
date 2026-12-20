export type SpeechProvider = 'deepseek' | 'compatible'
export type SpeechSettings = {
  input: SpeechProvider
  output: SpeechProvider
  voice: 'stella' | 'tide'
  baseUrl: string
  inputModel: string
  outputModel: string
  outputVoice: string
}

export type SpeechStatus = SpeechSettings & {
  configured: Record<SpeechProvider, boolean>
}

export const recordingLimit = 120
export const playbackRate = 24000
