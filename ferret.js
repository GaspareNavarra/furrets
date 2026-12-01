// Il furetto, disegnato in vettoriale su canvas.
// Il corpo è una "spina" di punti con spessore variabile: si inarca, si allunga,
// ruota attorno ai fianchi (in piedi) o al collo (preso per la collottola).
(function () {
  // manti veri dei furetti: zibellino, albino, cannella
  const BASE = {
    back: '#7E5136', mid: '#B07E57', belly: '#EBCDA8',
    leg: '#5A3A2C', legFar: '#45302A', tailTip: '#3F2A22',
    face: '#FFF6EA', mask: '#6B4333', ear: '#F4DFCA', earIn: '#E9A3A1',
    nose: '#E7868C', eye: '#1D1320', mouth: '#9E3A55', tongue: '#FF8FA3',
    blush: 'rgba(255,140,165,.35)', line: 'rgba(52,26,30,.28)',
  };
  const PAL = {
    sable: BASE,
    albino: {
      ...BASE, back: '#EFE6D8', mid: '#F8F1E6', belly: '#FFFBF4', leg: '#E4D8C8', legFar: '#D3C5B3',
      tailTip: '#E0D3C1', face: '#FFFDF8', mask: 'rgba(0,0,0,0)', ear: '#FFF3EA', eye: '#B8324F',
      line: 'rgba(110,80,70,.38)',
    },
    cinnamon: {
      ...BASE, back: '#A5582F', mid: '#C98552', belly: '#F1D3AE', leg: '#8A4524', legFar: '#733A1F',
      tailTip: '#6E3A20', mask: '#93522F', face: '#FFF4E6',
    },
  };
  let COL = BASE;
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function rot(p, c, a) {
    const s = Math.sin(a), co = Math.cos(a), dx = p.x - c.x, dy = p.y - c.y;
    return { x: c.x + dx * co - dy * s, y: c.y + dx * s + dy * co };
  }
  function smoothPath(ctx, arr) {
    for (let i = 1; i < arr.length - 1; i++) {
      const m = { x: (arr[i].x + arr[i + 1].x) / 2, y: (arr[i].y + arr[i + 1].y) / 2 };
      ctx.quadraticCurveTo(arr[i].x, arr[i].y, m.x, m.y);
    }
    const l = arr[arr.length - 1];
    ctx.lineTo(l.x, l.y);
  }
  function ellipse(ctx, x, y, rx, ry, fill, r = 0) {
    ctx.beginPath(); ctx.ellipse(x, y, Math.max(.01, rx), Math.max(.01, ry), r, 0, Math.PI * 2);
    ctx.fillStyle = fill; ctx.fill();
  }

  /**
   * s: { x, y (punto a terra, px css), facing (-1..1), k (scala), squash, t,
   *      gait (0..1), phase, arch, lie (0..1), post (rad), hold (0..1),
   *      wave (0..1), mouth (0..1), fluff (0..1), tilt (rad), mood, blink (0..1),
   *      look {x,y}, breath }
   * ritorna { mouth:{x,y}, bounds:{x1,y1,x2,y2} } in coordinate canvas
   */
  function draw(ctx, s) {
    COL = PAL[s.coat] || BASE;
    const k = s.k;
    const sx = s.facing * k * (1 + s.squash * 0.35);
    const sy = k * (1 - s.squash * 0.45);
    const rotA = s.rot || 0, hop = s.lift || 0;
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(rotA);
    ctx.translate(0, hop);
    ctx.scale(sx, sy);

    const base = -22 + s.lie * 11;
    const breath = Math.sin(s.t * 2.4) * 0.5 + 0.5;
    const arch = s.arch + s.gait * Math.sin(s.phase * 2) * 3;
    const bob = s.gait * Math.abs(Math.sin(s.phase)) * -2.5;

    // spina: dalla coda (u=0) al collo (u=1)
    const N = 14, pts = [];
    for (let i = 0; i < N; i++) {
      const u = i / (N - 1);
      const x = -44 + 80 * u;
      const y = base + bob - arch * Math.sin(Math.PI * u);
      const w = (7 + 7 * Math.sin(Math.PI * (0.1 + 0.8 * u))) * (1 + breath * 0.035 * (1 + s.lie)) * (1 - s.lie * 0.06);
      pts.push({ x, y, w });
    }
    const hip = { x: -28, y: base }, neck = { x: 36, y: base };
    const pivot = { x: lerp(hip.x, neck.x, s.hold), y: lerp(hip.y, neck.y, s.hold) };
    const R = p => rot(p, pivot, s.post);
    const wall = s.wall || 0;
    const standing = clamp(-s.post / 1.1, 0, 1) * (1 - s.hold) * (1 - wall);
    const airborne = s.hold;

    // --- zampe ---
    const legPts = [
      { u: 0.12, far: true, ph: 0, front: false },
      { u: 0.82, far: true, ph: Math.PI, front: true },
    ];
    const legPtsNear = [
      { u: 0.2, far: false, ph: Math.PI, front: false },
      { u: 0.74, far: false, ph: 0, front: true },
    ];
    const stride = 7, lift = 5;
    function leg(L) {
      if (s.lie > 0.55) return;
      const p = pts[Math.round(L.u * (N - 1))];
      const root = R({ x: p.x, y: p.y + p.w * 0.45 });
      const len = 15 * (1 - s.lie * 0.6);
      const sw = Math.sin(s.phase + L.ph);
      let foot = { x: p.x + sw * stride * s.gait, y: -Math.max(0, Math.cos(s.phase + L.ph)) * lift * s.gait };
      if (L.front) {
        // in piedi o in braccio: zampe anteriori raccolte sul petto
        const tucked = { x: root.x + 3, y: root.y + 10 };
        foot = { x: lerp(foot.x, tucked.x, Math.max(standing, airborne)), y: lerp(foot.y, tucked.y, Math.max(standing, airborne)) };
        if (!L.far && s.wave > 0.01) {
          const wv = { x: root.x + 11, y: root.y - 6 + Math.sin(s.t * 15) * 5 };
          foot = { x: lerp(foot.x, wv.x, s.wave), y: lerp(foot.y, wv.y, s.wave) };
        }
      } else {
        const dang = { x: root.x - 2, y: root.y + 13 };
        foot = { x: lerp(foot.x, dang.x, airborne), y: lerp(foot.y, dang.y, airborne) };
        if (standing > 0) foot.x = lerp(foot.x, root.x + 4, standing);
      }
      if (wall > 0.01) {
        // arrampicata: le zampe si muovono nel riferimento del corpo, aggrappate al bordo
        const bf = R({ x: p.x + sw * stride * s.gait, y: p.y + p.w * 0.45 + 13 - Math.max(0, Math.cos(s.phase + L.ph)) * lift * s.gait });
        foot = { x: lerp(foot.x, bf.x, wall), y: lerp(foot.y, bf.y, wall) };
      }
      // limita la lunghezza della zampa
      const dx = foot.x - root.x, dy = foot.y - root.y, d = Math.hypot(dx, dy) || 1;
      if (d > len * 1.25) { foot.x = root.x + dx / d * len * 1.25; foot.y = root.y + dy / d * len * 1.25; }
      ctx.strokeStyle = L.far ? COL.legFar : COL.leg;
      ctx.lineWidth = 7.5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(root.x, root.y);
      ctx.quadraticCurveTo((root.x + foot.x) / 2 + (L.front ? 2 : -2), (root.y + foot.y) / 2, foot.x, foot.y);
      ctx.stroke();
      ellipse(ctx, foot.x + 1.2, foot.y - 0.6, 4.4, 3.2, L.far ? COL.legFar : COL.leg);
    }
    legPts.forEach(leg);

    // --- coda ---
    const tb = R({ x: pts[0].x + 3, y: pts[0].y });
    let ang = Math.PI - 0.22 + s.post * (1 - s.hold * 0.4) - s.fluff * 0.5 + s.lie * 0.15;
    let tp = tb;
    const segs = 7;
    for (let i = 0; i < segs; i++) {
      const a = ang + Math.sin(s.t * 3.1 - i * 0.7) * (0.08 + 0.18 * s.fluff + 0.1 * s.gait) + i * (0.05 - s.fluff * 0.05);
      const len = 6.8;
      const np = { x: tp.x + Math.cos(a) * len, y: tp.y + Math.sin(a) * len };
      const wdt = (7.2 - i * 0.75) * (1 + s.fluff * 0.7);
      ctx.strokeStyle = i > 4 ? COL.tailTip : i > 2 ? COL.leg : COL.back;
      ctx.lineWidth = wdt; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(tp.x, tp.y); ctx.lineTo(np.x, np.y); ctx.stroke();
      tp = np; ang = a;
    }

    // --- corpo ---
    const top = pts.map(p => R({ x: p.x, y: p.y - p.w }));
    const bot = pts.map(p => R({ x: p.x, y: p.y + p.w * 0.92 })).reverse();
    const g1 = R({ x: 0, y: base - 15 }), g2 = R({ x: 0, y: base + 14 });
    const grad = ctx.createLinearGradient(g1.x, g1.y, g2.x, g2.y);
    grad.addColorStop(0, COL.back); grad.addColorStop(0.45, COL.mid); grad.addColorStop(1, COL.belly);
    ctx.beginPath();
    ctx.moveTo(top[0].x, top[0].y);
    smoothPath(ctx, top);
    const nE = R({ x: pts[N - 1].x + 6, y: pts[N - 1].y });
    ctx.quadraticCurveTo(nE.x, nE.y, bot[0].x, bot[0].y);
    smoothPath(ctx, bot);
    const tE = R({ x: pts[0].x - 7, y: pts[0].y });
    ctx.quadraticCurveTo(tE.x, tE.y, top[0].x, top[0].y);
    ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();
    ctx.strokeStyle = COL.line; ctx.lineWidth = 1.2; ctx.stroke();

    legPtsNear.forEach(leg);

    // --- testa ---
    const hc = R({ x: pts[N - 1].x + 11, y: pts[N - 1].y - 6 + s.lie * 5 });
    const tilt = s.post + s.tilt;
    ctx.save();
    ctx.translate(hc.x, hc.y);
    ctx.rotate(tilt);
    // orecchio
    ellipse(ctx, -8, -10, 5.6, 5.4, COL.ear);
    ellipse(ctx, -7.5, -9.6, 3.2, 3, COL.earIn);
    // cranio e muso
    ctx.beginPath(); ctx.ellipse(0, 0, 15, 12.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = COL.face; ctx.fill(); ctx.strokeStyle = COL.line; ctx.lineWidth = 1.1; ctx.stroke();
    ellipse(ctx, 10.5, 4.2, 9.6, 7, COL.face);
    // mascherina
    ctx.globalAlpha = 0.9;
    ellipse(ctx, 3.5, -1.4, 10.8, 5.4, COL.mask, -0.12);
    ctx.globalAlpha = 1;
    ellipse(ctx, 8.5, 6.5, 3.6, 2.1, COL.blush);
    // occhio
    const ex = 6 + s.look.x * 1.3, ey = -2 + s.look.y * 1.1;
    ctx.strokeStyle = COL.eye; ctx.lineWidth = 2; ctx.lineCap = 'round';
    if (s.mood === 'happy') {
      ctx.beginPath(); ctx.arc(6, -0.6, 3.2, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
    } else if (s.mood === 'sleep') {
      ctx.beginPath(); ctx.arc(6, -3.2, 3, Math.PI * 0.15, Math.PI * 0.85); ctx.stroke();
    } else {
      const big = s.mood === 'surprised' ? 1.2 : 1;
      const squint = s.mood === 'grab' ? 0.55 : 1;
      const open = Math.max(0.08, (1 - s.blink) * squint);
      ellipse(ctx, ex, ey, 3.4 * big, 3.8 * big * open, COL.eye);
      if (open > 0.4) ellipse(ctx, ex - 1.1, ey - 1.4, 1.2, 1.2, '#fff');
      if (s.mood === 'grab') { ctx.beginPath(); ctx.moveTo(2.5, -6.5); ctx.lineTo(9.5, -4.2); ctx.stroke(); }
    }
    // naso
    ellipse(ctx, 19.2, 2.2, 3.1, 2.4, COL.nose);
    // bocca
    if (s.mouth > 0.06) {
      ellipse(ctx, 13.5, 8.4, 4.2, 3.4 * s.mouth, COL.mouth);
      ellipse(ctx, 13.5, 9.6 + s.mouth, 2.6, 1.4 * s.mouth, COL.tongue);
    } else {
      ctx.lineWidth = 1.3; ctx.strokeStyle = COL.mouth;
      ctx.beginPath(); ctx.moveTo(11.5, 7.3); ctx.quadraticCurveTo(13.5, 9.3, 15.8, 7.3); ctx.stroke();
    }
    // baffi
    ctx.strokeStyle = 'rgba(60,40,40,.35)'; ctx.lineWidth = 0.8;
    ctx.beginPath(); ctx.moveTo(15, 3.5); ctx.lineTo(27, 0.5); ctx.moveTo(15, 5); ctx.lineTo(26.5, 5.8); ctx.stroke();
    ctx.restore();

    ctx.restore();

    // punto della bocca e ingombro in coordinate canvas
    const m = rot({ x: 19, y: 7 }, { x: 0, y: 0 }, tilt);
    const cr = Math.cos(rotA), sr = Math.sin(rotA);
    const toC = p => {
      const lx = p.x * sx, ly = p.y * sy + hop;
      return { x: s.x + lx * cr - ly * sr, y: s.y + lx * sr + ly * cr };
    };
    const mouth = toC({ x: hc.x + m.x, y: hc.y + m.y });
    const all = top.concat(bot, [hc, tp, { x: -30, y: 0 }, { x: 30, y: 0 }]).map(toC);
    const xs = all.map(p => p.x), ys = all.map(p => p.y);
    const pad = 12 * k;
    return {
      mouth,
      bounds: { x1: Math.min(...xs) - pad, y1: Math.min(...ys) - pad, x2: Math.max(...xs) + pad, y2: Math.max(...ys) + pad },
    };
  }

  function heart(ctx, x, y, r, color) {
    ctx.save(); ctx.translate(x, y); ctx.scale(r / 10, r / 10);
    ctx.beginPath();
    ctx.moveTo(0, 4);
    ctx.bezierCurveTo(-12, -4, -6, -14, 0, -7);
    ctx.bezierCurveTo(6, -14, 12, -4, 0, 4);
    ctx.fillStyle = color; ctx.fill();
    ctx.restore();
  }

  window.Ferret = { draw, heart, colors: COL };
})();
