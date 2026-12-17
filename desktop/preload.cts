import { contextBridge, ipcRenderer } from 'electron'
import type { State } from './shared.js'
contextBridge.exposeInMainWorld('relay', {
  call: (op: string, d?: any) => ipcRenderer.invoke('relay:call', op, d),
  on: (fn: (s: State) => void) => {
    const handle = (_: unknown, state: State) => fn(state)
    ipcRenderer.on('relay:state', handle)
    return () => ipcRenderer.removeListener('relay:state', handle)
  },
})
