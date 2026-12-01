// Furetti da desktop — processo principale.
// La "casa" è una finestra di gioco; quando è ridotta o chiusa i furetti girano sul desktop,
// dentro un overlay trasparente per ogni monitor.
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');

// --- Win32 tramite koffi: cursore ed elenco delle finestre ---
const win32 = (() => {
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const dwm = koffi.load('dwmapi.dll');
    koffi.proto('bool __stdcall EnumWindowsProc(void *hwnd, intptr_t lParam)');
    return {
      koffi,
      SetCursorPos: user32.func('bool __stdcall SetCursorPos(int x, int y)'),
      EnumWindows: user32.func('bool __stdcall EnumWindows(EnumWindowsProc *cb, intptr_t lParam)'),
      IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(void *hWnd)'),
      IsIconic: user32.func('bool __stdcall IsIconic(void *hWnd)'),
      IsZoomed: user32.func('bool __stdcall IsZoomed(void *hWnd)'),
      GetWindowTextLengthW: user32.func('int __stdcall GetWindowTextLengthW(void *hWnd)'),
      GetWindowLongPtrW: user32.func('intptr_t __stdcall GetWindowLongPtrW(void *hWnd, int nIndex)'),
      DwmGetWindowAttribute: dwm.func('long __stdcall DwmGetWindowAttribute(void *hwnd, uint32_t attr, void *pv, uint32_t cb)'),
    };
  } catch (e) {
    console.warn('[furetti] funzioni Win32 non disponibili:', e.message);
    return null;
  }
})();

// --- Stato persistente ---
const KEYS = ['pancia', 'allegria', 'energia'];
const COATS = ['sable', 'albino', 'cinnamon'];
const NAMES = { sable: 'Brigante', albino: 'Nuvola', cinnamon: 'Cannella' };
const MAX_PETS = 3;
let pets = [];
let nextId = 1;
const stateFile = () => path.join(app.getPath('userData'), 'furetto.json');
const clamp = v => Math.max(0, Math.min(100, v));

function newPet() {
  const used = new Set(pets.map(p => p.coat));
  const coat = COATS.find(c => !used.has(c)) || 'sable';
  return { id: nextId++, coat, name: NAMES[coat], pancia: 80, allegria: 80, energia: 80, sleeping: false, bottino: 0 };
}
function load() {
  try {
    const d = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (Array.isArray(d.pets)) pets = d.pets;
    else if (d.stats) pets = [{ id: 1, coat: 'sable', ...d.stats }]; // vecchio formato, un solo furetto
    const mins = Math.min(480, Math.max(0, (Date.now() - (d.lastSeen || Date.now())) / 60000));
    for (const p of pets) {
      p.pancia -= mins * 0.5; p.allegria -= mins * 0.4;
      p.energia += p.sleeping ? mins * 2 : -mins * 0.2;
    }
  } catch { /* primo avvio */ }
  if (!pets.length) pets = [newPet()];
  nextId = Math.max(...pets.map(p => p.id)) + 1;
  for (const p of pets) {
    for (const k of KEYS) p[k] = Math.max(15, clamp(p[k] ?? 80));
    p.sleeping = false; p.bottino = p.bottino || 0;
    if (!p.coat) p.coat = 'sable';
    if (!p.name) p.name = NAMES[p.coat];
    delete p.felicita;
  }
}
function save() {
  try { fs.writeFileSync(stateFile(), JSON.stringify({ pets, lastSeen: Date.now() })); } catch { }
}
const petById = id => pets.find(p => p.id === id);

const ACTIONS = {
  feed: s => { s.pancia += 28; s.allegria += 4; },
  play: s => { s.allegria += 20; s.energia -= 8; s.pancia -= 4; },
  pet: s => { s.allegria += 1.5; },
  sleep: s => { s.sleeping = true; },
  wake: s => { s.sleeping = false; },
  stole: s => { s.bottino += 1; s.allegria += 6; },
  social: s => { s.allegria += 3; },
};

