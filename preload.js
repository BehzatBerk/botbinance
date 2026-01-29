const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("botAPI", {
  start: (config) => ipcRenderer.invoke("bot:start", config),
  stop: () => ipcRenderer.invoke("bot:stop"),
  setKeys: (keys) => ipcRenderer.invoke("bot:setKeys", keys),
  onEvent: (cb) => ipcRenderer.on("bot:event", (_, payload) => cb(payload)),
});
