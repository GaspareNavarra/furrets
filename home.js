// La casa dei furetti
const api = window.app;
const cv = document.getElementById('cv');
const bowl = document.getElementById('bowl');
const stash = document.getElementById('stash');
const $ = id => document.getElementById(id);
const FLOOR = 470;
const DOWN = { x: 0, y: 1 };
const SURFS = [
  { id: 'floor', o: 'h', c: FLOOR, a: 80, b: 800, g: DOWN, solid: true },
  { id: 'bed', o: 'h', c: 318, a: 650, b: 770, g: DOWN, bed: true },   // l'amaca
];

function toScreen(x, y) {
  const r = cv.getBoundingClientRect();
  return { x: window.screenX + r.left + x, y: window.screenY + r.top + y };
}

let eating = 0;
const world = {
  floorY: () => FLOOR,
  minX: () => 80,
  maxX: () => 800,
  bounceWalls: true,
  surfaces: () => SURFS,
  bowlX: () => 470,
  bed: () => SURFS[1],
  action: (id, a) => api.send('action', { id, a }),
  moveCursor: (id, x, y) => api.send('cursor-to', { id, ...toScreen(x, y) }),
  stealStart: id => api.send('steal', { id, on: true }),
  stealEnd: id => api.send('steal', { id, on: false }),
  onEatStart: () => { eating++; bowl.classList.add('full'); },
  onEatEnd: () => { eating = Math.max(0, eating - 1); if (!eating) bowl.classList.remove('full'); },
};

const scene = new FerretScene(cv, world);
let pets = [];
let selected = null;
let max = 3;
scene.onSelect = id => { selected = id; render(); };

// --- statistiche e targhetta ---
const CIRC = 2 * Math.PI * 22;
let lastLoot = null;
function moodText(s) {
  if (s.sleeping) return 'Sta dormendo';
  const low = [['pancia', 'Ha fame'], ['energia', 'Ha sonno'], ['allegria', 'Si annoia']]
    .filter(([k]) => s[k] < 35).sort((a, b) => s[a[0]] - s[b[0]]);
  if (low.length) return low[0][1];
  if (s.allegria > 85) return 'È di ottimo umore';
  return 'Sta benissimo';
}
function render() {
  if (!pets.length) return;
  if (!pets.some(p => p.id === selected)) selected = pets[0].id;
  const s = pets.find(p => p.id === selected);
  for (const k of ['pancia', 'allegria', 'energia']) {
    const m = $('m-' + k);
    m.querySelector('.val').style.strokeDashoffset = CIRC * (1 - s[k] / 100);
    m.classList.toggle('low', s[k] < 25);
    m.title = `${m.querySelector('span').textContent} di ${s.name}: ${Math.round(s[k])}%`;
  }
  $('mood').textContent = moodText(s);
  $('selSwatch').className = 'swatch coat-' + s.coat;
  if (document.activeElement !== $('name')) $('name').value = s.name;

  // gli altri furetti, da selezionare
  const others = $('others');
  others.replaceChildren(...pets.filter(p => p.id !== selected).map(p => {
    const b = document.createElement('button');
    b.className = 'avatar coat-' + p.coat;
    b.title = `Seleziona ${p.name}`; b.setAttribute('aria-label', `Seleziona ${p.name}`);
    b.onclick = () => { selected = p.id; $('confirm').hidden = true; render(); };
    return b;
  }));
  $('adopt').hidden = pets.length >= max;
  $('free').hidden = pets.length <= 1 || !$('confirm').hidden;
  $('outLabel').textContent = pets.length > 1 ? 'Falli uscire' : 'Fallo uscire';
  $('dock').classList.toggle('solo', pets.length < 2);

  const loot = pets.reduce((n, p) => n + p.bottino, 0);
  $('lootCount').textContent = loot;
  stash.title = `Bottino: ${loot} ${loot === 1 ? 'cursore rubato' : 'cursori rubati'}`;
  if (lastLoot !== null && loot > lastLoot) {
    stash.classList.add('bump'); setTimeout(() => stash.classList.remove('bump'), 450);
  }
  lastLoot = loot;
}
api.on('stats', list => { pets = list; scene.setData(list); render(); });

