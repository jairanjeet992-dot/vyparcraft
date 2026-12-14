import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('vyparcraftDesktop', {
  platform: process.platform,
  runtime: 'electron',
  savePdf: (defaultName) => ipcRenderer.invoke('vyparcraft:save-pdf', defaultName),
  openPath: (targetPath) => ipcRenderer.invoke('vyparcraft:open-path', targetPath),
  printPage: () => ipcRenderer.invoke('vyparcraft:print'),
  setAutoLaunch: (enabled) => ipcRenderer.invoke('vyparcraft:auto-launch', enabled),
  storeGet: (key) => ipcRenderer.invoke('vyparcraft:store-get', key),
  storeSet: (key, value) => ipcRenderer.invoke('vyparcraft:store-set', key, value),
});