// --- Finestre ---
let home, tray;
const overlays = new Map();  // id monitor -> overlay trasparente
let where = 'home';          // 'home' | 'desktop'
const homePos = new Map();   // id furetto -> posizione schermo mentre è in casa
const deskPos = new Map();   // id furetto -> ultima posizione sul desktop
let quitting = false;

function allWindows() { return [home, ...overlays.values()].filter(w => w && !w.isDestroyed()); }
function broadcast(ch, data) { for (const w of allWindows()) w.webContents.send(ch, data); }
function broadcastPets() { broadcast('stats', pets); }

const preload = path.join(__dirname, 'preload.js');

// passaggi verso i monitor adiacenti: tratto verticale (coordinate locali) dove il bordo tocca un altro schermo
function neighbors(d) {
  const b = d.bounds, all = screen.getAllDisplays().filter(o => o.id !== d.id);
  const seg = o => {
    const y1 = Math.max(b.y, o.bounds.y), y2 = Math.min(b.y + b.height, o.bounds.y + o.bounds.height);
    return y2 - y1 > 60 ? { y1: y1 - b.y, y2: y2 - b.y } : null;
  };
  const best = list => list.map(seg).filter(Boolean).sort((a, c) => (c.y2 - c.y1) - (a.y2 - a.y1))[0] || null;
  return {
    left: best(all.filter(o => Math.abs(o.bounds.x + o.bounds.width - b.x) <= 2)),
    right: best(all.filter(o => Math.abs(o.bounds.x - (b.x + b.width)) <= 2)),
  };
}
const inside = (p, b) => p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
function displayAt(p) {
  return screen.getAllDisplays().find(d => inside(p, d.bounds))
    || screen.getDisplayNearestPoint({ x: Math.round(p.x), y: Math.round(p.y) });
}
function overlayDisplay(sender) {
  for (const [id, w] of overlays) if (!w.isDestroyed() && w.webContents === sender)
    return screen.getAllDisplays().find(d => d.id === id);
  return null;
}

// L'overlay lascia libero un bordo di pochi punti: se coprisse lo schermo al pixel Windows
// lo tratterebbe come un'app a schermo intero e la barra delle applicazioni a scomparsa
// non si aprirebbe più portando il mouse sul bordo.
const INSET = 2;
const overlayRect = d => ({
  x: d.bounds.x + INSET, y: d.bounds.y + INSET,
  width: d.bounds.width - INSET * 2, height: d.bounds.height - INSET * 2,
});

function createOverlays() {
  for (const w of overlays.values()) if (!w.isDestroyed()) w.destroy();
  overlays.clear();
  for (const d of screen.getAllDisplays()) {
    const b = overlayRect(d);
    const w = new BrowserWindow({
      x: b.x, y: b.y, width: b.width, height: b.height,
      transparent: true, frame: false, resizable: false, movable: false,
      alwaysOnTop: true, skipTaskbar: true, focusable: false, hasShadow: false,
      fullscreenable: false, show: false,
      webPreferences: { preload, backgroundThrottling: false },
    });
    w.setAlwaysOnTop(true, 'screen-saver');
    w.setIgnoreMouseEvents(true, { forward: true });
    w.loadFile('overlay.html');
    w.once('ready-to-show', () => { w.showInactive(); w.setBounds(b); });
    overlays.set(d.id, w);
  }
}
function sendToDisplayAt(p, msg) {
  const w = overlays.get(displayAt(p).id);
  if (w && !w.isDestroyed()) w.webContents.send('enter', { x: p.x, y: p.y, ...msg });
}

function createHome() {
  home = new BrowserWindow({
    width: 880, height: 620, frame: false, resizable: false, maximizable: false, show: false,
    backgroundColor: '#2B2140', title: 'Furetti',
    webPreferences: { preload },
  });
  home.loadFile('home.html');
  home.once('ready-to-show', () => {
    home.show();
    if (process.env.FURETTI_DESKTOP) setTimeout(() => home.minimize(), 4000); // diagnostica: esce subito
  });
  home.on('minimize', goDesktop);
  home.on('restore', goHome);
  home.on('show', goHome);
  home.on('close', e => {
    if (quitting) return;
    e.preventDefault();
    home.hide();
    goDesktop();
  });
}

