const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("harbor", {
  run: (action, arg) => ipcRenderer.invoke("run", action, arg),
  watch: (fn) => ipcRenderer.on("state", (_, s) => fn(s)),
});
