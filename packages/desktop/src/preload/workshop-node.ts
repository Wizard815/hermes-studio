import { contextBridge, ipcRenderer } from 'electron'

// Exposed only in the desktop-owned Workshop node window.
contextBridge.exposeInMainWorld('workshopNode', {
  state: () => ipcRenderer.invoke('studio-workshop-node:state'),
  save: (input: unknown, key: unknown) => ipcRenderer.invoke('studio-workshop-node:save', input, key),
  start: () => ipcRenderer.invoke('studio-workshop-node:start'),
  stop: () => ipcRenderer.invoke('studio-workshop-node:stop'),
  logs: () => ipcRenderer.invoke('studio-workshop-node:logs'),
  onChange: (callback: () => void) => {
    const listener = () => callback()
    ipcRenderer.on('studio-workshop-node:changed', listener)
    return () => ipcRenderer.removeListener('studio-workshop-node:changed', listener)
  },
})
