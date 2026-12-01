// I furetti sul desktop: un overlay trasparente per ogni monitor, che lascia passare i clic tranne sopra di loro.
// Le superfici percorribili sono i bordi dello schermo e i bordi delle finestre visibili.
const api = window.app;
const cv = document.getElementById('cv');
let B = { x: 0, y: 0, width: innerWidth, height: innerHeight };
let work = { x: 0, y: 0, width: innerWidth, height: innerHeight };
let nb = { left: null, right: null };   // passaggi verso i monitor accanto: { y1, y2 } locali
let pets = [];
let surfs = [];

const D = { x: 0, y: 1 }, U = { x: 0, y: -1 }, RT = { x: 1, y: 0 }, LF = { x: -1, y: 0 };
// area percorribile: l'area di lavoro del monitor, limitata all'overlay (che lascia un bordo libero)
const room = () => ({
  l: Math.max(work.x, B.x) - B.x,
  t: Math.max(work.y, B.y) - B.y,
  r: Math.min(work.x + work.width, B.x + B.width) - B.x,
  b: Math.min(work.y + work.height, B.y + B.height) - B.y,
});

const world = {
  floorY: () => room().b,
  minX: () => -1e5,
  maxX: () => 1e5,
  surfaces: () => surfs,
  passageAt: (x, y) => {
    const R = room();
    if (x >= R.r - 3 && nb.right && y >= nb.right.y1 && y <= nb.right.y2 + 4) return 'right';
    if (x <= R.l + 3 && nb.left && y >= nb.left.y1 && y <= nb.left.y2 + 4) return 'left';
    return null;
  },
  passageSides: () => ['left', 'right'].filter(s => nb[s]),
  action: (id, a) => api.send('action', { id, a }),
  moveCursor: (id, x, y) => api.send('cursor-to', { id, x: B.x + x, y: B.y + y }),
  stealStart: id => api.send('steal', { id, on: true }),
  stealEnd: id => api.send('steal', { id, on: false }),
  dblclick: () => api.send('open-home'),
  contextMenu: id => api.send('pet-menu', id),
};

const scene = new FerretScene(cv, world);
scene.onHover = on => api.send('capture', on);

// --- superfici ---
// toglie da [a,b] gli intervalli coperti
function subtract(a, b, cuts) {
  let parts = [[a, b]];
  for (const [ca, cb] of cuts) {
    const next = [];
    for (const [pa, pb] of parts) {
      if (cb <= pa || ca >= pb) { next.push([pa, pb]); continue; }
      if (ca > pa) next.push([pa, ca]);
      if (cb < pb) next.push([cb, pb]);
    }
    parts = next;
  }
  return parts;
}
function buildSurfaces(wins) {
  const R = room(), S = [];
  // la stanza: pavimento, soffitto e pareti (le pareti hanno un varco dove c'è un altro monitor)
  S.push({ id: 'floor', o: 'h', c: R.b, a: R.l, b: R.r, g: D, solid: true, room: true });
  S.push({ id: 'ceil', o: 'h', c: R.t, a: R.l, b: R.r, g: U, room: true });
  subtract(R.t, R.b, nb.right ? [[nb.right.y1, nb.right.y2]] : []).forEach(([a, b], i) =>
    b - a > 40 && S.push({ id: 'wr' + i, o: 'v', c: R.r, a, b, g: RT, room: true }));
  subtract(R.t, R.b, nb.left ? [[nb.left.y1, nb.left.y2]] : []).forEach(([a, b], i) =>
    b - a > 40 && S.push({ id: 'wl' + i, o: 'v', c: R.l, a, b, g: LF, room: true }));

  // le finestre, dalla più in primo piano: ogni bordo, meno le parti coperte da finestre davanti
  const rects = wins.map(w => ({ id: w.id, l: w.x - B.x, t: w.y - B.y, r: w.x + w.width - B.x, b: w.y + w.height - B.y }))
    .filter(r => r.r > R.l && r.l < R.r && r.b > R.t && r.t < R.b);
  rects.forEach((w, i) => {
    const front = rects.slice(0, i);
    const edge = (o, c, a, b, g, side) => {
      if (o === 'h' && (c <= R.t || c >= R.b)) return;
      if (o === 'v' && (c <= R.l || c >= R.r)) return;
      // spazio libero dal lato in cui sta il furetto
      const space = o === 'h' ? (g.y > 0 ? c - R.t : R.b - c) : (g.x > 0 ? c - R.l : R.r - c);
      if (space < 8) return;
      if (o === 'h') { a = Math.max(a, R.l); b = Math.min(b, R.r); } else { a = Math.max(a, R.t); b = Math.min(b, R.b); }
      const cuts = front.filter(f => o === 'h' ? (f.t < c && c < f.b) : (f.l < c && c < f.r))
        .map(f => o === 'h' ? [f.l, f.r] : [f.t, f.b]);
      subtract(a, b, cuts).forEach(([pa, pb], k) => {
        if (pb - pa >= 60) S.push({ id: `${w.id}:${side}:${k}`, o, c, a: pa, b: pb, g });
      });
    };
    edge('h', w.t, w.l, w.r, D, 't');   // sopra la finestra
    edge('h', w.b, w.l, w.r, U, 'b');   // appeso sotto
    edge('v', w.l, w.t, w.b, RT, 'l');  // lato sinistro
    edge('v', w.r, w.t, w.b, LF, 'r');  // lato destro
  });
  return S;
}

