'use strict';
/* ================= Virtual ride view =================
 * A pseudo-3D road drawn on a 2D canvas (fast enough for older tablets), with
 * computer-controlled riders. Speed comes from a simple cycling physics model:
 * your (estimated) power against gravity, rolling resistance and air drag.
 * Uses globals from index.html: live, ride, currentSeg, fmt, $.
 */
const World = (() => {
  const SEG = 5;                 // metres per road segment
  const ROAD_W = 4;              // half road width (m)
  const DRAW = 150;              // segments drawn ahead (~750 m)
  const CAM_H = 2.7, CAM_BACK = 8.5, FOV = 70 * Math.PI / 180;
  const G = 9.81, RHO = 1.225, CRR = 0.005, CDA = 0.32, BIKE_KG = 9, MAX_V = 22;
  // The bike can't make hills physically harder (manual knob), so hills slow you half as much as in real life.
  const HILL_EFFECT = 0.5;

  /* ---------- Themes & routes ---------- */
  const THEMES = {
    lake:   { sky: ['#4f95dd', '#cfe7f8'], far: '#8aa2c2', near: '#5d8c55', water: '#5b9bd5',
              grass: ['#72b052', '#69a74a'], rumble: ['#e8e8e8', '#c0392b'], road: ['#5c5f64', '#585b60'],
              trees: ['#2f7d32', '#3c8d40', '#4caf50'], shape: 'round', kind: 'lake' },
    valley: { sky: ['#ee9f5a', '#fbe4c2'], far: '#a48aa8', near: '#81924f',
              grass: ['#a3b85c', '#9ab055'], rumble: ['#f0f0f0', '#2b6cb0'], road: ['#626468', '#5d5f63'],
              trees: ['#c0612b', '#d98c2b', '#7a9a2e', '#b8452a'], shape: 'round', kind: 'valley',
              fields: [['#d9b44a', '#d2ad44'], ['#8a6a3d', '#836439'], ['#9bb55a', '#93ad53'], ['#c98a3a', '#c18334'], ['#6f9a3f', '#68923a']] },
    alpine: { sky: ['#3577c6', '#d7ecff'], far: '#dfe8f2', near: '#4f6f4b', snow: true,
              grass: ['#5e914b', '#578945'], rumble: ['#ffffff', '#d35400'], road: ['#55585c', '#515458'],
              trees: ['#1f5e3a', '#246b42', '#2e7d4f'], shape: 'pine', kind: 'alpine' },
  };
  // Sections: [length m, curve, grade %]. Curve ±0.06 is a sharp bend.
  const BUILTIN = [
    { id: 'lake', name: 'Lakeside Loop', theme: 'lake', desc: 'about 8 km, mostly flat with gentle bends', sections: [
      [400, 0, 0], [300, 0.03, 0.5], [500, 0, 1], [300, -0.04, -1], [600, 0, 0], [400, 0.05, 1.5], [300, 0, -1.5],
      [500, -0.025, 0], [400, 0.035, 0.8], [600, 0, 0], [300, -0.05, -0.8], [500, 0, 0.5], [400, 0.02, 0],
      [600, -0.03, -0.5], [500, 0, 0], [400, 0.04, 1], [300, 0, -1], [500, -0.02, 0] ] },
    { id: 'valley', name: 'Valley Rollers', theme: 'valley', desc: 'about 12 km of rolling hills', sections: [
      [300, 0, 0], [500, 0.02, 3], [300, 0, 4], [400, -0.03, -3], [300, 0, -4], [400, 0.04, 0], [600, 0, 2.5],
      [300, -0.02, 5], [500, 0.03, -2.5], [300, 0, -5], [500, -0.04, 1], [700, 0, 3], [400, 0.05, 0],
      [600, -0.02, -3], [400, 0, 2], [500, 0.03, 4], [300, 0, 0], [600, -0.03, -4], [500, 0, -1], [400, 0.02, 0],
      [600, 0, 3], [400, -0.04, -3], [500, 0, 0] ] },
    { id: 'alpine', name: 'Summit Climb', theme: 'alpine', desc: '5 km climb at about 6%, then the descent', sections: [
      [300, 0, 0], [400, 0.02, 4], [500, -0.05, 6], [300, 0.06, 7], [500, -0.04, 6], [400, 0.05, 8],
      [500, -0.06, 6], [400, 0.04, 5], [500, -0.03, 7], [400, 0.05, 6], [300, 0, 2], [400, -0.05, -6],
      [500, 0.06, -7], [600, -0.04, -6], [500, 0.05, -8], [600, -0.05, -6], [500, 0.03, -5], [400, 0, -3], [300, 0, 0] ] },
  ];

  const ease = t => t * t * (3 - 2 * t);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function buildFromSections(sections) {
    const curve = [], grade = [];
    let pc = 0, pg = 0;
    for (const [len, c, g] of sections) {
      const n = Math.max(1, Math.round(len / SEG)), ramp = Math.min(20, n);
      for (let i = 0; i < n; i++) { const t = ease(Math.min(1, i / ramp)); curve.push(pc + (c - pc) * t); grade.push(pg + (g - pg) * t); }
      pc = c; pg = g;
    }
    return finish(curve, grade);
  }

  // Integrate grade into elevation and close the loop so lap 2 starts at the same height.
  function finish(curve, grade) {
    const N = curve.length, elev = new Float32Array(N + 1);
    for (let i = 0; i < N; i++) elev[i + 1] = elev[i] + grade[i] / 100 * SEG;
    const drift = elev[N];
    for (let i = 0; i <= N; i++) elev[i] -= drift * i / N;
    const gr = new Float32Array(N);
    let min = Infinity, max = -Infinity, climb = 0;
    for (let i = 0; i < N; i++) {
      gr[i] = (elev[i + 1] - elev[i]) / SEG * 100;
      if (elev[i + 1] > elev[i]) climb += elev[i + 1] - elev[i];
    }
    for (const e of elev) { min = Math.min(min, e); max = Math.max(max, e); }
    return { N, length: N * SEG, curve: Float32Array.from(curve), grade: gr, elev, min, max, climb };
  }

  function compile(def) {
    const r = def.sections ? buildFromSections(def.sections) : finish(def.curve, def.grade);
    return Object.assign(r, { id: def.id, name: def.name, theme: THEMES[def.theme] || THEMES.valley, desc: def.desc });
  }

  /* ---------- Riders ---------- */
  const BOTS = [
    ['Ava', '#e74c3c', '#ffffff'], ['Marco', '#3498db', '#222222'], ['Kenji', '#f1c40f', '#333333'], ['Lena', '#2ecc71', '#ffffff'],
    ['Sam', '#9b59b6', '#eeeeee'], ['Priya', '#e67e22', '#ffffff'], ['Tomás', '#1abc9c', '#222222'],
  ];
  let riders = [], you, route, routeDef, refPower = 60, simT = 0, bgOff = 0;

  function makeRiders() {
    you = { name: 'You', color: '#ff5a36', helmet: '#ffffff', kg: riderKg(), factor: 1, lane: 0.9, laneTarget: 0.9, z: 0, v: 0, phase: 0, power: 0, isYou: true };
    riders = [you];
    BOTS.forEach(([name, color, helmet], i) => {
      const base = (i % 2 ? -1 : 1) * (0.6 + (i % 3) * 0.9);
      riders.push({ name, color, helmet, kg: 62 + ((i * 37) % 25), factor: 0.86 + ((i * 53) % 30) / 100,
        baseLane: base, lane: base, laneTarget: base, z: -9 + i * 4, v: 0, phase: i, power: 0, wob: i * 1.7 });
    });
  }
  function riderKg() { return clamp(+(localStorage.getItem('echelon.kg') || 75), 30, 200); }

  function segIndex(z) { const i = Math.floor(z / SEG) % route.N; return i < 0 ? i + route.N : i; }
  function elevAt(z) {
    const f = z / SEG, i = Math.floor(f), t = f - i, k = ((i % route.N) + route.N) % route.N;
    return route.elev[k] + (route.elev[k + 1] - route.elev[k]) * t;
  }
  const gradeAt = z => route.grade[segIndex(z)];

  function drafting(r) {
    for (const o of riders) {
      if (o === r) continue;
      const d = o.z - r.z;
      if (d > 0.8 && d < 8 && Math.abs(o.lane - r.lane) < 1.1) return true;
    }
    return false;
  }

  function physics(r, P, dt) {
    const m = r.kg + BIKE_KG, th = Math.atan(gradeAt(r.z) * HILL_EFFECT / 100);
    r.draft = drafting(r);
    const drag = 0.5 * RHO * CDA * (r.draft ? 0.68 : 1) * r.v * r.v;
    const resist = m * G * (Math.sin(th) + CRR * Math.cos(th)) + drag;
    const drive = Math.min(P / Math.max(r.v, 0.3), 300);
    r.v = clamp(r.v + (drive - resist) / m * dt, 0, MAX_V);
    r.z += r.v * dt;
  }

  function step(dt) {
    simT += dt;
    const P = live.power || 0;
    refPower += (Math.max(20, P) - refPower) * Math.min(1, dt / 20);   // ~20 s average of your power
    you.power = P;
    physics(you, P, dt);
    you.phase += (live.cadence / 60) * 2 * Math.PI * dt;

    for (const b of riders) {
      if (b.isYou) continue;
      const gap = b.z - you.z;
      let elastic = 1;                                    // keep the group together
      if (gap > 40) elastic = Math.max(0.55, 1 - (gap - 40) / 250);
      if (gap < -40) elastic = Math.min(1.6, 1 + (-gap - 40) / 250);
      const surge = 1 + 0.09 * Math.sin(simT * 0.07 + b.wob) + 0.05 * Math.sin(simT * 0.23 + b.wob * 2);
      b.power = refPower * b.factor * surge * elastic * (b.kg / 72);
      physics(b, b.power, dt);
      const cad = b.v > 0.5 ? 82 + 8 * Math.sin(simT * 0.1 + b.wob) : 0;
      b.phase += cad / 60 * 2 * Math.PI * dt;
      // Move aside when about to run into someone
      let blocked = false;
      for (const o of riders) if (o !== b && o.z - b.z > 0 && o.z - b.z < 3 && Math.abs(o.lane - b.lane) < 0.8 && b.v > o.v) blocked = true;
      b.laneTarget = blocked ? clamp(b.baseLane + (b.baseLane > 0 ? -1.4 : 1.4), -3, 3) : b.baseLane + 0.25 * Math.sin(simT * 0.15 + b.wob);
      b.lane += (b.laneTarget - b.lane) * Math.min(1, dt * 0.8);
    }
    bgOff += route.curve[segIndex(you.z)] * you.v * dt * 60;
  }

  /* ---------- Rendering ---------- */
  let canvas, ctx, W = 0, H = 0, bgCache = null, profileCache = null;

  function hash(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (w && h && (w !== W || h !== H)) { canvas.width = W = w; canvas.height = H = h; bgCache = null; profileCache = null; }
  }

  // Sky + mountains are pre-drawn into a wide strip and scrolled with the bends.
  function buildBackground() {
    const th = route.theme, bw = W * 2, hz = Math.round(H * 0.42);
    const c = document.createElement('canvas'); c.width = bw; c.height = hz;
    const g = c.getContext('2d');
    const sky = g.createLinearGradient(0, 0, 0, hz); sky.addColorStop(0, th.sky[0]); sky.addColorStop(1, th.sky[1]);
    g.fillStyle = sky; g.fillRect(0, 0, bw, hz);
    const ridge = (amp, base, color, seed, snow) => {
      g.beginPath(); g.moveTo(0, hz);
      const pts = [];
      for (let x = 0; x <= bw; x += 8) {
        const t = x / bw * Math.PI * 2;   // periodic so the strip tiles seamlessly
        const y = base - amp * (0.55 * Math.sin(t * 3 + seed) + 0.3 * Math.sin(t * 7 + seed * 2) + 0.15 * Math.sin(t * 17 + seed * 3) + 0.6);
        pts.push([x, y]); g.lineTo(x, y);
      }
      g.lineTo(bw, hz); g.closePath(); g.fillStyle = color; g.fill();
      if (snow) {           // snow caps above a height line
        g.save(); g.clip(); g.fillStyle = 'rgba(255,255,255,.85)';
        g.beginPath(); g.moveTo(0, 0); for (const [x, y] of pts) g.lineTo(x, Math.min(y + amp * 0.35, base - amp * 0.55)); g.lineTo(bw, 0); g.closePath(); g.fill(); g.restore();
      }
    };
    ridge(hz * 0.45, hz * 0.98, th.far, 1.3, th.snow);
    ridge(hz * 0.22, hz * 1.0, th.near, 4.1, false);
    if (th.water) { g.fillStyle = th.water; g.fillRect(0, hz - hz * 0.06, bw, hz * 0.06); }
    bgCache = c;
  }

  function buildProfile(w, h) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'), span = Math.max(20, route.max - route.min);
    g.fillStyle = 'rgba(10,14,20,.55)'; g.fillRect(0, 0, w, h);
    const grd = g.createLinearGradient(0, 0, 0, h); grd.addColorStop(0, 'rgba(255,170,80,.9)'); grd.addColorStop(1, 'rgba(255,90,54,.25)');
    g.beginPath(); g.moveTo(0, h);
    for (let x = 0; x <= w; x++) { const i = Math.min(route.N, Math.floor(x / w * route.N)); g.lineTo(x, h - 4 - (route.elev[i] - route.min) / span * (h - 10)); }
    g.lineTo(w, h); g.closePath(); g.fillStyle = grd; g.fill();
    profileCache = c;
  }

  function drawTree(X, Y, s, kind, color) {
    const h = s * kind.size;
    if (h < 3) return;
    ctx.fillStyle = '#5b4030';
    ctx.fillRect(X - s * 0.15, Y - h * 0.3, s * 0.3, h * 0.3);
    ctx.fillStyle = color;
    if (kind.pine) {
      ctx.beginPath(); ctx.moveTo(X, Y - h); ctx.lineTo(X - h * 0.28, Y - h * 0.22); ctx.lineTo(X + h * 0.28, Y - h * 0.22); ctx.closePath(); ctx.fill();
    } else {
      ctx.beginPath(); ctx.arc(X, Y - h * 0.62, h * 0.36, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.beginPath(); ctx.arc(X - h * 0.1, Y - h * 0.72, h * 0.16, 0, Math.PI * 2); ctx.fill();
    }
  }

  // Strip between two lateral offsets (metres from the road centre) across one segment.
  function strip(p, a, b, color) {
    ctx.fillStyle = color; ctx.beginPath();
    ctx.moveTo(p.X1 + p.s1 * a, p.Y1); ctx.lineTo(p.X2 + p.s2 * a, p.Y2);
    ctx.lineTo(p.X2 + p.s2 * b, p.Y2); ctx.lineTo(p.X1 + p.s1 * b, p.Y1); ctx.closePath(); ctx.fill();
  }
  // Vertical face standing at lateral offset `o`, `h` metres tall (rock walls).
  function wall(p, o, h, color) {
    ctx.fillStyle = color; ctx.beginPath();
    ctx.moveTo(p.X1 + p.s1 * o, p.Y1); ctx.lineTo(p.X2 + p.s2 * o, p.Y2);
    ctx.lineTo(p.X2 + p.s2 * o, p.Y2 - p.s2 * h); ctx.lineTo(p.X1 + p.s1 * o, p.Y1 - p.s1 * h); ctx.closePath(); ctx.fill();
  }
  function post(X, Y, s, h, w, color, cap) {
    if (s * h < 2) return;
    ctx.fillStyle = color; ctx.fillRect(X - s * w / 2, Y - s * h, Math.max(1, s * w), s * h);
    if (cap) { ctx.fillStyle = cap; ctx.fillRect(X - s * w / 2, Y - s * h, Math.max(1, s * w), s * h * 0.18); }
  }

  function drawGround(p, th, alt) {
    const R = ROAD_W * 1.12, FAR = 3000;
    if (th.kind === 'lake') {
      strip(p, -R - 6, -R, alt ? '#e4d3a1' : '#dccb97');               // sandy beach
      strip(p, -FAR, -R - 6, alt ? '#3f86c6' : '#4a90cf');             // the lake
      if (hash(p.k + 0.3) < 0.15) strip(p, -R - 22, -R - 21, 'rgba(255,255,255,.5)');   // ripples
    } else if (th.kind === 'valley') {
      for (const side of [-1, 1]) {
        const f = Math.floor((p.i + (side > 0 ? 17 : 0)) / 28);
        const col = th.fields[Math.floor(hash(f * 3.7 + side) * th.fields.length)];
        const a = side * (R + 3), b = side * FAR;
        strip(p, Math.min(a, b), Math.max(a, b), col[alt]);
      }
    } else if (th.kind === 'alpine') {
      strip(p, -FAR, -R - 3, alt ? '#4b6b47' : '#476543');
      if (hash(p.k + 0.6) < 0.25) { const o = -R - 6 - hash(p.k + 0.7) * 20; strip(p, o - 3, o, '#f4f7fa'); }   // snow patches
    }
  }

  function drawProps(p, th, facing) {
    const h1 = hash(p.k), h2 = hash(p.k + 0.5), h3 = hash(p.k + 0.25), R = ROAD_W * 1.12;
    const treeColor = th.trees[Math.floor(hash(p.k + 0.9) * th.trees.length)];
    if (th.kind === 'lake') {
      if (h1 < 0.3) drawTree(p.X2 + p.s2 * (R + 3 + h3 * 16), p.Y2, p.s2, { size: 5 + h2 * 6 }, treeColor);
      if (h1 > 0.985) {                                               // a sailboat out on the lake
        const X = p.X2 - p.s2 * (R + 40 + h3 * 60), Y = p.Y2, s2 = p.s2;
        if (s2 * 6 > 3) {
          ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(X, Y - s2 * 7); ctx.lineTo(X, Y - s2 * 1.2); ctx.lineTo(X + s2 * 3.2, Y - s2 * 1.2); ctx.closePath(); ctx.fill();
          ctx.fillStyle = '#8b5a2b'; ctx.fillRect(X - s2 * 2, Y - s2 * 1.1, s2 * 5.5, s2 * 0.9);
        }
      }
    } else if (th.kind === 'valley') {
      if (p.i % 2 === 0) for (const side of [-1, 1]) post(p.X2 + side * p.s2 * (R + 1.8), p.Y2, p.s2, 1.1, 0.14, '#7a5532');
      if (h1 < 0.08) drawTree(p.X2 + (h2 < 0.5 ? -1 : 1) * p.s2 * (R + 4 + h3 * 10), p.Y2, p.s2, { size: 6 + h2 * 5 }, treeColor);
      if (h1 > 0.9) {                                                 // hay bales in the fields
        const side = h2 < 0.5 ? -1 : 1, X = p.X2 + side * p.s2 * (R + 8 + h3 * 25), s2 = p.s2;
        if (s2 > 2) { ctx.fillStyle = '#d8b25a'; ctx.beginPath(); ctx.ellipse(X, p.Y2 - s2 * 0.7, s2 * 0.9, s2 * 0.7, 0, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = '#b48a3a'; ctx.lineWidth = Math.max(1, s2 * 0.08); ctx.beginPath(); ctx.ellipse(X, p.Y2 - s2 * 0.7, s2 * 0.5, s2 * 0.4, 0, 0, Math.PI * 2); ctx.stroke(); }
      }
    } else if (th.kind === 'alpine') {
      if (facing) {
        const alt = Math.floor(p.i / 3) % 2, h = 8 + 4 * Math.sin(p.i * 0.05);
        wall(p, R + 3.5, h, alt ? '#7b7e84' : '#72757b');            // rock face
          ctx.fillStyle = '#eef3f8'; ctx.beginPath();                   // snow on top of the rock
        ctx.moveTo(p.X1 + p.s1 * (R + 3.5), p.Y1 - p.s1 * h); ctx.lineTo(p.X2 + p.s2 * (R + 3.5), p.Y2 - p.s2 * h);
        ctx.lineTo(p.X2 + p.s2 * (R + 3.5), p.Y2 - p.s2 * (h - 1.6)); ctx.lineTo(p.X1 + p.s1 * (R + 3.5), p.Y1 - p.s1 * (h - 1.6)); ctx.closePath(); ctx.fill();
      }
      if (p.i % 2 === 0) post(p.X2 - p.s2 * (R + 0.6), p.Y2, p.s2, 0.9, 0.12, '#f2f2f2', '#d32f2f');   // guard rail posts
      if (h1 < 0.3) drawTree(p.X2 - p.s2 * (R + 4 + h3 * 18), p.Y2, p.s2, { size: 6 + h2 * 7, pine: true }, treeColor);
    }
  }

  function drawRider(r, X, Y, u) {
    if (u < 2) return;
    const skin = '#e3b48f', shorts = '#1d1f24';
    ctx.save(); ctx.translate(X, Y);
    ctx.fillStyle = 'rgba(0,0,0,.25)'; ctx.beginPath(); ctx.ellipse(0, 0, 0.38 * u, 0.07 * u, 0, 0, Math.PI * 2); ctx.fill();
    ctx.lineCap = 'round';
    // rear wheel, seen edge-on
    ctx.strokeStyle = '#111'; ctx.lineWidth = Math.max(1, 0.06 * u);
    ctx.beginPath(); ctx.ellipse(0, -0.34 * u, 0.045 * u, 0.33 * u, 0, 0, Math.PI * 2); ctx.stroke();
    // legs pedalling
    const sp = Math.sin(r.phase), hipY = -0.95 * u;
    for (const side of [-1, 1]) {
      const footY = -0.34 * u + side * sp * 0.17 * u, footX = side * 0.12 * u;
      const kneeX = side * 0.15 * u, kneeY = hipY + (footY - hipY) * 0.42 - 0.05 * u;
      ctx.strokeStyle = shorts; ctx.lineWidth = 0.13 * u;
      ctx.beginPath(); ctx.moveTo(side * 0.09 * u, hipY); ctx.lineTo(kneeX, kneeY); ctx.stroke();
      ctx.strokeStyle = skin; ctx.lineWidth = 0.09 * u;
      ctx.beginPath(); ctx.moveTo(kneeX, kneeY); ctx.lineTo(footX, footY); ctx.stroke();
      ctx.fillStyle = '#f2f2f2'; ctx.fillRect(footX - 0.05 * u, footY - 0.02 * u, 0.1 * u, 0.06 * u);
    }
    // shorts, jersey, arms, helmet
    ctx.fillStyle = shorts; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(-0.18 * u, -1.07 * u, 0.36 * u, 0.2 * u, 0.06 * u) : ctx.rect(-0.18 * u, -1.07 * u, 0.36 * u, 0.2 * u); ctx.fill();
    ctx.fillStyle = r.color;
    ctx.beginPath(); ctx.moveTo(-0.19 * u, -1.03 * u); ctx.lineTo(-0.25 * u, -1.43 * u); ctx.quadraticCurveTo(0, -1.5 * u, 0.25 * u, -1.43 * u); ctx.lineTo(0.19 * u, -1.03 * u); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.22)'; ctx.fillRect(-0.21 * u, -1.24 * u, 0.42 * u, 0.05 * u);
    ctx.strokeStyle = r.color; ctx.lineWidth = 0.08 * u;
    for (const side of [-1, 1]) { ctx.beginPath(); ctx.moveTo(side * 0.23 * u, -1.4 * u); ctx.lineTo(side * 0.29 * u, -1.1 * u); ctx.stroke(); }
    ctx.strokeStyle = '#222'; ctx.lineWidth = Math.max(1, 0.035 * u);
    ctx.beginPath(); ctx.moveTo(-0.32 * u, -1.08 * u); ctx.lineTo(0.32 * u, -1.08 * u); ctx.stroke();
    ctx.fillStyle = skin; ctx.fillRect(-0.05 * u, -1.52 * u, 0.1 * u, 0.06 * u);
    ctx.fillStyle = r.helmet; ctx.beginPath(); ctx.ellipse(0, -1.6 * u, 0.12 * u, 0.12 * u, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = r.color; ctx.fillRect(-0.12 * u, -1.6 * u, 0.24 * u, 0.025 * u);
    ctx.restore();
    if (!r.isYou && u > 9) {
      const fs = clamp(u * 0.17, 10, 18);
      ctx.font = `600 ${fs}px system-ui, sans-serif`; ctx.textAlign = 'center';
      const tw = ctx.measureText(r.name).width + fs * 0.8, ty = Y - 1.95 * u;
      ctx.fillStyle = 'rgba(0,0,0,.5)'; ctx.fillRect(X - tw / 2, ty - fs, tw, fs * 1.35);
      ctx.fillStyle = '#fff'; ctx.fillText(r.name, X, ty);
    }
  }

  function render() {
    resize();
    if (!W || !H) return;
    const th = route.theme, hz = Math.round(H * 0.42), F = (W / 2) / Math.tan(FOV / 2);
    if (!bgCache) buildBackground();
    // background (tiles horizontally)
    const bw = bgCache.width, off = ((bgOff % bw) + bw) % bw;
    ctx.drawImage(bgCache, -off, 0); ctx.drawImage(bgCache, bw - off, 0);
    ctx.fillStyle = th.grass[0]; ctx.fillRect(0, hz, W, H - hz);

    const camZ = you.z - CAM_BACK, camSeg = Math.floor(camZ / SEG), frac = camZ / SEG - camSeg;
    const camY = elevAt(you.z) + CAM_H, camX = you.lane * 0.8;
    const P = new Array(DRAW);
    let x = 0, dx = -route.curve[segIndex(camZ)] * frac;
    for (let n = 0; n < DRAW; n++) {
      const i = camSeg + n, k = ((i % route.N) + route.N) % route.N;
      const z1 = Math.max(i * SEG - camZ, 0.6), z2 = Math.max((i + 1) * SEG - camZ, 0.7);
      const s1 = F / z1, s2 = F / z2;
      P[n] = { k, i, s1, s2,
        X1: W / 2 + s1 * (x - camX), Y1: hz + s1 * (camY - route.elev[k]),
        X2: W / 2 + s2 * (x + dx - camX), Y2: hz + s2 * (camY - route.elev[k + 1]), x1: x, x2: x + dx };
      x += dx; dx += route.curve[k];
    }
    // bucket riders by segment so everything is drawn far-to-near
    const buckets = new Map();
    for (const r of riders) {
      if (!r.isYou && r.z < you.z - 1.5) continue;   // riders behind you would block the camera
      const n = Math.floor(r.z / SEG) - camSeg;
      if (n < 0 || n >= DRAW) continue;
      if (!buckets.has(n)) buckets.set(n, []);
      buckets.get(n).push(r);
    }
    const quad = (x1, y1, w1, x2, y2, w2, color) => {
      ctx.fillStyle = color; ctx.beginPath();
      ctx.moveTo(x1 - w1, y1); ctx.lineTo(x2 - w2, y2); ctx.lineTo(x2 + w2, y2); ctx.lineTo(x1 + w1, y1); ctx.closePath(); ctx.fill();
    };
    for (let n = DRAW - 1; n >= 0; n--) {
      const p = P[n], alt = Math.floor(p.i / 3) % 2;
      const facing = p.Y2 < p.Y1 + 0.01 || n === 0;    // segment faces the camera
      if (facing) {
        ctx.fillStyle = th.grass[alt]; ctx.fillRect(0, Math.min(p.Y2, p.Y1), W, Math.abs(p.Y1 - p.Y2) + 1);
        drawGround(p, th, alt);
        const w1 = p.s1 * ROAD_W, w2 = p.s2 * ROAD_W;
        quad(p.X1, p.Y1, w1 * 1.12, p.X2, p.Y2, w2 * 1.12, th.rumble[alt]);
        quad(p.X1, p.Y1, w1, p.X2, p.Y2, w2, th.road[alt]);
        if (alt && w2 > 1) quad(p.X1, p.Y1, w1 * 0.025, p.X2, p.Y2, w2 * 0.025, '#e9e9e9');
      }
      drawProps(p, th, facing);
      const list = buckets.get(n);
      if (list) {
        list.sort((a, b) => b.z - a.z);
        for (const r of list) {
          const t = clamp(r.z / SEG - (camSeg + n), 0, 1);
          const s = p.s1 + (p.s2 - p.s1) * t;
          const X = p.X1 + (p.X2 - p.X1) * t + s * (r.lane - 0) , Y = p.Y1 + (p.Y2 - p.Y1) * t;
          drawRider(r, X, Y, s);
        }
      }
    }
  }

  /* ---------- HUD (DOM overlays) ---------- */
  let hudT = 0, roadTgt = null, lastSaid = 0, lastSaidTgt = null;
  // Free Ride only: suggest a resistance from the gradient (flat = 8, plus the difficulty offset).
  function computeRoadTarget() {
    if (!ride || ride.segs.length) return null;
    const g = (gradeAt(you.z) + gradeAt(you.z + 25)) / 2;
    return clamp(Math.round(8 + (+$('offset').value || 0) + g * 1.6), 1, 32);
  }
  function updateHud() {
    const g = gradeAt(you.z), lap = Math.floor(you.z / route.length) + 1;
    $('wPow').textContent = Math.round(live.power);
    $('wCad').textContent = Math.round(live.cadence);
    $('wHr').textContent = live.hr || '–';
    $('wSpd').textContent = (you.v * 3.6).toFixed(1);
    $('wDist').textContent = (you.z / 1000).toFixed(2);
    $('wGrade').textContent = (g >= 0 ? '+' : '') + g.toFixed(1) + '%';
    $('wGrade').style.color = g > 4 ? '#ff7b54' : g > 1.5 ? '#ffc15e' : g < -1.5 ? '#6fd3ff' : '#fff';
    $('wDraft').style.visibility = you.draft && you.v > 2 ? 'visible' : 'hidden';
    // One source of resistance advice: a training program if one is running, otherwise the road.
    const ahead = gradeAt(you.z + 60);
    roadTgt = computeRoadTarget();
    let hint = '';
    if (roadTgt !== null) {
      if (g > 2) hint = `Climb (${g.toFixed(0)}%): set resistance to ${roadTgt} ↑`;
      else if (g < -2) hint = `Descent: ease off to ${roadTgt} ↓`;
      else if (ahead > 3) hint = `Climb ahead (${ahead.toFixed(0)}%)`;
      if (lastSaidTgt === null) lastSaidTgt = roadTgt;
      if (Math.abs(roadTgt - lastSaidTgt) >= 3 && performance.now() - lastSaid > 15000) {
        lastSaid = performance.now(); lastSaidTgt = roadTgt;
        say(`${roadTgt > 8 + (+$('offset').value || 0) ? 'Climb' : 'Easier road'}. Resistance ${roadTgt}.`);
      }
    }
    $('wHint').textContent = hint;
    $('wHint').style.display = $('wHint').textContent ? '' : 'none';
    const seg = currentSeg();
    $('wInt').innerHTML = seg
      ? `<b>${seg.name}</b> <span class="big">${fmt(seg.end - ride.t)}</span><br>Resistance <b>${seg.res}</b> · Cadence <b>${seg.cad[0]}–${seg.cad[1]}</b>`
      : `<b>${route.name}</b><br>Lap ${lap} · ${(route.length / 1000).toFixed(1)} km per lap`;
    // leaderboard
    const kgYou = you.kg;
    const rows = riders.slice().sort((a, b) => b.z - a.z).map(r => {
      const gapS = (r.z - you.z) / Math.max(you.v, 3);
      const gap = r.isYou ? '' : (gapS >= 0 ? '+' : '−') + fmt(Math.abs(gapS));
      const wkg = ((r.isYou ? live.power : r.power) / (r.isYou ? kgYou : r.kg)).toFixed(1);
      return `<div class="row${r.isYou ? ' me' : ''}"><i style="background:${r.color}"></i><span>${r.name}</span><em>${gap}</em><small>${wkg} W/kg</small></div>`;
    });
    $('wBoard').innerHTML = rows.join('');
    // elevation profile with rider dots
    const pc = $('wProfile'), w = pc.clientWidth, h = pc.clientHeight;
    if (pc.width !== w || pc.height !== h) { pc.width = w; pc.height = h; profileCache = null; }
    if (!w || !h) return;
    if (!profileCache || profileCache.width !== w) buildProfile(w, h);
    const g2 = pc.getContext('2d'); g2.clearRect(0, 0, w, h); g2.drawImage(profileCache, 0, 0);
    const span = Math.max(20, route.max - route.min);
    for (const r of riders.slice().reverse()) {
      const pos = ((r.z % route.length) + route.length) % route.length, px = pos / route.length * w;
      const py = h - 4 - (elevAt(r.z) - route.min) / span * (h - 10);
      g2.fillStyle = r.color; g2.strokeStyle = '#000'; g2.lineWidth = 1;
      g2.beginPath(); g2.arc(px, py, r.isYou ? 6 : 4, 0, Math.PI * 2); g2.fill(); g2.stroke();
    }
  }

  /* ---------- Loop & public API ---------- */
  let last = 0, running = false;
  function frame(now) {
    if (!running) return;
    const dt = Math.min(0.1, (now - last) / 1000 || 0); last = now;
    if (ride && !ride.paused) step(dt);
    render();
    if (now - hudT > 400) { hudT = now; updateHud(); }
    requestAnimationFrame(frame);
  }

  function loadRoute(id) {
    routeDef = BUILTIN.find(r => r.id === id);
    if (!routeDef) routeDef = BUILTIN[0];
    route = compile(routeDef);
    bgCache = null; profileCache = null;
    localStorage.setItem('echelon.route', routeDef.id);
  }

  return {
    init() {
      canvas = $('worldCanvas'); ctx = canvas.getContext('2d');
      loadRoute(localStorage.getItem('echelon.route') || 'lake');
      makeRiders();
      this.fillRouteSelect();
      addEventListener('resize', () => { bgCache = null; });
    },
    fillRouteSelect() {
      const sel = $('routeSel');
      sel.innerHTML = BUILTIN.map(r => `<option value="${r.id}" title="${r.desc}">🗺 ${r.name}</option>`).join("");
      sel.value = routeDef.id;
    },
    selectRoute(id) {
      const v = you ? you.v : 0;
      loadRoute(id); makeRiders();
      for (const r of riders) r.v = v;          // switching mid-ride: keep rolling at the same speed
      this.fillRouteSelect();
    },
    reset() { makeRiders(); refPower = Math.max(20, live.power || 40); simT = 0; lastSaidTgt = null; roadTgt = null; },
    roadTarget() { return running && ride && !ride.segs.length ? roadTgt : null; },
    show(on) {
      $('worldWrap').style.display = on ? '' : 'none';
      if (on && !running) { running = true; last = performance.now(); requestAnimationFrame(frame); }
      if (!on) running = false;
    },
    get visible() { return running; },
    speedKmh() { return you.v * 3.6; },
    _jump(m) { for (const r of riders) r.z += m; },   // testing aid
    setKg(kg) { localStorage.setItem('echelon.kg', kg); if (you) you.kg = riderKg(); },
  };
})();