function centerOfPrimary() {
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: wa.x + wa.width / 2, y: wa.y + wa.height / 2 };
}
function goDesktop() {
  if (where === 'desktop') return;
  where = 'desktop';
  if (home && !home.isDestroyed()) home.webContents.send('leave', { all: true });
  for (const p of pets) {
    const pos = homePos.get(p.id) || centerOfPrimary();
    // chi dorme (o stava andando a dormire) resta a dormire sul fondo dello schermo
    sendToDisplayAt(pos, { id: p.id, how: p.sleeping || pos.sleepy ? 'sleep' : 'drop' });
  }
}
function goHome() {
  if (where === 'home') return;
  if (home.isMinimized() || !home.isVisible()) return;
  where = 'home';
  for (const w of overlays.values()) {
    if (w.isDestroyed()) continue;
    w.webContents.send('leave', { all: true });
    w.setIgnoreMouseEvents(true, { forward: true });
  }
  pets.forEach((p, i) => home.webContents.send('enter', { id: p.id, how: p.sleeping ? 'sleep' : 'walkin', delay: i * 0.6, idx: i }));
}
function openHome() {
  if (home.isMinimized()) home.restore();
  home.show();
  home.focus();
  goHome();
}

// --- Elenco finestre visibili, dalla più in primo piano ---
function ownHandles() {
  return new Set(allWindows().map(w => {
    const b = w.getNativeWindowHandle();
    return b.length >= 8 ? b.readBigUInt64LE(0) : BigInt(b.readUInt32LE(0));
  }));
}
function listWindows() {
  if (!win32) return [];
  const own = ownHandles();
  const hs = [];
  win32.EnumWindows(h => { hs.push(h); return true; }, 0);
  const out = [], rb = Buffer.alloc(16), cb = Buffer.alloc(4);
  for (const h of hs) {
    if (out.length >= 16) break;
    if (!h) continue;
    const addr = win32.koffi.address(h);
    if (own.has(addr)) continue;
    if (!win32.IsWindowVisible(h) || win32.IsIconic(h) || win32.IsZoomed(h)) continue;
    if (win32.GetWindowTextLengthW(h) === 0) continue;
    if (Number(win32.GetWindowLongPtrW(h, -20)) & 0x80) continue;          // finestre strumento
    cb.writeInt32LE(0, 0);
    win32.DwmGetWindowAttribute(h, 14, cb, 4);                            // DWMWA_CLOAKED
    if (cb.readInt32LE(0) !== 0) continue;
    if (win32.DwmGetWindowAttribute(h, 9, rb, 16) !== 0) continue;        // bordi visibili reali
    const l = rb.readInt32LE(0), t = rb.readInt32LE(4), r = rb.readInt32LE(8), b = rb.readInt32LE(12);
    if (r - l < 120 || b - t < 80) continue;
    const d = screen.screenToDipRect(null, { x: l, y: t, width: r - l, height: b - t });
    const disp = displayAt({ x: d.x + d.width / 2, y: d.y + d.height / 2 }).bounds;
    if (d.width >= disp.width - 4 && d.height >= disp.height - 4) continue; // desktop o schermo intero
    out.push({ id: String(addr), x: d.x, y: d.y, width: d.width, height: d.height });
  }
  return out;
}

// --- Furto del cursore: un furetto alla volta ---
let stealOwner = null, stealTimer = null;
function setSteal(id, on) {
  if (on) {
    if (stealOwner !== null) return;
    stealOwner = id;
    try { globalShortcut.register('Escape', releaseCursor); } catch { }
    stealTimer = setTimeout(releaseCursor, 7000); // sicurezza: mai più di 7 secondi
  } else if (stealOwner === id) {
    stealOwner = null;
    globalShortcut.unregister('Escape');
    clearTimeout(stealTimer);
  }
}
function releaseCursor() {
  broadcast('release');
  stealOwner = null;
  globalShortcut.unregister('Escape');
  clearTimeout(stealTimer);
}

