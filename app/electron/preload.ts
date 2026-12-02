import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('api', {
  getAlias: (): Promise<string> => ipcRenderer.invoke('app:getAlias'),
})