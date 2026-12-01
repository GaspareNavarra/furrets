const { contextBridge, ipcRenderer } = require('electron');

const IN = ['stats', 'enter', 'leave', 'release', 'command', 'command-all'];
const OUT = ['pet-pos', 'action', 'capture', 'open-home', 'home', 'steal', 'cursor-to', 'rename', 'cross', 'desktop-pos', 'adopt', 'free', 'pet-menu', 'debug'];
const INVOKE = ['init', 'windows'];

contextBridge.exposeInMainWorld('app', {
  on: (ch, fn) => { if (IN.includes(ch)) ipcRenderer.on(ch, (e, d) => fn(d)); },
  send: (ch, d) => { if (OUT.includes(ch)) ipcRenderer.send(ch, d); },
  invoke: (ch, d) => INVOKE.includes(ch) ? ipcRenderer.invoke(ch, d) : Promise.reject(new Error('canale non valido')),
});