// --- Icona nel vassoio, disegnata a mano 16x16 ---
function trayIcon() {
  const s = 16, buf = Buffer.alloc(s * s * 4);
  const put = (x, y, [r, g, b]) => { const i = (y * s + x) * 4; buf[i] = b; buf[i + 1] = g; buf[i + 2] = r; buf[i + 3] = 255; };
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const dx = (x + 0.5 - 8) / 7, dy = (y + 0.5 - 8.5) / 6.5, d = dx * dx + dy * dy;
    if (d <= 0.62) put(x, y, [255, 246, 234]);
    else if (d <= 1) put(x, y, [107, 67, 51]);
  }
  for (let x = 3; x <= 12; x++) put(x, 7, [107, 67, 51]);
  for (const [x, y] of [[5, 7], [10, 7]]) put(x, y, [29, 19, 32]);
  put(7, 10, [231, 134, 140]); put(8, 10, [231, 134, 140]);
  return nativeImage.createFromBitmap(buf, { width: s, height: s });
}

// --- IPC ---
ipcMain.handle('init', e => {
  const d = overlayDisplay(e.sender) || screen.getPrimaryDisplay();
  // i passaggi sono calcolati sul monitor: li riporto alle coordinate dell'overlay rientrato
  const nb = neighbors(d);
  for (const k of ['left', 'right']) if (nb[k]) nb[k] = { y1: nb[k].y1 - INSET, y2: nb[k].y2 - INSET };
  return { pets, where, bounds: overlayRect(d), work: d.workArea, neighbors: nb, max: MAX_PETS, debug: !!DEBUG };
});
// diagnostica: FURETTI_DEBUG=percorso del file di log
const DEBUG = process.env.FURETTI_DEBUG;
function dlog(obj) { if (DEBUG) try { fs.appendFileSync(DEBUG, new Date().toISOString().slice(11, 19) + ' ' + JSON.stringify(obj) + '\n'); } catch { } }
ipcMain.on('debug', (e, d) => dlog(d));
ipcMain.handle('windows', () => { try { return listWindows(); } catch { return []; } });
ipcMain.on('pet-pos', (e, list) => { if (where === 'home') for (const p of list) homePos.set(p.id, p); });
ipcMain.on('desktop-pos', (e, p) => deskPos.set(p.id, p));
ipcMain.on('cross', (e, p) => {
  if (where !== 'desktop') return;
  dlog({ cross: p.id, x: Math.round(p.x), y: Math.round(p.y), to: displayAt(p).id });
  sendToDisplayAt(p, { ...p, how: 'cross' });
});
ipcMain.on('action', (e, { id, a }) => {
  const p = petById(id);
  if (!p || !ACTIONS[a]) return;
  ACTIONS[a](p);
  for (const k of KEYS) p[k] = clamp(p[k]);
  broadcastPets();
});
ipcMain.on('rename', (e, { id, name }) => {
  const p = petById(id);
  if (!p) return;
  p.name = String(name || '').trim().slice(0, 16) || NAMES[p.coat];
  broadcastPets(); save();
});
ipcMain.on('adopt', () => {
  if (pets.length >= MAX_PETS) return;
  const p = newPet();
  pets.push(p);
  broadcastPets(); save();
  if (where === 'home') home.webContents.send('enter', { id: p.id, how: 'walkin' });
  else sendToDisplayAt(centerOfPrimary(), { id: p.id, how: 'drop' });
});
ipcMain.on('free', (e, id) => {
  if (pets.length <= 1) return;
  pets = pets.filter(p => p.id !== id);
  if (stealOwner === id) releaseCursor();
  broadcast('leave', { id, gone: true });
  broadcastPets(); save();
});
ipcMain.on('capture', (e, on) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (w && !w.isDestroyed()) w.setIgnoreMouseEvents(!on, { forward: true });
});
ipcMain.on('open-home', openHome);
// clic destro su un furetto sul desktop
const command = (id, cmd) => broadcast('command', { id, cmd });
ipcMain.on('pet-menu', (e, id) => {
  const p = petById(id);
  if (!p) return;
  const w = BrowserWindow.fromWebContents(e.sender);
  Menu.buildFromTemplate([
    { label: p.name, enabled: false },
    { type: 'separator' },
    { label: 'Dai da mangiare', click: () => command(id, 'feed') },
    { label: 'Gioca', click: () => command(id, 'play') },
    { label: 'A nanna', click: () => command(id, 'nap') },
    ...(pets.length > 1 ? [
      { type: 'separator' },
      { label: 'Dai da mangiare a tutti', click: () => commandAll('feed') },
      { label: 'Fate giocare tutti', click: () => commandAll('play') },
      { label: 'Tutti a nanna', click: () => commandAll('nap') },
    ] : []),
    { type: 'separator' },
    { label: 'Apri la casa', click: openHome },
    { label: 'Chiudi tutto (i furetti spariscono)', click: quitAll },
  ]).popup({ window: w });
});
function commandAll(cmd) {
  if (where === 'home') { broadcast('command-all', cmd); return; }
  pets.forEach((p, i) => setTimeout(() => command(p.id, cmd), i * 250));
}
function quitAll() { quitting = true; app.quit(); }
ipcMain.on('home', (e, cmd) => {
  if (cmd === 'minimize') home.minimize();
  else if (cmd === 'quit') quitAll();   // chiude tutto: i furetti spariscono
  else home.close();                    // chiude solo la casa: i furetti restano fuori
});
ipcMain.on('steal', (e, { id, on }) => setSteal(id, !!on));
ipcMain.on('cursor-to', (e, p) => {
  if (stealOwner === null || p.id !== stealOwner || !win32) return;
  const q = screen.dipToScreenPoint({ x: Math.round(p.x), y: Math.round(p.y) });
  win32.SetCursorPos(Math.round(q.x), Math.round(q.y));
});

