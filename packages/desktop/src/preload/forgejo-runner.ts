import { contextBridge, ipcRenderer } from 'electron'

// Exposed only in the desktop-owned Forgejo runner window.
contextBridge.exposeInMainWorld('forgejoRunner', {
  state: () => ipcRenderer.invoke('studio-forgejo-runner:state'),
  save: (input: unknown, token: unknown) => ipcRenderer.invoke('studio-forgejo-runner:save', input, token),
  start: () => ipcRenderer.invoke('studio-forgejo-runner:start'),
  stop: () => ipcRenderer.invoke('studio-forgejo-runner:stop'),
  logs: () => ipcRenderer.invoke('studio-forgejo-runner:logs'),
  openStudioForges: () => ipcRenderer.invoke('studio-forgejo-runner:open-studio-forges'),
  onChange: (callback: () => void) => {
    const listener = () => callback()
    ipcRenderer.on('studio-forgejo-runner:changed', listener)
    return () => ipcRenderer.removeListener('studio-forgejo-runner:changed', listener)
  },
})
