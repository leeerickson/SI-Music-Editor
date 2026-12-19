/* SI Studio motion kit 1.0, shared by every studio app (Streaming Idiot); goes with si-studio.css.
 * The same file is kept in each app; change it in one, copy it to all (master copy: project files studio-tools/unify/kit).
 *
 *   SIMotion.pop(el)            a quick pop on a value that just changed
 *   SIMotion.flash(el)          a glow that fades, for "it landed" (an edit, a cue)
 *   SIMotion.watchPages(sel)    elements matching sel slide in each time they are shown (their hidden attribute goes)
 *   SIMotion.watchValues(sel)   elements matching sel pop when their text changes (at most every 120 ms each)
 *   SIMotion.fader(input)       fills a range input up to its value (with class si-fader), also when code sets .value
 *   SIMotion.faders(scope)      the same for every horizontal range input in scope, now and added later
 *                               (skips vertical ones and any with class no-fader)
 *   SIMotion.calm(on)           stops the looping glows (show mode)
 *   SIMotion.stepBar(here, opts) the studio step bar: Music, Dance, Practise, Show. here = 'music'|'dance'|'practise'|'show';
 *                               opts[step] = { text, label, run }: a click on a step shows a small card saying what that step
 *                               is from this app, with a button (label) that runs run(). Returns the element to place.
 *   SIMotion.playhead()         the Music Editor's playhead for a canvas: sparkles while playing, a magnifier while held
 */
