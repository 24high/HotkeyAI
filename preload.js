"use strict";
/*
 * preload.js — the only bridge between renderers and the main process.
 * Renderers run with contextIsolation and no Node integration; everything
 * they may do is enumerated here explicitly.
 */

const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, cb) {
  const handler = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("api", {
  // --- Launcher window ---
  sendPrompt: (text) => ipcRenderer.send("chat:send", String(text)),
  cancelRun: () => ipcRenderer.send("chat:cancel"),
  newConversation: () => ipcRenderer.send("chat:new"),
  hideWindow: () => ipcRenderer.send("window:hide"),
  openSettings: () => ipcRenderer.send("settings:open"),
  /** Chat/turn events streamed from main: user, turn-start, text, status, turn-end, notice, reset, focus. */
  onChatEvent: (cb) => subscribe("chat:event", cb),

  // --- Shared runtime info (active hotkey, backend, askpass status, …) ---
  getRuntime: () => ipcRenderer.invoke("runtime:get"),
  onRuntime: (cb) => subscribe("runtime:update", cb),

  // --- Settings window ---
  getSettings: () => ipcRenderer.invoke("settings:get"),
  saveSettings: (patch) => ipcRenderer.invoke("settings:save", patch),
  testHotkey: (accelerator) => ipcRenderer.invoke("hotkey:test", String(accelerator)),
  pickBinary: () => ipcRenderer.invoke("dialog:pick-binary"),
});
