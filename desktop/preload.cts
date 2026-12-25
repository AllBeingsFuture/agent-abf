import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { State } from './shared.js'
contextBridge.exposeInMainWorld('relay', {
  mobileAvailable: process.platform === 'darwin',
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  platform: process.platform,
  call: (op: string, d?: any) => ipcRenderer.invoke('relay:call', op, d),
  onSpeech: (fn: (id: string, pcm: Uint8Array) => void) => {
    const handle = (_: unknown, id: string, pcm: Uint8Array) => fn(id, pcm)
    ipcRenderer.on('relay:speech', handle)
    return () => ipcRenderer.removeListener('relay:speech', handle)
  },
  onPreview: (fn: (id: string, origin: string) => void) => {
    const handle = (_: unknown, id: string, origin: string) => fn(id, origin)
    ipcRenderer.on('relay:preview', handle)
    return () => ipcRenderer.removeListener('relay:preview', handle)
  },
  on: (fn: (s: State) => void) => {
    const handle = (_: unknown, state: State) => fn(state)
    ipcRenderer.on('relay:state', handle)
    return () => ipcRenderer.removeListener('relay:state', handle)
  },
})
