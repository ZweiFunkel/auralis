// exposes the Discord status to the Auralis web page running inside this window
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('auralisDesktop', {
  setServer: (url) => ipcRenderer.invoke('server:set', url),
  discordSet: (o) => ipcRenderer.invoke('discord:set', o),
  discordClear: () => ipcRenderer.invoke('discord:clear'),
  discordAvailable: () => ipcRenderer.invoke('discord:available'),
});