async function refresh() {
  if (!scene.list().length) return;
  const wins = await api.invoke('windows').catch(() => []);
  surfs = buildSurfaces(wins);
}
setInterval(refresh, 200);

// --- arrivi e partenze ---
api.on('stats', list => { pets = list; scene.setData(list); });
api.on('enter', d => {
  const data = pets.find(p => p.id === d.id);
  if (!data) return;
  if (!surfs.length) surfs = buildSurfaces([]);
  scene.add(data).enter(d.x - B.x, d.y - B.y, d.how, d);
  refresh();
});
api.on('leave', d => {
  if (d.all) for (const id of [...scene.pets.keys()]) scene.remove(id);
  else scene.remove(d.id);
});
api.on('release', () => scene.list().forEach(p => p.release()));
api.on('command', ({ id, cmd }) => scene.get(id)?.command(cmd));

api.invoke('init').then(d => {
  B = d.bounds; work = d.work; nb = d.neighbors; pets = d.pets;
  surfs = buildSurfaces([]);
  if (d.debug) setInterval(() => {
    const list = scene.list();
    if (list.length) api.send('debug', {
      mon: B.x, pets: list.map(p => ({
        id: p.id, s: p.state, seg: p.seg && p.seg.id, x: Math.round(p.x), y: Math.round(p.y),
        ex: p.exploring, roam: Math.round(p.roam), t: Math.round(p.timer * 10) / 10,
      })),
    });
  }, 1000);
});

// uscito dal bordo verso un altro monitor: passa il furetto all'overlay accanto
function watchEdges() {
  for (const p of scene.list()) {
    if (p.state === 'held' || p.seg) continue;
    const side = p.x < -8 ? 'left' : p.x > B.width + 8 ? 'right' : null;
    const ps = side && nb[side];
    if (ps && p.y > ps.y1 - 20 && p.y <= ps.y2 + 20) {
      api.send('cross', { id: p.id, x: B.x + p.x, y: B.y + p.y, vx: p.vx, vy: p.vy, dir: p.dir });
      scene.remove(p.id);
    }
  }
  requestAnimationFrame(watchEdges);
}
requestAnimationFrame(watchEdges);

setInterval(() => {
  for (const p of scene.list()) api.send('desktop-pos', { id: p.id, x: B.x + p.x, y: B.y + p.y });
}, 1000);