(function (root) {
  'use strict';
  const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  function replay(el, cls) {
    if (!el || reduced()) return;
    el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls);
    el.addEventListener('animationend', () => el.classList.remove(cls), { once: true });
  }
  const pop = el => replay(el, 'si-pop'), flash = el => replay(el, 'si-flash');

  function watchPages(sel, scope) {
    const mo = new MutationObserver(ms => { for (const m of ms) { const t = m.target; if (t.nodeType === 1 && !t.hidden && t.matches(sel)) replay(t, 'si-in'); } });
    mo.observe(scope || document.body, { attributes: true, attributeFilter: ['hidden'], subtree: true });
    return mo;
  }
  function watchValues(sel, scope) {
    const last = new WeakMap();
    const mo = new MutationObserver(ms => {
      const now = Date.now();
      for (const m of ms) {
        const el = m.target.nodeType === 1 ? m.target.closest(sel) : m.target.parentElement && m.target.parentElement.closest(sel);
        if (!el || now - (last.get(el) || 0) < 120) continue;
        last.set(el, now); pop(el);
      }
    });
    mo.observe(scope || document.body, { characterData: true, childList: true, subtree: true });
    return mo;
  }
  const VALUE = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  function fader(input) {
    if (input._siFader) return input._siFader;
    const set = () => { const lo = input.min === '' ? 0 : +input.min, hi = input.max === '' ? 100 : +input.max, v = +VALUE.get.call(input); input.style.setProperty('--fill', Math.max(0, Math.min(100, (v - lo) / ((hi - lo) || 1) * 100)).toFixed(1) + '%'); };
    // code that sets input.value (presets, undo, loading settings) moves the fill too
    Object.defineProperty(input, 'value', { configurable: true, get() { return VALUE.get.call(this); }, set(v) { VALUE.set.call(this, v); set(); } });
    input.classList.add('si-fader'); input.addEventListener('input', set); input.addEventListener('change', set); set();
    input._siFader = set;
    return set;
  }
  function faders(scope) {
    const want = el => el.matches('input[type=range]:not(.no-fader)') && !String(getComputedStyle(el).writingMode).startsWith('vertical');
    const add = n => { if (n.nodeType !== 1) return; if (want(n)) fader(n); n.querySelectorAll && n.querySelectorAll('input[type=range]').forEach(i => want(i) && fader(i)); };
    add(scope || document.body);
    const mo = new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(add)));
    mo.observe(scope || document.body, { childList: true, subtree: true });
    return mo;
  }
  /** The Music Editor's playhead, for any canvas waveform. const ph = SIMotion.playhead(); then each frame, after the
   *  waveform and playhead are drawn:
   *    ph.sparkles(g, { x, top, h, d, playing, color, beat, one, maxSparks, glow })   stars fly off the playhead while it plays;
   *        beat (a number that changes on each beat) adds a little burst, one (true on count 1) a big one. glow: false skips the soft glow (cheaper, for phones).
   *    ph.loupe(canvas, { x, top, h, show, label, zoom })   while show (the playhead is held) a bevelled square glass floats
   *        on the playhead and shows what is under it, twice as close both ways. x, top, h are CSS pixels in the canvas (top/h:
   *        the waveform band); lift: n puts the glass n pixels above the canvas (below if no room), for touch. It magnifies the canvas itself, so it works on any waveform, even a thin one. Call it after
   *        each draw; show false hides it.
   *    ph.hold(el, cb)   cb(true) when the pointer presses on el, cb(false) on release; returns () => held.
   *  ph.busy() is true while stars are still flying, so a canvas that only redraws when something changes keeps going.
   *  Reduced motion: no stars; the glass still shows (it's a tool, not decoration). */
  function playhead() {
    let sparks = [], lastT = 0, lastBeat = null, glass = null;
    function sparkles(g, o) {
      const d = o.d || 1, nowMs = performance.now(), dt = Math.min(0.05, (nowMs - (lastT || nowMs)) / 1000); lastT = nowMs;
      if (!o.playing || reduced()) { sparks = []; lastBeat = null; return; }
      const col = o.color || '#A9A4FF', x = o.x, max = o.maxSparks || 300, glow = o.glow !== false;
      const emit = (k, burst) => { for (let q = 0; q < k; q++) { const a = Math.random() * Math.PI * 2, v = (burst ? 60 + Math.random() * 140 : 15 + Math.random() * 50) * d;
        sparks.push({ x, y: o.top + Math.random() * o.h, vx: Math.cos(a) * v - (burst ? 0 : 25 * d), vy: Math.sin(a) * v - 20 * d, life: 0, max: 0.5 + Math.random() * (burst ? 0.9 : 0.6), r: (1.5 + Math.random() * (burst ? 3.5 : 2.2)) * d, col: Math.random() < 0.25 ? '#fff' : col }); } };
      if (o.W == null || (x >= 0 && x <= o.W)) {
        emit(dt > 0 ? Math.max(1, Math.round(dt * 120)) : 0, false);
        if (o.beat != null && o.beat !== lastBeat) { if (lastBeat != null) emit(o.one ? 22 : 5, true); lastBeat = o.beat; }
      }
      if (sparks.length > max) sparks.splice(0, sparks.length - max);
      g.save(); g.globalCompositeOperation = 'lighter';
      sparks = sparks.filter(p => (p.life += dt) < p.max);
      for (const p of sparks) {
        p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 40 * d * dt; p.vx *= 0.98;
        const f = 1 - p.life / p.max, r = p.r * (0.5 + f);
        g.globalAlpha = f; g.fillStyle = p.col; if (glow) { g.shadowColor = p.col; g.shadowBlur = 8 * d; }
        g.beginPath(); g.moveTo(p.x, p.y - r * 2); g.quadraticCurveTo(p.x, p.y, p.x + r * 2, p.y); g.quadraticCurveTo(p.x, p.y, p.x, p.y + r * 2);
        g.quadraticCurveTo(p.x, p.y, p.x - r * 2, p.y); g.quadraticCurveTo(p.x, p.y, p.x, p.y - r * 2); g.fill();
      }
      g.restore();
    }
    let over = null;
    function loupe(cv, o) {
      if (!o || !o.show) { if (over) over.style.display = 'none'; return null; }
      const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1, zoom = o.zoom || 2;
      const top = o.top == null ? 0 : o.top, h = o.h == null ? r.height : o.h;
      const side = Math.round(Math.max(110, Math.min(150, h * 1.6))), bev = 7;
      if (!over) { over = document.createElement('canvas'); over.className = 'si-loupe'; over.setAttribute('aria-hidden', 'true');
        over.style.cssText = 'position:fixed; z-index:9998; pointer-events:none; display:none; filter:drop-shadow(0 4px 12px rgba(0,0,0,.6))'; document.body.append(over); }
      if (over.width !== side * dpr) { over.width = over.height = side * dpr; over.style.width = over.style.height = side + 'px'; }
      const cx = r.left + o.x;
      let cy = r.top + top + h / 2;
      if (o.lift) { cy = r.top - side / 2 - o.lift; if (cy - side / 2 < 4) cy = r.bottom + side / 2 + o.lift; }   // lift: above the canvas (a finger covers it), or below if there's no room
      over.style.left = Math.round(Math.max(4, Math.min(innerWidth - side - 4, cx - side / 2))) + 'px';
      over.style.top = Math.round(Math.max(4, Math.min(innerHeight - side - 4, cy - side / 2))) + 'px';
      over.style.display = 'block';
      const g = over.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, side, side);
      const ix = bev, iy = bev, iw = side - 2 * bev, ih = side - 2 * bev, kx = cv.width / (r.width || 1), ky = cv.height / (r.height || 1);
      // the frame: a raised gold bevel, light from the top left
      const fr = g.createLinearGradient(0, 0, side, side);
      fr.addColorStop(0, '#FFF2B8'); fr.addColorStop(0.45, '#C9A43A'); fr.addColorStop(1, '#2A2F42');
      g.fillStyle = fr; g.beginPath(); g.roundRect(0, 0, side, side, 6); g.fill();
      const inner = g.createLinearGradient(ix, iy, ix + iw, iy + ih); inner.addColorStop(0, '#11141d'); inner.addColorStop(1, '#585f7a');
      g.fillStyle = inner; g.beginPath(); g.roundRect(ix - 1.5, iy - 1.5, iw + 3, ih + 3, 4); g.fill();
      g.save(); g.beginPath(); g.roundRect(ix, iy, iw, ih, 3); g.clip();
      g.fillStyle = 'rgba(9,12,19,.96)'; g.fillRect(ix, iy, iw, ih);
      // what's under the glass, twice as close both ways
      const sw = iw / zoom, sh = ih / zoom; let sx = o.x - sw / 2, sy = top + h / 2 - sh / 2, dx = ix, dy = iy, dw = iw, dh = ih;
      const cw = r.width, ch = r.height;   // keep the source inside the canvas, and the picture where it belongs
      if (sx < 0) { dx -= sx * zoom; dw += sx * zoom; sx = 0; } if (sy < 0) { dy -= sy * zoom; dh += sy * zoom; sy = 0; }
      const ow = sx + dw / zoom - cw, oh = sy + dh / zoom - ch; if (ow > 0) dw -= ow * zoom; if (oh > 0) dh -= oh * zoom;
      g.imageSmoothingQuality = 'high';
      if (dw > 0 && dh > 0) g.drawImage(cv, sx * kx, sy * ky, dw / zoom * kx, dh / zoom * ky, dx, dy, dw, dh);
      g.fillStyle = '#fff'; g.shadowColor = 'rgba(169,164,255,.9)'; g.shadowBlur = 8; g.fillRect(ix + iw / 2 - 1, iy, 2, ih); g.shadowBlur = 0;
      if (o.label) { g.fillStyle = 'rgba(9,12,19,.72)'; g.fillRect(ix, iy, iw, 15);
        g.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace'; g.textBaseline = 'alphabetic';
        g.textAlign = 'left'; g.fillStyle = 'rgba(233,236,245,.92)'; g.fillText(o.label, ix + 5, iy + 11);
        g.textAlign = 'right'; g.fillStyle = 'rgba(151,160,184,.95)'; g.fillText(zoom + '×', ix + iw - 5, iy + 11); }
      const shine = g.createLinearGradient(ix, iy, ix + iw * 0.7, iy + ih * 0.7);
      shine.addColorStop(0, 'rgba(255,255,255,.16)'); shine.addColorStop(0.35, 'rgba(255,255,255,.04)'); shine.addColorStop(0.36, 'rgba(255,255,255,0)');
      g.fillStyle = shine; g.fillRect(ix, iy, iw, ih); g.restore();
      g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 1; g.beginPath();
      g.moveTo(3, side - 6); g.lineTo(0.5, 6); g.quadraticCurveTo(0.5, 0.5, 6, 0.5); g.lineTo(side - 6, 0.5); g.stroke();
      return { el: over, side, zoom };
    }
    /** hold(el, onChange): true while the pointer is pressed on el (click and hold), false on release. */
    function hold(el, onChange) {
      let on = false; const set = v => { if (v !== on) { on = v; onChange(on); } };
      el.addEventListener('pointerdown', e => { if (e.button === 0 || e.pointerType !== 'mouse') set(true); });
      for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(ev, () => set(false));
      addEventListener('pointerup', () => set(false)); addEventListener('blur', () => set(false));
      return () => on;
    }
    return { sparkles, loupe, hold, busy: () => sparks.length > 0, clear: () => { sparks = []; lastBeat = null; } };
  }

  function calm(on) { document.documentElement.classList.toggle('si-calm', !!on); }

  const STEPS = [
    { id: 'music', name: 'Music', app: 'SI Music Editor', c: 'var(--tape-1)' },
    { id: 'dance', name: 'Dance', app: 'Choreography Workbook', c: 'var(--tape-2)' },
    { id: 'practise', name: 'Practise', app: 'SI Class Player', c: 'var(--tape-3)' },
    { id: 'show', name: 'Show', app: 'Recital Show Player', c: 'var(--tape-4)' },
  ];
  /* The step bar. opts (optional) says what each other step means from this app:
       opts[step] = { text: 'what happens there', label: 'button text', run: () => {...} }
     Clicking another step opens a small card with that text and button (nothing at all is opened by itself);
     a function instead of opts is called with the step's id, as before. */
  let card = null;
  function closeCard() { if (card) { card.remove(); card = null; document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', onKey, true); } }
  function outside(e) { if (card && !card.contains(e.target) && !(e.target.closest && e.target.closest('.si-steps'))) closeCard(); }
  function onKey(e) { if (e.key === 'Escape') { closeCard(); e.stopPropagation(); } }
  function showCard(btn, s, o) {
    const was = card && card.dataset.step === s.id; closeCard(); if (was) return;
    card = document.createElement('div'); card.className = 'si-step-card si-in'; card.dataset.step = s.id; card.setAttribute('role', 'dialog');
    card.style.setProperty('--sc', s.c);
    const h = document.createElement('b'); h.textContent = s.name; const app = document.createElement('span'); app.textContent = s.app;
    const head = document.createElement('div'); head.className = 'si-step-head'; head.append(h, app);
    const p = document.createElement('p'); p.textContent = o.text || '';
    card.append(head, p);
    if (o.label && o.run) { const go = document.createElement('button'); go.type = 'button'; go.className = 'si-step-go'; go.textContent = o.label; go.addEventListener('click', () => { closeCard(); o.run(); }); card.append(go); }
    document.body.append(card);
    const r = btn.getBoundingClientRect(), w = Math.min(300, innerWidth - 16);
    card.style.width = w + 'px'; card.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
    const below = r.bottom + 8, ch = card.offsetHeight;
    card.style.top = (below + ch > innerHeight - 8 ? Math.max(8, r.top - ch - 8) : below) + 'px';
    setTimeout(() => { document.addEventListener('pointerdown', outside, true); document.addEventListener('keydown', onKey, true); }, 0);
    const f = card.querySelector('button'); if (f) f.focus({ preventScroll: true });
  }
  function stepBar(here, opts) {
    const nav = document.createElement('nav');
    nav.className = 'si-steps'; nav.setAttribute('aria-label', 'Studio steps: Music, Dance, Practise, Show');
    STEPS.forEach((s, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.style.setProperty('--sc', s.c); b.dataset.step = s.id;
      b.title = s.id === here ? `Step ${i + 1} of 4: you're in ${s.app}` : `Step ${i + 1} of 4: ${s.app}`;
      b.innerHTML = '<i></i>'; b.append(s.name);
      if (s.id === here) { b.classList.add('here'); b.setAttribute('aria-current', 'step'); }
      b.addEventListener('click', () => {
        if (typeof opts === 'function') { if (s.id !== here) opts(s.id, s); return; }
        const o = (opts && opts[s.id]) || {};
        showCard(b, s, s.id === here && !o.text ? { text: `You're here: step ${i + 1} of 4.` } : o);
      });
      nav.append(b);
    });
    return nav;
  }

  root.SIMotion = { pop, flash, watchPages, watchValues, fader, faders, calm, stepBar, playhead, closeStepCard: closeCard, STEPS, reduced };
})(typeof window !== 'undefined' ? window : globalThis);
