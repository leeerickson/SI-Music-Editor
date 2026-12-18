/* SI Music Editor: the little moving pictures on the Sound tab's controls. Each one draws what its slider does to the
 * music, follows the slider, and moves with the song while it plays. The Sound tab's spectrum loop calls frame(), so
 * nothing runs while another tab is open. With the system's "reduce motion" on, they only move with the slider. */
(function () {
  'use strict';
  const TAU = Math.PI * 2, still = matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v)), mix = (a, b, r) => a + (b - a) * r;
  const rnd = i => { const s = Math.sin(i * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s); };   // the same "random" every frame
  const line = (g, W, f, step = 3) => { g.beginPath(); for (let x = 0; x <= W + step; x += step) x ? g.lineTo(x, f(x)) : g.moveTo(x, f(x)); };
  const dot = (g, x, y, r) => { g.beginPath(); g.arc(x, y, Math.max(0, r), 0, TAU); g.fill(); };
  const star = (g, x, y, r) => { g.beginPath(); g.moveTo(x, y - r); g.quadraticCurveTo(x, y, x + r, y); g.quadraticCurveTo(x, y, x, y + r); g.quadraticCurveTo(x, y, x - r, y); g.quadraticCurveTo(x, y, x, y - r); g.fill(); };
  const bar = (g, x, w, y0, y1) => { g.beginPath(); g.roundRect(x, Math.min(y0, y1), w, Math.max(1.5, Math.abs(y1 - y0)), Math.min(2, w / 2)); g.fill(); };
  const dashed = (g, W, y) => { g.save(); g.setLineDash([4, 4]); g.lineWidth = 1; g.globalAlpha = 0.7; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); g.restore(); };

  // e: t (seconds), bass, mid, high, level (0 to 1, live or a slow idle pulse). r: the slider, 0 to 1. g starts in the module's colour.
  function spread(g, W, H, r, e) {   // Width: left and right move apart
    const c = W / 2, half = mix(5, W / 2 - 12, r), y = H / 2;
    for (let k = 3; k >= 1; k--) { g.globalAlpha = 0.16 * (4 - k); g.lineWidth = 2; const q = half * k / 3 * (1 + 0.05 * Math.sin(e.t * 3 - k));
      g.beginPath(); g.ellipse(c, y, q, H * 0.36, 0, 0, TAU); g.stroke(); }
    g.globalAlpha = 1; for (const s of [-1, 1]) dot(g, c + s * half, y, 4 + 4 * e.mid);
    g.fillStyle = '#fff'; dot(g, c, y, 2);
  }
  function filter(g, W, H, r, e, high) {   // Low cut / High cut: what's past the edge fades away
    const n = Math.max(12, Math.round(W / 8)), cut = mix(0.08, 0.92, r), w = W / n;
    const pass = p => { const d = (high ? cut - p : p - cut) / 0.09; return 1 / (1 + Math.exp(-d * 2.2)); };
    for (let i = 0; i < n; i++) { const p = (i + 0.5) / n, k = pass(p), h = (0.3 + 0.35 * rnd(i) + 0.25 * Math.sin(e.t * (2 + rnd(i + 9) * 3) + i)) * (0.6 + 0.5 * e.level);
      g.globalAlpha = 0.12 + 0.6 * k; bar(g, i * w + 1, w - 2, H, H - Math.max(2, h * H * 0.85 * (0.15 + 0.85 * k))); }
    g.globalAlpha = 1; g.lineWidth = 2; line(g, W, x => H - 3 - (H - 9) * pass(x / W)); g.stroke();
  }
  const ART = {
    // a speaker cone that punches harder
    'fixer.sub_amt'(g, W, H, r, e) {
      const c = W / 2, y = H / 2, kick = e.bass * (0.25 + r);
      for (let k = 0; k < 4; k++) { const q = (e.t * 0.8 + k / 4) % 1; g.globalAlpha = (1 - q) * (0.1 + 0.75 * r); g.lineWidth = 1 + 3 * r; g.beginPath(); g.ellipse(c, y, 14 + q * W * 0.42, 8 + q * H * 0.6, 0, 0, TAU); g.stroke(); }
      g.globalAlpha = 0.35; dot(g, c, y, 12 + 9 * r + 5 * kick); g.globalAlpha = 1; dot(g, c, y, 6 + 6 * r + 4 * kick); g.fillStyle = '#0A0D14'; dot(g, c, y, 2.5 + 2 * r);
    },
    // sparkles floating up
    'fixer.air_amt'(g, W, H, r, e) {
      const n = Math.round(4 + 26 * r);
      for (let i = 0; i < n; i++) { const q = (rnd(i) + e.t * (0.12 + 0.2 * rnd(i + 50))) % 1, x = rnd(i + 20) * W + Math.sin(e.t + i) * 5, tw = 0.5 + 0.5 * Math.sin(e.t * 5 + i * 2);
        g.globalAlpha = Math.sin(q * Math.PI) * (0.35 + 0.65 * tw); g.fillStyle = i % 3 ? e.col : '#fff'; star(g, x, H - q * H, (2 + 3.5 * rnd(i + 70)) * (0.8 + 0.5 * r + 0.7 * e.high)); }
    },
    // loud and quiet bars pulled to the same height
    'fixer.glue'(g, W, H, r, e) {
      const n = Math.max(9, Math.round(W / 13)), w = W / n, top = mix(H * 0.95, H * 0.62, r);
      for (let i = 0; i < n; i++) { const raw = 0.15 + 0.8 * Math.abs(Math.sin(i * 1.9 + e.t * 1.6)) * (0.55 + 0.45 * rnd(i)), h = mix(raw, 0.56, r * 0.92) * H * (0.9 + 0.15 * e.level);
        g.globalAlpha = 0.45 + 0.5 * h / H; bar(g, i * w + 1.5, w - 3, H, H - h); }
      g.strokeStyle = '#fff'; dashed(g, W, H - top);
    },
    // a see-saw: warm on the left, bright on the right
    'fixer.tone'(g, W, H, r, e) {
      const k = (r - 0.5) * 2, n = Math.max(12, Math.round(W / 9)), w = W / n, gr = g.createLinearGradient(0, 0, W, 0); gr.addColorStop(0, '#F07B24'); gr.addColorStop(0.5, e.col); gr.addColorStop(1, '#BFEFFF');
      if (!e.off) g.fillStyle = gr;
      const at = p => 0.48 + k * (p - 0.5) * 0.75;
      for (let i = 0; i < n; i++) { const p = (i + 0.5) / n, h = at(p) * (0.72 + 0.28 * Math.sin(e.t * 2.4 + i * 1.3)) * (0.85 + 0.25 * e.level); g.globalAlpha = 0.3 + 0.5 * at(p); bar(g, i * w + 1, w - 2, H - 12, H - 12 - Math.max(0.04, h) * (H - 14)); }
      g.globalAlpha = 1; g.strokeStyle = e.off ? e.col : gr; g.lineWidth = 2; g.beginPath(); g.moveTo(2, H - 12 - at(0) * (H - 14)); g.lineTo(W - 2, H - 12 - at(1) * (H - 14)); g.stroke();
    },
    'fixer.width': spread, 'verb.width': spread,
    // level lights
    'fixer.output'(g, W, H, r, e) {
      const n = Math.max(12, Math.round(W / 9)), w = W / n, lit = clamp(r * (0.72 + 0.4 * e.level)) * n;
      for (let i = 0; i < n; i++) { const p = i / n, on = i < lit, h = mix(H * 0.22, H * 0.92, p); if (!e.off) g.fillStyle = p > 0.88 ? '#FF6B5E' : p > 0.7 ? '#F5D76E' : e.col;
        g.globalAlpha = on ? 0.95 : 0.14; bar(g, i * w + 1, w - 2, H, H - h); }
    },
    // a fuzzy line wiped clean from the left
    'fixer.clean'(g, W, H, r, e) {
      const edge = r * W, f = Math.floor(e.t * 14), y = x => H / 2 + Math.sin(x / W * TAU * 1.5 + e.t * 1.5) * H * 0.2;
      g.globalAlpha = 0.55; for (let i = 0; i < 70; i++) { const x = rnd(i + f) * W; if (x < edge) continue; g.fillRect(x, y(x) + (rnd(i * 3 + f) - 0.5) * H * 0.75, 1.6, 1.6); }
      g.globalAlpha = 1; g.lineWidth = 2; line(g, W, x => y(x) + (x > edge ? (rnd(Math.round(x) + f * 7) - 0.5) * 11 : 0), 2); g.stroke();
      if (r > 0.01 && r < 0.995) { g.fillStyle = '#fff'; g.globalAlpha = 0.85; g.fillRect(edge - 1, 3, 2, H - 6); g.globalAlpha = 0.14; g.fillRect(Math.max(0, edge - 16), 3, 16, H - 6); }
    },
    // spikes rounded into a soft wave
    'fixer.smooth'(g, W, H, r, e) {
      const per = 26, amp = H * 0.4 * (0.8 + 0.3 * e.high), y = x => { const q = ((x + e.t * 22) / per % 1 + 1) % 1, saw = q < 0.5 ? q * 4 - 1 : 3 - q * 4, spike = Math.sign(saw) * Math.pow(Math.abs(saw), 1.7), sine = -Math.cos(q * TAU) * 0.55; return H / 2 - mix(spike, sine, r) * amp; };
      g.lineWidth = mix(1.5, 3.5, r); g.lineJoin = r > 0.4 ? 'round' : 'miter'; line(g, W, y, 1.5); g.stroke();
      g.globalAlpha = 0.18; g.lineTo(W, H); g.lineTo(0, H); g.fill();
    },
    // a wandering loudness line held to its target
    'fixer.level'(g, W, H, r, e) {
      const y0 = H * 0.5, y = x => y0 + (Math.sin(x / W * 9 + e.t * 1.3) * 0.6 + Math.sin(x / W * 17 - e.t * 0.9) * 0.4) * H * 0.42 * (1 - r * 0.92);
      g.globalAlpha = 0.16; line(g, W, y); g.lineTo(W, H); g.lineTo(0, H); g.fill(); g.globalAlpha = 1; g.lineWidth = 2; line(g, W, y); g.stroke();
      g.strokeStyle = '#fff'; dashed(g, W, y0); g.fillStyle = '#fff'; dot(g, W * 0.82, y(W * 0.82), 3.5);
    },
    // the target on a loudness scale, louder to the right
    'fixer.lvl_tgt'(g, W, H, r, e) {
      const x = mix(W * 0.88, W * 0.12, r), y = H / 2; g.globalAlpha = 0.3; for (let i = 0; i <= 18; i++) g.fillRect(W * (0.06 + 0.88 * i / 18), y - (i % 3 ? 4 : 9), 1.5, i % 3 ? 8 : 18);
      for (let k = 3; k >= 1; k--) { g.globalAlpha = 0.3 + 0.2 * (3 - k); g.lineWidth = 2; g.beginPath(); g.arc(x, y, k * 5.5 + Math.sin(e.t * 3) * 0.8, 0, TAU); g.stroke(); }
      g.globalAlpha = 1; g.fillStyle = '#fff'; dot(g, x, y, 2.5);
    },
    // the dry sound in the middle, the room filling in around it
    'verb.mix'(g, W, H, r, e) {
      const c = W / 2, y = H / 2, n = Math.round(6 + 44 * r);
      for (let i = 0; i < n; i++) { const a = rnd(i) * TAU + e.t * (0.15 + 0.3 * rnd(i + 5)), q = 0.3 + 0.7 * rnd(i + 31); g.globalAlpha = (0.15 + 0.6 * r) * (0.5 + 0.5 * Math.sin(e.t * 2 + i)); dot(g, c + Math.cos(a) * W * 0.46 * q, y + Math.sin(a) * H * 0.44 * q, 1.5 + 3 * rnd(i + 8) * (0.6 + r)); }
      g.globalAlpha = 1; g.fillStyle = '#fff'; dot(g, c, y, mix(8, 4, r) + 2.5 * e.level);
    },
    // a hit and how long it rings
    'verb.length'(g, W, H, r, e) {
      const n = Math.max(14, Math.round(W / 8)), w = W / n, tail = mix(0.05, 0.75, r), q = (e.t * 0.55) % 1.35;
      for (let i = 0; i < n; i++) { const p = i / n, h = Math.exp(-p / tail * 1.6), near = clamp(1 - Math.abs(q - p) * 7); g.globalAlpha = 0.25 + 0.45 * h + 0.3 * near; bar(g, i * w + 1, w - 2, H / 2 - h * H * 0.45 * (1 + 0.15 * near), H / 2 + h * H * 0.45 * (1 + 0.15 * near)); }
    },
    // the sound, a gap, then the echo
    'verb.predelay'(g, W, H, r, e) {
      const x0 = 14, x1 = mix(34, W - 30, r), y = H / 2, q = (e.t * 0.7) % 1, hit = clamp(1 - q * 4), back = clamp(1 - Math.abs(q - 0.55) * 5);
      g.globalAlpha = 0.5; g.save(); g.setLineDash([2, 5]); g.lineWidth = 1.5; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.restore();
      for (let k = 1; k <= 3; k++) { g.globalAlpha = (0.65 - 0.15 * k) * (0.5 + 0.5 * back); g.lineWidth = 2; g.beginPath(); g.arc(x1, y, k * 6 + back * 3, -1.1, 1.1); g.stroke(); }
      if (q < 0.55) { g.globalAlpha = 0.9; dot(g, mix(x0, x1, q / 0.55), y, 2.5); }
      g.globalAlpha = 1; dot(g, x1, y, 3 + 2 * back); g.fillStyle = '#fff'; dot(g, x0, y, 4 + 4 * hit);
    },
    'verb.lowcut'(g, W, H, r, e) { filter(g, W, H, r, e, false); }, 'verb.highcut'(g, W, H, r, e) { filter(g, W, H, r, e, true); },
    // the play bar's three, small and square
    'bar.click'(g, W, H, r, e) {   // a metronome, swinging on the song's beats
      const c = W / 2, b = H - 4, a = (e.swing || 0) * 0.55, L = H - 11, x = c + Math.sin(a) * L, y = b - 4 - Math.cos(a) * L * 0.86, hit = (e.hit || 0) * r;
      g.globalAlpha = 0.22; g.beginPath(); g.moveTo(c - 11, b); g.lineTo(c - 5, 5); g.lineTo(c + 5, 5); g.lineTo(c + 11, b); g.closePath(); g.fill(); g.globalAlpha = 0.8; g.lineWidth = 1.5; g.lineJoin = 'round'; g.stroke();
      for (let k = 1; k <= 2; k++) { g.globalAlpha = hit * (0.9 - 0.3 * k); for (const s of [-1, 1]) { g.beginPath(); g.arc(c, H / 2, 10 + k * 4, s > 0 ? -0.6 : Math.PI - 0.6, s > 0 ? 0.6 : Math.PI + 0.6); g.stroke(); } }
      g.globalAlpha = 1; if (!e.off) g.strokeStyle = g.fillStyle = e.one ? '#fff' : e.col; g.lineWidth = 2; g.lineCap = 'round'; g.beginPath(); g.moveTo(c, b - 4); g.lineTo(x, y); g.stroke(); dot(g, c + (x - c) * 0.62, b - 4 + (y - b + 4) * 0.62, 2.5 + 2 * hit);
    },
    'bar.speed'(g, W, H, r, e) {   // a record, turning as fast as the song
      const c = W / 2, y = H / 2, q = Math.min(W, H) / 2 - 2; e.mem.a = (e.mem.a || 0) + e.dt * (e.live ? 1 : 0) * 3.5 * (0.5 + r);
      const fast = Math.abs(r - 0.5) * 2; g.globalAlpha = 0.25 + 0.4 * fast; g.lineWidth = 1.5; g.beginPath(); g.arc(c, y, q + 0.5, 0, TAU); g.stroke();
      g.globalAlpha = 1; g.fillStyle = '#05070C'; dot(g, c, y, q - 1); g.globalAlpha = 0.35; g.lineWidth = 0.8; for (const k of [0.82, 0.66, 0.5]) { g.beginPath(); g.arc(c, y, q * k, 0, TAU); g.stroke(); }
      g.globalAlpha = 0.8; g.lineWidth = q * 0.42; g.strokeStyle = 'rgba(255,255,255,.28)'; for (const s of [0, Math.PI]) { g.beginPath(); g.arc(c, y, q * 0.68, e.mem.a + s, e.mem.a + s + 0.45); g.stroke(); }
      g.globalAlpha = 1; g.fillStyle = e.col; dot(g, c, y, q * 0.36); g.fillStyle = '#fff'; dot(g, c + Math.cos(e.mem.a) * q * 0.22, y + Math.sin(e.mem.a) * q * 0.22, 1.5);
    },
    'bar.music'(g, W, H, r, e) {   // an equaliser
      const v = [e.bass, (e.bass + e.mid) / 2, e.mid, (e.mid + e.high) / 2, e.high], w = (W - 4) / 5;
      for (let i = 0; i < 5; i++) { const h = clamp(0.12 + (e.live ? v[i] * 1.15 * (0.75 + 0.25 * Math.sin(e.t * (7 + i * 1.7) + i)) : 0.3 + 0.2 * Math.sin(i * 1.4)) * 1.1) * r; g.globalAlpha = 0.25; bar(g, 2 + i * w + 1, w - 2, H - 3, 3); g.globalAlpha = 1; bar(g, 2 + i * w + 1, w - 2, H - 3, H - 3 - Math.max(0.03, h) * (H - 6)); }
    },
  };

  let tiles = []; const clocks = {};   // each group of pictures ('sound', 'bar') has its own loop and clock
  const has = name => name in ART;
  /** A picture for the control `name`; returns { set(r), jump(r), spark(r) } with r from 0 to 1. */
  function add(canvas, name) {
    const t = { canvas, draw: ART[name], group: name.startsWith('bar.') ? 'bar' : 'sound', to: 0, r: null, sparks: [], mem: {} }; tiles.push(t);
    return { set: r => { t.to = r; if (t.r === null) t.r = r; },
      /** stars off the slider's cap while it's dragged */
      spark: r => { if (still.matches) return; for (let k = 0; k < 3; k++) t.sparks.push({ p: r, dx: 0, dy: 0, vx: (Math.random() - 0.5) * 70, vy: -30 - Math.random() * 60, life: 0, max: 0.4 + Math.random() * 0.4, r: 2.5 + Math.random() * 3 }); if (t.sparks.length > 60) t.sparks.splice(0, t.sparks.length - 60); } };
  }
  const clear = group => { tiles = tiles.filter(t => t.group !== group); };
  /** One frame for every picture of a group in view. live: { bass, mid, high, level } from the music, or null while it's stopped. */
  function frame(ms, live, group = 'sound') {
    const ck = clocks[group] || (clocks[group] = { time: 0, last: 0 });
    const dt = Math.max(0, Math.min(0.1, (ms - (ck.last || ms)) / 1000)); ck.last = ms; if (!still.matches) ck.time += dt * (live ? 1 : 0.45);
    const time = ck.time;
    const beat = still.matches ? 0.3 : 0.25 + 0.15 * Math.sin(time * 2.6), idle = { bass: beat, mid: beat, high: beat, level: beat };
    const d = Math.min(2, devicePixelRatio || 1), cols = new Map();
    for (const t of tiles) {
      if (t.group !== group) continue;
      const c = t.canvas, W = c.clientWidth, H = c.clientHeight; if (!W || !H || t.r === null) continue;
      const box = c.getBoundingClientRect(); if (box.bottom < 0 || box.top > innerHeight) continue;
      if (c.width !== Math.round(W * d) || c.height !== Math.round(H * d)) { c.width = Math.round(W * d); c.height = Math.round(H * d); }
      const card = c.closest('.fx-card, .bar-ctl'), off = card.classList.contains('off');
      if (!cols.has(card)) cols.set(card, off ? '#5d6785' : getComputedStyle(card).getPropertyValue('--mod').trim() || '#8F89FF');
      const col = cols.get(card); t.r = still.matches || Math.abs(t.to - t.r) < 0.001 ? t.to : t.r + (t.to - t.r) * Math.min(1, dt * 11);
      if (off) { if (t.offAt === undefined) t.offAt = time; } else t.offAt = undefined;   // switched off: grey, and it stops
      const g = c.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H);
      g.save(); g.fillStyle = g.strokeStyle = col; t.draw(g, W, H, t.r, { t: off ? t.offAt : time, dt: still.matches ? 0 : dt, mem: t.mem, col, off, ...(live && !off ? { ...live, live: true, ...(still.matches ? { swing: 0, hit: 0 } : {}) } : idle) }); g.restore();
      if (t.sparks.length) { g.save(); g.globalCompositeOperation = 'lighter';
        t.sparks = t.sparks.filter(p => (p.life += dt) < p.max);
        for (const p of t.sparks) { p.dx += p.vx * dt; p.dy += p.vy * dt; const f = 1 - p.life / p.max; g.globalAlpha = f; g.fillStyle = p.r > 4 ? '#fff' : col; star(g, 8 + (W - 16) * p.p + p.dx, H + p.dy, p.r * (0.5 + f) * 1.4); }
        g.restore(); }
    }
  }
  window.FxArt = { has, add, clear, frame };
})();
