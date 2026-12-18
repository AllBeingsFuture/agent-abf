import { contextBridge, ipcRenderer } from 'electron'
import type { State } from './shared.js'
contextBridge.exposeInMainWorld('relay', {
  onNotice: (fn: (id: string) => void) => {
    const handle = (_: unknown, id: string) => fn(id)
    ipcRenderer.on('relay:notice', handle)
    return () => ipcRenderer.removeListener('relay:notice', handle)
  },
  call: (op: string, d?: any) => ipcRenderer.invoke('relay:call', op, d),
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
