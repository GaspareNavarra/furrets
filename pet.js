// Furetti: scena con più furetti, movimento su ogni superficie (pavimenti, pareti, soffitti,
// bordi delle finestre), fisica, carezze, furto del cursore e interazioni tra loro.
//
// Una superficie è un segmento con una "gravità" g che punta dentro il solido:
//   { id, o: 'h'|'v', c: coordinata fissa, a..b: estensione, g: {x,y}, solid?, bed? }
// Il furetto ci cammina sopra con la pancia verso g; agli angoli passa da una superficie all'altra.
(function () {
  const GRAV = 2300;
  const STEAL_AFTER = 5;   // secondi di carezze prima di rubare il cursore
  const K = 1.2;           // scala del disegno
  const LA = 34;           // anticipo per girare gli angoli interni

  const rnd = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const pick = a => a[Math.floor(Math.random() * a.length)];
  const same = (a, b) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
  const wrapPi = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
  const angleOf = g => Math.atan2(-g.x, g.y);
  const tan = g => ({ x: g.y, y: -g.x });
  const isFloor = s => !!s && s.o === 'h' && s.g.y > 0;

  class Spring {
    constructor(v, k = 170, c = 18) { this.v = v; this.vel = 0; this.target = v; this.k = k; this.c = c; }
    step(dt) {
      const a = this.k * (this.target - this.v) - this.c * this.vel;
      this.vel += a * dt; this.v += this.vel * dt;
      return this.v;
    }
  }

  // ======================================================================
  class Pet {
    constructor(scene, data) {
      this.scene = scene; this.w = scene.w; this.id = data.id; this.data = data;
      this.present = false;
      this.x = 0; this.y = 0; this.vx = 0; this.vy = 0; this.dir = 1; this.yoff = 0;
      this.state = 'idle'; this.timer = 1; this.t = rnd(0, 10);
      this.seg = null; this.g = { x: 0, y: 1 }; this.off = { x: 0, y: 0 };
      this.sp = {
        facing: new Spring(1, 120, 16), squash: new Spring(0, 260, 11), arch: new Spring(2, 90, 12),
        post: new Spring(0, 110, 15), hold: new Spring(0, 140, 18), lie: new Spring(0, 60, 13),
        wave: new Spring(0, 120, 16), mouth: new Spring(0, 200, 20), fluff: new Spring(0, 80, 12),
        tilt: new Spring(0, 100, 14), gait: new Spring(0, 90, 16), rot: new Spring(0, 150, 21),
      };
      this.phase = 0; this.blink = 0; this.blinkT = rnd(2, 4); this.look = { x: 0, y: 0 }; this.mood = 'normal';
      this.target = null; this.onArrive = null; this.walkSpeed = 95; this.wantDrop = false; this.speed = 0;
      this.danceT = 0; this.danceDir = 1; this.buddy = null; this.coolT = rnd(4, 9);
      this.petTime = 0; this.lastPetMove = 0; this.lastPetSent = 0;
      this.bounds = null; this.mouthPt = null; this.afterLandFn = null;
      this.roam = rnd(15, 40);      // voglia di esplorare: quando arriva a zero parte verso un altro monitor
      this.exploring = false; this.pending = null; this.snack = null;
    }
    get stats() { return this.data; }
    act(a) { this.w.action(this.id, a); }
    surfaces() { return this.scene.surfaces(); }

    // ---------- entrata / uscita ----------
    enter(x, y, how, extra = {}) {
      this.present = true;
      this.x = x; this.y = Math.min(y, this.w.floorY());
      this.vx = this.vy = 0; this.seg = null; this.g = { x: 0, y: 1 }; this.off = { x: 0, y: 0 };
      this.target = null; this.onArrive = null; this.yoff = 0; this.afterLandFn = null;
      this.sp.rot.v = 0; this.sp.rot.vel = 0; this.sp.lie.v = 0;
      if (how === 'wave') {
        this.y = this.w.floorY(); this._attachFloor();
        this.state = 'stand'; this.timer = 3.4 + (extra.delay || 0); this.dir = extra.dir || 1;
        this.sp.squash.vel = -7; this.sp.post.v = -0.4;
      } else if (how === 'walkin') {
        this.x = -90 - (extra.delay || 0) * 140; this.y = this.w.floorY(); this._attachFloor();
        this.dir = 1; this.sp.facing.v = 1;
        this.goTo(rnd(this.w.minX() + 60, this.w.maxX() * 0.7));
      } else if (how === 'sleep') {
        // continua a dormire sul fondo dello schermo
        this.y = this.w.floorY(); this._attachFloor();
        if (this.seg) this.x = clamp(this.x, this.seg.a + 70, this.seg.b - 70);
        this.dir = extra.dir || this.dir; this.sp.facing.v = this.dir;
        this.state = 'sleep'; this.timer = 999; this.sp.lie.v = 1; this.napping = false;
      } else if (how === 'cross') {
        this.dir = extra.dir || this.dir; this.sp.facing.v = this.dir;
        this.state = 'fall'; this.vx = extra.vx || this.dir * 80; this.vy = extra.vy || 0;
        // appena arrivato: si allontana dal bordo e per un po' non torna indietro
        this.arrivedDir = Math.sign(this.vx) || this.dir; this.noPass = 10;
      } else {
        this.state = 'fall';
      }
    }
    leave() {
      if (this.state === 'steal') this._endSteal();
      if (this.snack) { this.scene.removeSnack(this.snack); this.snack = null; }
      this.present = false; this.seg = null;
    }
    release() { if (this.state === 'steal') this._endSteal(); }

    // ---------- comandi (dalla casa o dal menu sul desktop) ----------
    command(cmd, slot) {
      if (!this.present) return;
      // sul desktop: se è su un muro o sul soffitto prima scende, poi esegue
      if (!this.w.bowlX && !isFloor(this.seg)) {
        this.pending = cmd;
        if (this.seg) this._letGo();
        return;
      }
      if (cmd === 'feed') this.feed(slot);
      else if (cmd === 'play') this.play();
      else if (cmd === 'nap') this.nap();
    }
    goTo(x, then) {
      const s = this.seg;
      this.target = s ? clamp(x, s.o === 'h' ? Math.min(s.a, this.x) : s.a, s.o === 'h' ? Math.max(s.b, this.x) : s.b) : x;
      this.onArrive = then || null;
      this.state = 'walk'; this.walkSpeed = 150; this.wantDrop = false;
    }
    // slot: posto attorno alla ciotola quando mangiano in più (-1 sinistra, 1 destra, 2 dietro a destra)
    feed(slot) {
      if (!this.present) return;
      this._wakeQuiet();
      if (!isFloor(this.seg)) { this.pending = 'feed'; if (this.seg) this._letGo(); return; }
      let bx;
      if (this.w.bowlX) bx = this.w.bowlX();
      else {
        // sul desktop gli cade un biscotto accanto
        const s = this.seg;
        bx = s.b - s.a < 220 ? (s.a + s.b) / 2 : clamp(this.x + this.dir * 160, s.a + 100, s.b - 100);
        if (this.snack) this.scene.removeSnack(this.snack);
        this.snack = this.scene.dropSnack(bx, s);
      }
      const eat = () => {
        this.state = 'eat'; this.timer = 2.6; this.act('feed');
        this.w.onEatStart && this.w.onEatStart(this.id);
      };
      // se l'altro lato della ciotola è libero, si mette lì
      const busy = this.scene.list().some(p => p !== this && p.state === 'eat' && Math.sign(p.x - bx) === Math.sign(this.x - bx));
      let side = this.x < bx ? -1 : 1; if (busy) side = -side;
      let dist = 66 * K;
      if (slot != null && this.w.bowlX) { side = Math.sign(slot); dist = 66 * K * (Math.abs(slot) > 1 ? 1.9 : 1); }
      this.goTo(bx + side * dist, () => { this.dir = -side; eat(); });
    }
    play() {
      if (!this.present) return;
      if (!isFloor(this.seg)) { this.pending = 'play'; if (this.seg) this._letGo(); return; }
      this._wakeQuiet(); this.act('play'); this._startDance(3.4);
    }
    nap() {
      if (!this.present) return;
      if (!isFloor(this.seg)) { this.pending = 'nap'; if (this.seg) this._letGo(); return; }
      const bed = this.w.bed ? this.w.bed() : null;
      if (!bed || !isFloor(this.seg)) return this._sleep();
      this.napping = true; // sta andando a dormire: se la casa si riduce, dorme sul desktop
      const cx = (bed.a + bed.b) / 2;
      this.goTo(cx + (this.x < cx ? -120 : 120), () => this._jumpTo(bed, () => this._sleep()));
    }

    // ---------- input (chiamati dalla scena) ----------
    _inside(x, y) {
      const b = this.bounds;
      return this.present && b && x > b.x1 && x < b.x2 && y > b.y1 && y < b.y2;
    }
    _grab() {
      if (this.state === 'steal') this._endSteal();
      this._wakeQuiet();
      this.target = null; this.onArrive = null; this.buddy = null; this.napping = false;
      this.state = 'held'; this.vx = this.vy = 0; this.seg = null;
      this.sp.squash.vel = -5;
    }
    _poke() {
      if (this.state === 'sleep') { this._wake(); return; }
      if (['steal', 'held', 'fall', 'eat'].includes(this.state)) return;
      this.target = null; this.onArrive = null;
      if (isFloor(this.seg)) {
        this.state = 'fall'; this._detach(); this.vy = -560; this.vx = 0;
      } else {
        const g = this.g; this._letGo();
        this.vx = -g.x * 260; this.vy = g.y < 0 ? 80 : -300;
      }
      this.sp.squash.vel = -8;
    }
    _pet(now) {
      if (!['idle', 'walk', 'petted', 'sleep', 'stand', 'greet'].includes(this.state) || this.target != null) return;
      const gap = now - this.lastPetMove;
      if (gap < 200) this.petTime += gap / 1000;
      this.lastPetMove = now;
      if (this.state !== 'sleep') { this.state = 'petted'; this.timer = 0.6; }
      if (Math.random() < 0.07) this.scene.heart(this);
      if (now - this.lastPetSent > 1000) { this.lastPetSent = now; this.act('pet'); }
      if (this.state === 'sleep') return;
      if (this.petTime >= STEAL_AFTER) { this.petTime = 0; this._startSteal(); }
    }

    // ---------- superfici ----------
    _attachFloor() {
      const fl = this.surfaces().filter(isFloor);
      const s = fl.find(q => q.solid) || fl.sort((a, b) => Math.abs(a.c - this.y) - Math.abs(b.c - this.y))[0];
      if (!s) { this.state = 'fall'; return; }
      this.seg = s; this.g = { x: 0, y: 1 }; this.y = s.c;
    }
    _along() { return this.seg.o === 'h' ? this.x : this.y; }
    _dirTo(o) {
      if (!this.seg) return this.dir;
      const H = this.seg.o === 'h', t = tan(this.g);
      const diff = H ? o.x - this.x : o.y - this.y;
      return Math.sign(diff * (H ? t.x : t.y)) || this.dir;
    }
    // le superfici del desktop cambiano (finestre spostate, chiuse, coperte): ritrova la propria
    _resync() {
      const list = this.surfaces();
      if (list === this._surfs) return;
      this._surfs = list;
      const s = this.seg;
      if (!s || !this.present) return;
      let n = list.find(q => q.id === s.id);
      if (n && n.o === s.o) {
        const dFix = n.c - s.c, da = n.a - s.a, db = n.b - s.b;
        const dAl = Math.abs(da - db) < 2 ? (da + db) / 2 : 0;
        const dx = s.o === 'h' ? dAl : dFix, dy = s.o === 'h' ? dFix : dAl;
        this.x += dx; this.y += dy; this.off.x -= dx; this.off.y -= dy; // viaggia con la finestra, in modo morbido
        this.seg = n;
        const al = this._along();
        if (al < n.a - 6 || al > n.b + 6) this._letGo();
        return;
      }
      const fc = s.o === 'h' ? this.y : this.x, al = s.o === 'h' ? this.x : this.y;
      n = list.find(q => q.o === s.o && same(q.g, s.g) && Math.abs(q.c - fc) < 4 && al >= q.a - 4 && al <= q.b + 4);
      if (n) this.seg = n; else this._letGo();
    }
    _detach() { this.leftSeg = this.seg; this.leftAt = this.t; this.seg = null; }
    _letGo() {
      if (this.state === 'steal') this._endSteal();
      if (this.state === 'sleep') this._wake();
      const g = this.g;
      this._detach(); this.state = 'fall'; this.target = null;
      this.vx = -g.x * 80; this.vy = g.y < 0 ? 60 : 0;
    }
    // un passo lungo la superficie, girando gli angoli
    _step(speed, dt) {
      const s = this.seg; if (!s) return;
      const t = tan(this.g), m = { x: t.x * this.dir, y: t.y * this.dir };
      const H = s.o === 'h';
      const cur = H ? this.x : this.y, sgn = H ? m.x : m.y, d = speed * dt;
      const end = sgn > 0 ? s.b : s.a, toEnd = (end - cur) * sgn;
      const list = this.surfaces();

      // angolo interno: una superficie davanti che "blocca" (gravità uguale alla direzione di marcia)
      // (solo superfici davvero davanti: quella da cui è appena arrivato girando uno spigolo è a distanza 0)
      let best = null, bd = Infinity;
      for (const w of list) {
        if (w === s || w.o === s.o || !same(w.g, m)) continue;
        if (s.c < w.a - 3 || s.c > w.b + 3) continue;
        const dist = (w.c - cur) * sgn;
        if (dist >= 1 && dist <= LA + d && dist < bd) { bd = dist; best = w; }
      }
      if (best && bd <= toEnd + 1) {
        const cx = H ? best.c : s.c, cy = H ? s.c : best.c;
        this.seg = best; this.g = { ...best.g };
        const t2 = tan(this.g), m2 = { x: t2.x * this.dir, y: t2.y * this.dir };
        let nx = cx + m2.x * LA, ny = cy + m2.y * LA;
        if (best.o === 'h') nx = clamp(nx, best.a, best.b); else ny = clamp(ny, best.a, best.b);
        this.off.x += this.x - nx; this.off.y += this.y - ny;
        this.x = nx; this.y = ny;
        return;
      }
      if (d < toEnd) { if (H) this.x = cur + sgn * d; else this.y = cur + sgn * d; return; }

      // fine della superficie: angolo esterno (gira attorno allo spigolo) oppure bordo libero
      if (H) this.x = end; else this.y = end;
      const mg = { x: -m.x, y: -m.y };
      const w = list.find(q => q !== s && q.o !== s.o && same(q.g, mg) && Math.abs(q.c - end) < 4 && s.c >= q.a - 4 && s.c <= q.b + 4);
      if (w) {
        this.seg = w; this.g = { ...w.g };
        if (w.o === 'h') this.y = w.c; else this.x = w.c;
        return;
      }
      this._edgeEnd(s, m);
    }
    _edgeEnd(s, m) {
      // un altro monitor oltre il bordo: salta di là
      const side = this.w.passageAt && !(this.noPass > 0) ? this.w.passageAt(this.x, this.y) : null;
      if (side) {
        if (this.state === 'steal') this._endSteal();
        const out = side === 'right' ? 1 : -1;
        this._detach(); this.state = 'fall'; this.target = null;
        if (s.o === 'v') { this.vx = out * 240; this.vy = m.y * 200 - 160; }
        else { this.vx = m.x * 220; this.vy = s.g.y < 0 ? 0 : -150; }
        return;
      }
      if (isFloor(s)) {
        if (!s.solid && (s.bed || this.wantDrop || Math.random() < 0.35)) {
          this._letGo(); this.vx = m.x * 90; this.vy = -120;
        } else this.dir = -this.dir;
        return;
      }
      this._letGo(); this.vx += m.x * 80; this.vy += m.y * 80;
    }
    // in volo: si aggrappa alla prima superficie che attraversa
    // (solo attraversamenti veri: chi parte esattamente da un bordo non ci si deve riattaccare)
    _collide(px, py) {
      let best = null, bt = 2;
      const skip = this.leftAt > this.t - 0.3 ? this.leftSeg : null;
      for (const s of this.surfaces()) {
        if (skip && (s === skip || s.id === skip.id)) continue;
        if (s.o === 'h') {
          const dy = this.y - py; if (Math.abs(dy) < 1e-6) continue;
          if (s.g.y > 0 && !(py < s.c && this.y >= s.c)) continue;
          if (s.g.y < 0 && !(py > s.c && this.y <= s.c)) continue;
          const f = clamp((s.c - py) / dy, 0, 1), xx = px + (this.x - px) * f;
          if (xx < s.a || xx > s.b) continue;
          if (f < bt) { bt = f; best = { s, x: xx, y: s.c }; }
        } else {
          const dx = this.x - px; if (Math.abs(dx) < 1e-6) continue;
          if (s.g.x > 0 && !(px < s.c && this.x >= s.c)) continue;
          if (s.g.x < 0 && !(px > s.c && this.x <= s.c)) continue;
          const f = clamp((s.c - px) / dx, 0, 1), yy = py + (this.y - py) * f;
          if (yy < s.a || yy > s.b) continue;
          if (f < bt) { bt = f; best = { s, x: s.c, y: yy }; }
        }
      }
      return best;
    }
    _stick(hit) {
      const s = hit.s;
      this.seg = s; this.g = { ...s.g }; this.x = hit.x; this.y = hit.y;
      const t = tan(this.g), vt = this.vx * t.x + this.vy * t.y;
      if (Math.abs(vt) > 20) this.dir = Math.sign(vt);
      this.sp.squash.vel += clamp(Math.hypot(this.vx, this.vy) / 160, 3, 14);
      this.vx = this.vy = 0;
      this.state = 'idle'; this.timer = rnd(0.4, 1);
      if (isFloor(s)) for (let i = 0; i < 6; i++) this.scene.dust(this);
      const fn = this.afterLandFn; this.afterLandFn = null;
      if (fn && isFloor(s)) fn();
      if (this.pending && isFloor(s)) { const c = this.pending; this.pending = null; this.command(c); }
      else if (this.arrivedDir && isFloor(s)) {
        this.state = 'walk'; this.dir = this.arrivedDir; this.timer = rnd(4, 7); this.arrivedDir = null;
      }
    }
    _flightTime(c) {
      const up = Math.max(20, this.y - (c - 70));
      return Math.sqrt(2 * up / GRAV) + Math.sqrt(2 * 70 / GRAV);
    }
    _jumpTo(q, then) {
      const tx = clamp(this.x, q.a + 50, q.b - 50);
      const up = Math.max(20, this.y - (q.c - 70));
      this.vy = -Math.sqrt(2 * GRAV * up);
      this.vx = (tx - this.x) / this._flightTime(q.c);
      this.dir = this.vx >= 0 ? 1 : -1;
      this.state = 'fall'; this._detach();
      this.sp.squash.vel = -9;
      this.afterLandFn = then || null;
    }

    // ---------- decisioni ----------
    _explore(side, lead = true) {
      this.state = 'walk'; this.dir = side === 'left' ? -1 : 1; this.timer = 45;
      this.exploring = true; this.roam = rnd(30, 70); this.target = null;
      // a volte gli amici vicini lo seguono
      if (lead) for (const p of this.scene.list()) {
        if (p !== this && p.seg === this.seg && ['idle', 'walk'].includes(p.state) && p.target == null && !p.exploring && Math.random() < 0.45)
          setTimeout(() => p.present && p.seg && p._explore(side, false), rnd(300, 1200));
      }
    }
    _think() {
      this.target = null; this.onArrive = null; this.wantDrop = false; this.walkSpeed = 95; this.buddy = null;
      const s = this.stats, seg = this.seg;
      if (!seg) { this.state = 'fall'; return; }
      if (seg.bed) {
        this.exploring = false;
        if (s.energia < 85) return this._sleep();
        this.wantDrop = true; this.state = 'walk'; this.timer = 3; return;
      }
      if (!isFloor(seg)) {
        // su pareti, soffitti e bordi delle finestre: cammina, ogni tanto si lascia cadere
        if (this.exploring) { this.state = 'walk'; this.timer = 10; return; }
        const drop = seg.room ? 0.15 : 0.06;
        if (s.energia < 20 || Math.random() < drop) return this._letGo();
        if (Math.random() < 0.8) { this.state = 'walk'; if (Math.random() < 0.15) this.dir = -this.dir; this.timer = rnd(3, 8); }
        else { this.state = 'idle'; this.timer = rnd(1, 2.5); }
        return;
      }
      this.exploring = false;
      if (this.w.passageSides && this.roam <= 0 && s.energia > 25) {
        const sides = this.w.passageSides();
        if (sides.length) return this._explore(pick(sides));
      }
      if (s.energia < 20 && Math.random() < 0.5) {
        if (this.w.bed && this.w.bed()) return this.nap();
        return this._sleep();
      }
      // fame: va verso il cursore e chiede da mangiare
      if (s.pancia < 30 && Math.random() < 0.45) {
        const beg = () => { this.state = 'beg'; this.timer = rnd(2.2, 3.2); this.scene.hungry(this); this.hungerT = rnd(5, 8); };
        const mx = this.scene.mouse.x;
        if (mx > seg.a && mx < seg.b && Math.abs(mx - this.x) > 120) {
          const side = Math.sign(this.x - mx);
          this.goTo(mx + side * 90, beg); this.walkSpeed = 80;
        } else beg();
        return;
      }
      const r = Math.random();
      if (s.allegria > 75 && r < 0.08) return this._startDance(2.2);
      // va a cercare un amico sullo stesso pavimento
      const friends = this.scene.list().filter(p => p !== this && p.seg === seg && p.state !== 'sleep');
      if (friends.length && r < 0.12) {
        this.state = 'walk'; this.dir = this._dirTo(pick(friends)); this.timer = rnd(2, 4); return;
      }
      // salta sopra una finestra
      if (r < 0.42) {
        const tops = this.surfaces().filter(q => isFloor(q) && q !== seg && !q.bed && q.c < this.y - 80 && this.y - q.c < 750 && q.b - q.a > 160);
        if (tops.length) {
          const q = pick(tops), tx = clamp(this.x, q.a + 60, q.b - 60);
          if (Math.abs(tx - this.x) <= 520 * this._flightTime(q.c)) return this._jumpTo(q);
        }
      }
      // parte verso un altro monitor (si arrampica se serve)
      if (this.w.passageSides && r < 0.5) {
        const sides = this.w.passageSides();
        if (sides.length) return this._explore(pick(sides));
      }
      if (r < 0.82) {
        this.state = 'walk'; this.dir = Math.random() < 0.5 ? -1 : 1; this.timer = rnd(2, 6);
        if (s.pancia < 30) this.walkSpeed = 65; // affamato: cammina fiacco
      }
      else { this.state = 'idle'; this.timer = rnd(1.5, 4); }
    }
    _startDance(time) {
      if (!isFloor(this.seg)) { this.state = 'idle'; this.timer = 0.5; return; }
      this.state = 'dance'; this.timer = time; this.danceT = 0;
      this.target = null; this.onArrive = null;
    }
    _sleep() {
      if (!isFloor(this.seg)) return this._letGo();
      this.state = 'sleep'; this.timer = 999; this.target = null; this.napping = false; this.act('sleep');
    }
    _wake() { if (this.state === 'sleep') this.act('wake'); this.state = 'idle'; this.timer = 1; }
    _wakeQuiet() { if (this.state === 'sleep') this._wake(); }
    _startSteal() {
      if (this.state === 'steal' || this.scene.list().some(p => p.state === 'steal')) return;
      this.state = 'steal'; this.timer = 4.5; this.stealTurn = 0;
      this.act('stole');
      this.w.stealStart && this.w.stealStart(this.id);
    }
    _endSteal() {
      if (this.state !== 'steal') return;
      this.w.stealEnd && this.w.stealEnd(this.id);
      this.state = 'idle'; this.timer = 1.4;
    }

    // ---------- interazioni tra furetti ----------
    _greet(o) {
      for (const [a, b] of [[this, o], [o, this]]) {
        a.state = 'greet'; a.timer = 1.4; a.target = null; a.dir = a._dirTo(b);
      }
      this.scene.heart(this); this.act('social'); o.act('social');
    }
    _chase(o, time) {
      this.state = 'chase'; this.timer = time; this.buddy = o; this.target = null;
      if (o.state !== 'steal') { o.state = 'flee'; o.timer = time; o.buddy = this; o.target = null; }
    }
    _cuddle(sleeper) {
      const s = this.seg;
      if (sleeper.seg !== s || !isFloor(s)) return;
      const side = this.x < sleeper.x ? -1 : 1;
      const tx = clamp(sleeper.x + side * 64, s.a + 20, s.b - 20);
      this.goTo(tx, () => { this.dir = this._dirTo(sleeper); this._sleep(); });
    }

    // ---------- movimento ----------
    _walk(speed, dt) {
      if (!this.seg) { this.state = 'fall'; return; }
      if (this.target != null) {
        const H = this.seg.o === 'h', t = tan(this.g);
        const diff = this.target - this._along();
        if (Math.abs(diff) < 5) {
          this.target = null;
          const cb = this.onArrive; this.onArrive = null;
          this.state = 'idle'; this.timer = 0.6; this.walkSpeed = 95;
          cb && cb();
          return;
        }
        this.dir = Math.sign(diff * (H ? t.x : t.y)) || this.dir;
      }
      this.speed += (speed - this.speed) * Math.min(1, dt * 6);
      this._step(this.speed * this.sp.gait.v, dt);
    }
    _stealStep(dt) {
      this.stealTurn -= dt;
      if (this.stealTurn <= 0) { this.dir = Math.random() < 0.5 ? -1 : 1; this.stealTurn = rnd(0.5, 1.3); }
      this._walk(240, dt);
      if (this.mouthPt && this.w.moveCursor) this.w.moveCursor(this.id, this.mouthPt.x, this.mouthPt.y);
      if (Math.random() < dt * 5) this.scene.dust(this);
      if (this.timer <= 0) this._endSteal();
    }
    _dance(dt) {
      this.danceT -= dt;
      if (this.danceT <= 0) {
        this.danceT = rnd(0.5, 0.9);
        this.danceDir = Math.random() < 0.5 ? -1 : 1;
        this.dir = Math.random() < 0.55 ? this.danceDir : -this.danceDir; // a volte saltella all'indietro
      }
      const hop = Math.abs(Math.sin(this.t * 8.5));
      this.yoff = -hop * 18;
      if (hop < 0.12 && !this._hopLanded) { this.sp.squash.vel += 3.5; this._hopLanded = true; }
      if (hop > 0.3) this._hopLanded = false;
      const s = this.seg;
      if (s) this.x = clamp(this.x + this.danceDir * 60 * dt, s.a + 30, s.b - 30);
      if (Math.random() < dt * 2.5) this.scene.heart(this);
    }
    _followMouse(dt) {
      const m = this.scene.mouse, k = Math.min(1, dt * 22);
      const tx = m.x - 36 * K * this.sp.facing.v, ty = m.y + 30 * K;
      this.x += (tx - this.x) * k; this.y += (ty - this.y) * k;
    }

    // ---------- aggiornamento ----------
    update(dt) {
      this.t += dt; this.timer -= dt; this.coolT -= dt; this.roam -= dt;
      if (this.noPass > 0) this.noPass -= dt;
      if (!this.present) return;
      this._resync();
      if (this.petTime > 0 && performance.now() - this.lastPetMove > 2500) this.petTime = 0;

      // fame: ogni tanto mostra un fumetto con il biscotto
      const hungry = this.stats.pancia < 30;
      this.hungerT = (this.hungerT ?? rnd(1, 3)) - dt;
      if (hungry && this.hungerT <= 0 && !['sleep', 'held', 'fall', 'eat'].includes(this.state)) {
        this.scene.hungry(this);
        this.hungerT = this.stats.pancia < 15 ? rnd(3, 5) : rnd(6, 10);
      }

      const S = this.sp;
      let gaitT = 0, archT = 2, postT = 0, holdT = 0, lieT = 0, waveT = 0, mouthT = 0, fluffT = 0, tiltT = 0;
      this.mood = 'normal';
      if (this.state !== 'dance') this.yoff += (0 - this.yoff) * Math.min(1, dt * 12);

      switch (this.state) {
        case 'walk':
          gaitT = 1; this._walk(this.walkSpeed, dt);
          if (this.state === 'walk' && this.target == null && this.timer <= 0) this._think();
          break;
        case 'stand':
          postT = -1.15; waveT = this.timer < 3.1 ? 1 : 0; tiltT = 0.55; mouthT = 0.35; this.mood = 'happy';
          if (this.timer <= 0) { this.state = 'idle'; this.timer = rnd(0.8, 1.4); }
          break;
        case 'beg': {
          // in piedi verso il cursore, zampette che chiedono
          postT = -1.15; waveT = 0.55; tiltT = 0.45; mouthT = 0.2;
          const mdx = this.scene.mouse.x - this.x;
          if (Math.abs(mdx) > 30 && isFloor(this.seg)) this.dir = Math.sign(mdx);
          if (this.timer <= 0) { this.state = 'idle'; this.timer = rnd(0.8, 1.6); }
          break;
        }
        case 'petted':
          this.mood = 'happy'; tiltT = -0.25; mouthT = 0.15; archT = 5;
          if (this.timer <= 0) { this.state = 'idle'; this.timer = rnd(0.8, 2); }
          break;
        case 'greet':
          this.mood = 'happy'; tiltT = 0.3; mouthT = 0.12; archT = 4;
          if (this.timer <= 0) { this.state = 'idle'; this.timer = rnd(0.5, 1.2); }
          break;
        case 'chase':
        case 'flee': {
          gaitT = 1; this.mood = 'happy'; mouthT = this.state === 'chase' ? 0.6 : 0.3; archT = 6; fluffT = 0.5;
          const b = this.buddy;
          const valid = b && b.present && b.seg && b.state !== 'held' &&
            (this.state === 'chase' ? true : b.state === 'chase');
          if (!valid) { this.state = 'idle'; this.timer = 0.8; this.buddy = null; break; }
          if (b.seg === this.seg) this.dir = this.state === 'chase' ? this._dirTo(b) : -this._dirTo(b);
          this._walk(this.state === 'chase' ? 215 : 195, dt);
          if (this.state === 'chase' && b.seg === this.seg && Math.hypot(b.x - this.x, b.y - this.y) < 48) {
            // preso: festeggiano insieme
            if (b.state === 'flee') { this._startDance(1.6); b._startDance(1.6); this.scene.heart(this); this.scene.heart(b); }
            else { this.state = 'idle'; this.timer = 1; }
          } else if (this.timer <= 0 && (this.state === 'chase' || this.state === 'flee')) {
            this.state = 'idle'; this.timer = rnd(0.6, 1.2);
          }
          break;
        }
        case 'sleep':
          lieT = 1; this.mood = 'sleep'; tiltT = 0.14;
          if (Math.random() < dt * 0.7) this.scene.z(this);
          if (this.stats.energia >= 99) this._wake();
          break;
        case 'eat':
          tiltT = 0.4; mouthT = Math.sin(this.t * 13) > 0 ? 0.55 : 0;
          if (Math.random() < dt * 7) this.scene.crumb(this);
          if (this.snack) this.snack.size = clamp(this.timer / 2.6, 0, 1);
          if (this.timer <= 0) {
            if (this.snack) { this.scene.removeSnack(this.snack); this.snack = null; }
            this.w.onEatEnd && this.w.onEatEnd(this.id); this._startDance(1.8);
          }
          break;
        case 'dance':
          this.mood = 'happy'; archT = 13; mouthT = 0.8; fluffT = 1; this._dance(dt);
          if (this.timer <= 0) { this.state = 'idle'; this.timer = rnd(0.6, 1.2); }
          break;
        case 'steal':
          this.mood = 'grab'; mouthT = 0.9; gaitT = 1; archT = 5; this._stealStep(dt);
          break;
        case 'held':
          holdT = 1; postT = -Math.PI / 2 + clamp(this.scene.mouse.vx * 0.0007, -0.6, 0.6);
          tiltT = 1.2; this.mood = 'surprised'; mouthT = 0.35; fluffT = 0.4; this._followMouse(dt);
          break;
        case 'fall': {
          this.mood = 'surprised'; archT = -3; fluffT = 0.4;
          const px = this.x, py = this.y;
          this.vy += GRAV * dt; this.x += this.vx * dt; this.y += this.vy * dt;
          if (this.w.bounceWalls) {
            const mn = this.w.minX() - 30, mx = this.w.maxX() + 30;
            if (this.x < mn) { this.x = mn; this.vx = Math.abs(this.vx) * 0.5; }
            if (this.x > mx) { this.x = mx; this.vx = -Math.abs(this.vx) * 0.5; }
          }
          const hit = this._collide(px, py);
          if (hit) this._stick(hit);
          else if (this.y > this.scene.H + 400) {           // sicurezza: non perderlo mai
            this.x = clamp(this.x, 120, this.scene.W - 120); this.y = this.w.floorY() - 300; this.vx = this.vy = 0;
          }
          break;
        }
        default:
          if (this.timer <= 0) this._think();
      }

      const attached = this.seg && !['held', 'fall'].includes(this.state);
      const rt = attached ? angleOf(this.g) : 0;
      S.rot.target = S.rot.v + wrapPi(rt - S.rot.v);
      S.gait.target = gaitT; S.arch.target = archT; S.post.target = postT; S.hold.target = holdT;
      S.lie.target = lieT; S.wave.target = waveT; S.mouth.target = mouthT; S.fluff.target = fluffT;
      S.tilt.target = tiltT; S.facing.target = this.dir;
      for (const k in S) S[k].step(dt);
      const dec = Math.exp(-dt * 10); this.off.x *= dec; this.off.y *= dec;

      this.phase += dt * (this.state === 'steal' ? 17 : 10.5) * S.gait.v;
      this.blinkT -= dt;
      if (this.blinkT <= 0) { this.blink = 1; this.blinkT = rnd(2.4, 5); }
      this.blink = Math.max(0, this.blink - dt * 7);

      // lo sguardo segue il cursore quando è vicino (nel riferimento ruotato del furetto)
      const m = this.scene.mouse, r = S.rot.v;
      const hx = this.x + Math.cos(r) * 50 * this.dir, hy = this.y + Math.sin(r) * 50 * this.dir - 40;
      const dx = m.x - hx, dy = m.y - hy, d = Math.hypot(dx, dy);
      const lx = dx * Math.cos(-r) - dy * Math.sin(-r), ly = dx * Math.sin(-r) + dy * Math.cos(-r);
      const lt = d < 600 ? { x: clamp(lx / 80, -1, 1) * this.dir, y: clamp(ly / 80, -1, 1) } : { x: Math.sin(this.t * 0.7) * 0.5, y: 0 };
      this.look.x += (lt.x - this.look.x) * Math.min(1, dt * 8);
      this.look.y += (lt.y - this.look.y) * Math.min(1, dt * 8);
    }

    draw(c) {
      const S = this.sp, dx = this.x + this.off.x, dy = this.y + this.off.y;
      if (isFloor(this.seg) && this.state !== 'held') {
        const gy = this.seg.c, h = -this.yoff, k = clamp(1 - h / 350, 0.25, 1);
        const sg = c.createRadialGradient(dx, gy, 0, dx, gy, 70 * k);
        sg.addColorStop(0, 'rgba(35,20,45,.26)'); sg.addColorStop(1, 'rgba(35,20,45,0)');
        c.save(); c.translate(dx, gy); c.scale(1, 0.16); c.translate(-dx, -gy);
        c.fillStyle = sg; c.beginPath(); c.arc(dx, gy, 70 * k, 0, Math.PI * 2); c.fill(); c.restore();
      }
      const r = Ferret.draw(c, {
        x: dx, y: dy, rot: S.rot.v, lift: this.yoff, coat: this.data.coat,
        facing: S.facing.v, k: K, squash: clamp(S.squash.v * 0.06, -0.35, 0.35),
        t: this.t, gait: S.gait.v, phase: this.phase, arch: S.arch.v, lie: S.lie.v, post: S.post.v,
        hold: S.hold.v, wave: S.wave.v, mouth: Math.max(0, S.mouth.v), fluff: S.fluff.v, tilt: S.tilt.v,
        mood: this.mood, blink: this.blink, look: this.look,
      });
      this.bounds = r.bounds; this.mouthPt = r.mouth;
    }
  }

  // ======================================================================
  class Scene {
    constructor(canvas, world) {
      this.cv = canvas; this.ctx = canvas.getContext('2d'); this.w = world;
      this.pets = new Map(); this.parts = []; this.snacks = [];
      this.mouse = { x: -9999, y: -9999, down: false, downX: 0, downY: 0, moved: false, lastT: 0, vx: 0, vy: 0, pet: null };
      this.hoverPet = null; this.onHover = null; this.onSelect = null;

      addEventListener('mousemove', e => this._move(e));
      addEventListener('mousedown', e => this._down(e));
      addEventListener('mouseup', () => this._up());
      addEventListener('dblclick', e => {
        const [x, y] = this._pos(e);
        if (this.petAt(x, y) && this.w.dblclick) this.w.dblclick();
      });
      addEventListener('contextmenu', e => {
        const [x, y] = this._pos(e), p = this.petAt(x, y);
        if (p && this.w.contextMenu) { e.preventDefault(); this.w.contextMenu(p.id); }
      });
      addEventListener('resize', () => this.resize());
      this.resize();
      this._last = performance.now();
      requestAnimationFrame(t => this._loop(t));
    }
    // ---------- biscotti sul desktop ----------
    dropSnack(x, seg) {
      const s = { x, y: seg.c - 240, vy: 0, land: seg.c, size: 1, life: 25, landed: false };
      this.snacks.push(s);
      return s;
    }
    removeSnack(s) { this.snacks = this.snacks.filter(q => q !== s); }
    _snacks(dt) {
      for (const s of this.snacks) {
        s.life -= dt;
        if (!s.landed) {
          s.vy += GRAV * 0.6 * dt; s.y += s.vy * dt;
          if (s.y >= s.land) { s.y = s.land; s.vy = 0; s.landed = true; s.squash = 1; }
        }
        if (s.squash) s.squash = Math.max(0, s.squash - dt * 5);
      }
      this.snacks = this.snacks.filter(s => s.life > 0 && s.size > 0.04);
    }
    _drawSnacks(c) {
      for (const s of this.snacks) {
        const r = 10 * s.size, sq = (s.squash || 0) * 0.3;
        c.save();
        c.globalAlpha = clamp(s.life / 1.5, 0, 1);
        c.translate(s.x, s.y - r * (1 - sq));
        c.scale(1 + sq, 1 - sq);
        c.fillStyle = '#E8B072'; c.strokeStyle = 'rgba(90,50,30,.35)'; c.lineWidth = 1.5;
        c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.fill(); c.stroke();
        c.fillStyle = '#7A4A2A';
        for (const [dx, dy] of [[-3.5, -2.5], [3, -3.5], [1, 3], [-2.5, 3.5], [4.5, 1.5]]) {
          c.beginPath(); c.arc(dx * s.size, dy * s.size, 1.4 * s.size, 0, Math.PI * 2); c.fill();
        }
        c.restore();
      }
    }
    resize() {
      const r = this.cv.getBoundingClientRect();
      this.dpr = devicePixelRatio || 1; this.W = r.width; this.H = r.height;
      this.cv.width = Math.round(r.width * this.dpr); this.cv.height = Math.round(r.height * this.dpr);
    }
    surfaces() { return this.w.surfaces ? this.w.surfaces() : []; }
    list() { return [...this.pets.values()].filter(p => p.present); }
    get(id) { return this.pets.get(id); }
    add(data) {
      if (!this.pets.has(data.id)) this.pets.set(data.id, new Pet(this, data));
      return this.pets.get(data.id);
    }
    remove(id) {
      const p = this.pets.get(id);
      if (!p) return;
      p.leave(); this.pets.delete(id);
      if (this.hoverPet === p) this._setHover(null);
    }
    setData(list) { for (const d of list) { const p = this.pets.get(d.id); if (p) p.data = d; } }
    petAt(x, y) {
      const ps = this.list();
      for (let i = ps.length - 1; i >= 0; i--) if (ps[i]._inside(x, y)) return ps[i];
      return null;
    }
    _setHover(p) {
      const was = !!this.hoverPet;
      this.hoverPet = p;
      if (was !== !!p || this.mouse.down) this.onHover && this.onHover(!!p || this.mouse.down);
    }

    // ---------- input ----------
    _pos(e) { const r = this.cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
    _move(e) {
      const [x, y] = this._pos(e), m = this.mouse, now = performance.now();
      const dt = Math.max(8, now - m.lastT) / 1000;
      m.vx = m.vx * 0.6 + ((x - m.x) / dt) * 0.4; m.vy = m.vy * 0.6 + ((y - m.y) / dt) * 0.4;
      m.x = x; m.y = y; m.lastT = now;
      if (m.down) {
        if (!m.moved && Math.hypot(x - m.downX, y - m.downY) > 6) { m.moved = true; m.pet && m.pet._grab(); }
        return;
      }
      const p = this.petAt(x, y);
      if (p !== this.hoverPet) this._setHover(p);
      if (p) p._pet(now);
    }
    _down(e) {
      if (e.button !== 0) return;
      const [x, y] = this._pos(e), p = this.petAt(x, y);
      if (!p) return;
      const m = this.mouse; m.down = true; m.downX = x; m.downY = y; m.moved = false; m.pet = p;
      this.onSelect && this.onSelect(p.id);
    }
    _up() {
      const m = this.mouse;
      if (!m.down) return;
      m.down = false;
      const p = m.pet; m.pet = null;
      if (p) {
        if (p.state === 'held') {
          p.state = 'fall'; p.seg = null;
          p.vx = clamp(m.vx * 0.5, -900, 900); p.vy = clamp(m.vy * 0.5, -1200, 700);
        } else if (!m.moved) p._poke();
      }
      this._setHover(this.petAt(m.x, m.y));
      this.onHover && this.onHover(!!this.hoverPet);
    }

    // ---------- particelle ----------
    hungry(p) {
      if (this.parts.some(q => q.k === 'hungry' && q.pet === p)) return;
      this.parts.push({ k: 'hungry', pet: p, x: 0, y: 0, vx: 0, vy: 0, life: 2.4, max: 2.4 });
    }
    // nuvoletta senza parole con un biscotto, sopra la testa
    _drawHungry(c, q) {
      const p = q.pet;
      if (!p.present || !p.bounds) return;
      const age = q.max - q.life, tin = clamp(age / 0.35, 0, 1);
      const pop = 1 + 2.2 * Math.pow(tin - 1, 3) + 1.2 * Math.pow(tin - 1, 2);
      const x = clamp((p.bounds.x1 + p.bounds.x2) / 2 + p.dir * 18, 30, this.W - 30);
      const y = Math.max(34, p.bounds.y1 - 18) + Math.sin(age * 4) * 2;
      c.globalAlpha = clamp(q.life / 0.4, 0, 1);
      c.save(); c.translate(x, y); c.scale(pop, pop);
      c.shadowColor = 'rgba(43,33,64,.22)'; c.shadowBlur = 10; c.shadowOffsetY = 3;
      c.fillStyle = '#FFF9F2';
      c.beginPath(); c.arc(0, 0, 19, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.arc(-p.dir * 12, 20, 4.5, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.arc(-p.dir * 17, 28, 2.5, 0, Math.PI * 2); c.fill();
      c.shadowColor = 'transparent';
      // biscotto con un morso
      c.fillStyle = '#E8B072';
      c.beginPath(); c.arc(0, 0, 11, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#FFF9F2';
      c.beginPath(); c.arc(9, -7, 5, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#7A4A2A';
      for (const [dx, dy] of [[-4, -3], [2, 4], [-3, 5], [4, -1], [-6, 2]]) { c.beginPath(); c.arc(dx, dy, 1.5, 0, Math.PI * 2); c.fill(); }
      c.restore();
    }
    heart(p) { this.parts.push({ k: 'heart', x: p.x + rnd(-30, 40), y: p.y - 70 + p.yoff, vx: rnd(-12, 12), vy: -55, life: 1.5, max: 1.5, r: rnd(7, 11) }); }
    z(p) { this.parts.push({ k: 'z', x: p.x + p.dir * 40, y: p.y - 40, vx: 14, vy: -26, life: 2.4, max: 2.4, r: rnd(12, 18) }); }
    crumb(p) { this.parts.push({ k: 'crumb', x: p.x + p.dir * 70, y: p.y - 14, vx: rnd(-50, 50), vy: rnd(-120, -30), life: 0.7, max: 0.7, g: true, r: rnd(2, 3.5) }); }
    dust(p) {
      const t = tan(p.g), s = rnd(-50, 50);
      this.parts.push({ k: 'dust', x: p.x + t.x * s, y: p.y + t.y * s, vx: rnd(-40, 40), vy: rnd(-40, -10), life: 0.6, max: 0.6, r: rnd(4, 8) });
    }

    // ---------- vita sociale ----------
    _social() {
      const ps = this.list();
      if (ps.length < 2) return;
      const thief = ps.find(p => p.state === 'steal');
      if (thief) for (const p of ps) {
        if (p !== thief && p.seg && !p.exploring && ['idle', 'walk', 'petted', 'greet'].includes(p.state) && p.target == null) p._chase(thief, 4.5);
      }
      const free = p => p.seg && ['idle', 'walk'].includes(p.state) && p.target == null && p.coolT <= 0 && !p.exploring;
      for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
        const a = ps[i], b = ps[j];
        // uno dorme e l'altro è stanco: si addormenta accanto
        for (const [s, o] of [[a, b], [b, a]]) {
          if (s.state === 'sleep' && free(o) && o.stats.energia < 55 && o.seg === s.seg) { o._cuddle(s); o.coolT = 20; }
        }
        if (!free(a) || !free(b) || a.seg !== b.seg) continue;
        if (Math.hypot(a.x - b.x, a.y - b.y) > 170) continue;
        const playful = a.stats.allegria > 35 && a.stats.energia > 30 && b.stats.energia > 30;
        if (playful && Math.random() < 0.55) {
          const time = rnd(3.5, 6);
          if (Math.random() < 0.5) a._chase(b, time); else b._chase(a, time);
        } else a._greet(b);
        a.coolT = b.coolT = rnd(9, 18);
      }
    }

    // ---------- loop ----------
    _loop(now) {
      const dt = Math.min(0.04, (now - this._last) / 1000);
      this._last = now;
      for (const p of this.pets.values()) p.update(dt);
      this._social();
      this._snacks(dt);
      for (const p of this.parts) { p.life -= dt; if (p.g) p.vy += 700 * dt; p.x += p.vx * dt; p.y += p.vy * dt; }
      this.parts = this.parts.filter(p => p.life > 0);
      this._draw();
      requestAnimationFrame(t => this._loop(t));
    }
    _draw() {
      const c = this.ctx;
      c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      c.clearRect(0, 0, this.W, this.H);
      this._drawSnacks(c);
      const order = s => s.state === 'sleep' ? 0 : s.state === 'held' ? 2 : 1;
      for (const p of this.list().sort((a, b) => order(a) - order(b))) p.draw(c);
      for (const p of this.parts) {
        const a = clamp(p.life / p.max, 0, 1);
        c.globalAlpha = a;
        if (p.k === 'heart') Ferret.heart(c, p.x, p.y, p.r, '#FF7FA6');
        else if (p.k === 'z') { c.fillStyle = '#8F7BD8'; c.font = `600 ${p.r}px Fredoka, "Segoe UI", sans-serif`; c.fillText('z', p.x, p.y); }
        else if (p.k === 'crumb') { c.fillStyle = '#C98A4B'; c.beginPath(); c.arc(p.x, p.y, p.r, 0, Math.PI * 2); c.fill(); }
        else if (p.k === 'hungry') this._drawHungry(c, p);
        else if (p.k === 'dust') { c.fillStyle = 'rgba(236,226,248,.8)'; c.beginPath(); c.arc(p.x, p.y, p.r * (1.6 - a), 0, Math.PI * 2); c.fill(); }
        c.globalAlpha = 1;
      }
    }
  }

  window.FerretScene = Scene;
})();