// --- Avvio ---
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => openHome());
  app.whenReady().then(() => {
    load();
    createOverlays();
    createHome();

    // monitor collegati, scollegati o cambiati: ricrea gli overlay e rimette giù i furetti
    let rebuild = null;
    const onDisplays = () => {
      clearTimeout(rebuild);
      rebuild = setTimeout(() => {
        createOverlays();
        if (where !== 'desktop') return;
        for (const p of pets) {
          const last = deskPos.get(p.id);
          const pos = last && screen.getAllDisplays().some(d => inside(last, d.bounds)) ? last : centerOfPrimary();
          const w = overlays.get(displayAt(pos).id);
          w.webContents.once('did-finish-load', () => setTimeout(() => sendToDisplayAt(pos, { id: p.id, how: 'drop' }), 300));
        }
      }, 400);
    };
    screen.on('display-added', onDisplays);
    screen.on('display-removed', onDisplays);
    screen.on('display-metrics-changed', onDisplays);

    tray = new Tray(trayIcon());
    tray.setToolTip('Furetti');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Apri la casa', click: openHome },
      { label: 'Falli uscire sul desktop', click: () => home.minimize() },
      { label: 'Dai da mangiare a tutti', click: () => commandAll('feed') },
      { label: 'Fate giocare tutti', click: () => commandAll('play') },
      { label: 'Tutti a nanna', click: () => commandAll('nap') },
      { type: 'separator' },
      { label: 'Chiudi tutto (i furetti spariscono)', click: quitAll },
    ]));
    tray.on('click', openHome);

    setInterval(() => {
      for (const p of pets) {
        p.pancia -= 1.2; p.allegria -= 1;
        p.energia += p.sleeping ? 5 : -0.6;
        for (const k of KEYS) p[k] = clamp(p[k]);
      }
      broadcastPets();
      save();
      const hungry = pets.filter(p => p.pancia < 30).map(p => p.name);
      tray.setToolTip(hungry.length ? `${hungry.join(', ')} ${hungry.length > 1 ? 'hanno' : 'ha'} fame` : 'Furetti');
    }, 10000);
  });
  app.on('before-quit', () => { quitting = true; save(); });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => app.quit());
}
