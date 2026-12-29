'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('shellApp', {
  run: (command, value) => ipcRenderer.invoke('shell:command', command, value),
  setSlot: (slot) => ipcRenderer.send('shell:slot', slot),
  onState: (listener) => { ipcRenderer.on('shell:state', (_event, state) => listener(state)); },
});
