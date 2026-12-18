"use strict";

const { contextBridge, ipcRenderer } = require("electron");

// The store file is read synchronously once, before the page scripts run, so
// the renderer can hydrate persisted state without a flash of empty state.
let initialStore = null;
try {
  const value = ipcRenderer.sendSync("anygrab:store-read");
  initialStore = typeof value === "string" ? value : null;
} catch {
  initialStore = null;
}

// Small, explicit bridge: the renderer never gets direct Node access.
contextBridge.exposeInMainWorld("anygrab", {
  desktop: true,
  version: "1.0.0",
  pickFolder: () => ipcRenderer.invoke("anygrab:pick-folder"),
  reveal: (target) => ipcRenderer.invoke("anygrab:reveal", target),
  setMinimizeToTray: (value) => ipcRenderer.send("anygrab:minimize-to-tray", Boolean(value)),
  openExternal: (url) => ipcRenderer.send("anygrab:open-external", url),
  storage: {
    get: () => initialStore,
    set: (value) => ipcRenderer.send("anygrab:store-write", String(value)),
  },
});
