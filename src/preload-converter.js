'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const send = (type) => (value) => ipcRenderer.send('converter:message', type, value);

contextBridge.exposeInMainWorld('converterApp', {
  progress: send('progress'),
  timeline: send('timeline'),
  log: send('log'),
  warn: send('warning'),
  failed: send('failed'),
  signIn: send('sign-in'),
  files: send('files'),
  facts: () => ipcRenderer.invoke('converter:facts'),
  onPause: (listener) => { ipcRenderer.on('converter:pause', (_event, pause) => listener(Boolean(pause))); },
  onSaveAgain: (listener) => { ipcRenderer.on('converter:save-again', () => listener()); },
});
