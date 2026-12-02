"use strict";
const electron = require("electron");
electron.contextBridge.exposeInMainWorld("api", {
  getAlias: () => electron.ipcRenderer.invoke("app:getAlias")
});