// --- arrivi e partenze ---
api.on('enter', d => {
  const data = pets.find(p => p.id === d.id);
  if (!data) return;
  const x = d.how === 'sleep' ? 300 + (d.idx || 0) * 150 : 0;
  scene.add(data).enter(x, FLOOR, d.how, d);
});
api.on('leave', d => {
  if (d.all) for (const p of [...scene.pets.values()]) p.leave();
  else scene.remove(d.id);
});
api.on('release', () => scene.list().forEach(p => p.release()));
api.on('command', ({ id, cmd }) => {
  const p = scene.get(id);
  if (!p || !p.present) return;
  if (cmd === 'feed') bowl.classList.add('full');
  p.command(cmd);
});
setInterval(() => {
  const list = scene.list().map(p => ({ id: p.id, ...toScreen(p.x, p.y), sleepy: p.state === 'sleep' || !!p.napping }));
  if (list.length) api.send('pet-pos', list);
}, 150);

// --- comandi sul furetto selezionato ---
const sel = () => scene.get(selected);
$('aFeed').onclick = () => sel()?.feed();
$('aPlay').onclick = () => sel()?.play();
$('aNap').onclick = () => sel()?.nap();
// a tutti insieme: alla ciotola ognuno prende un posto diverso
const everyone = cmd => scene.list().forEach((p, i) => {
  if (cmd === 'feed') bowl.classList.add('full');
  setTimeout(() => p.command(cmd, [-1, 1, 2][i]), i * 250);
});
api.on('command-all', everyone);
$('aFeedAll').onclick = () => everyone('feed');
$('aPlayAll').onclick = () => everyone('play');
$('aNapAll').onclick = () => everyone('nap');
$('aOut').onclick = () => api.send('home', 'minimize');
$('btnMin').onclick = () => api.send('home', 'minimize');
// la X chiede cosa chiudere: solo la casa (i furetti restano fuori) o tutto
const closeMenu = $('closeMenu');
const setCloseMenu = open => {
  closeMenu.hidden = !open;
  $('btnClose').setAttribute('aria-expanded', String(open));
  if (open) $('closeHome').focus();
};
$('btnClose').onclick = e => { e.stopPropagation(); setCloseMenu(closeMenu.hidden); };
$('closeHome').onclick = () => { setCloseMenu(false); api.send('home', 'close'); };
$('closeAll').onclick = () => api.send('home', 'quit');
addEventListener('click', e => { if (!closeMenu.hidden && !closeMenu.contains(e.target)) setCloseMenu(false); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !closeMenu.hidden) setCloseMenu(false); });
$('adopt').onclick = () => api.send('adopt');

$('free').onclick = () => {
  const s = pets.find(p => p.id === selected);
  $('confirmText').textContent = `Liberare ${s.name}?`;
  $('confirm').hidden = false; $('free').hidden = true;
  $('freeNo').focus();
};
$('freeNo').onclick = () => { $('confirm').hidden = true; render(); };
$('freeYes').onclick = () => { api.send('free', selected); $('confirm').hidden = true; };

const nameInput = $('name');
nameInput.addEventListener('keydown', e => { if (e.key === 'Enter') nameInput.blur(); });
nameInput.addEventListener('blur', () => api.send('rename', { id: selected, name: nameInput.value }));

// --- apertura: si accendono le luci, salutano, il pannello sale ---
api.invoke('init').then(d => {
  pets = d.pets; max = d.max; selected = pets[0]?.id;
  render();
  const start = () => {
    $('lights').classList.add('off');
    $('dock').classList.add('in');
    if (d.where !== 'home') return;
    const xs = [[440], [340, 540], [260, 440, 620]][Math.min(3, pets.length) - 1];
    pets.forEach((p, i) => setTimeout(() => {
      scene.add(p).enter(xs[i], FLOOR, 'wave', { dir: xs[i] < 440 ? 1 : xs[i] > 440 ? -1 : 1, delay: i * 0.15 });
    }, 450 + i * 180));
  };
  Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1200))]).then(start);
});
