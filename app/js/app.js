/* SI Music Editor: the window. Opens a song, has it beat-mapped, draws the counts of 8, plays with a count-along
 * click, and applies the teacher's count fixes (with undo). Editing (cut / move / repeat) comes next. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const api = window.sme;
  const TAPES = ['#F2C200', '#E8508A', '#19A7BC', '#45A852', '#F07B24', '#9A6BF7'];
  const ZOOMS = [1, 2, 4, 8, 16];
  const CACHE_VERSION = 2; // 2: beats lined up with the drum attacks (0.1.1)

  const S = {
    song: null,          // { name, path, hash, buffer, duration, peaks, peakRate }
    map: null,           // current beat map (see counts.js)
    detected: null,      // the map as first found
    engine: '', note: '',
    undo: [], redo: [],
    view: { start: 0, zoom: 2 },    // zoom = index into ZOOMS (eights on screen)
    pick: -1,            // picked beat
    sel: null,           // { a, b } whole counts (beat indices, inclusive)
    lay: null,
  };
  window.SME = S; // for tests

  // ---------- audio ----------
  let ctx = null, src = null, musicGain = null, clickGain = null, playAt = 0, playFrom = 0, playing = false, clickTimer = 0, nextClick = 0;
  const clicks = {};
  function audio() {
    if (ctx) return ctx;
    ctx = new AudioContext({ latencyHint: 'interactive' });
    musicGain = ctx.createGain(); musicGain.gain.value = +$('musicVol').value; musicGain.connect(ctx.destination);
    clickGain = ctx.createGain(); clickGain.gain.value = +$('clickVol').value; clickGain.connect(ctx.destination);
    const make = (f, len, amp) => {
      const n = Math.round(ctx.sampleRate * len), b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0);
      for (let i = 0; i < n; i++) { const t = i / ctx.sampleRate; d[i] = amp * Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 60) * (i < 24 ? i / 24 : 1); }
      return b;
    };
    clicks.one = make(1760, 0.09, 0.9); clicks.five = make(1320, 0.07, 0.6); clicks.beat = make(990, 0.05, 0.45);
    return ctx;
  }
  const now = () => playing ? playFrom + (ctx.currentTime - playAt) : playFrom;
  function play(from = now()) {
    if (!S.song) return;
    audio(); stop(true);
    if (ctx.state === 'suspended') ctx.resume();
    if (from >= S.song.duration - 0.05) from = 0;
    src = ctx.createBufferSource(); src.buffer = S.song.buffer; src.connect(musicGain);
    playAt = ctx.currentTime + 0.03; playFrom = from; src.start(playAt, from);
    src.onended = () => { if (src && playing && now() >= S.song.duration - 0.1) { stop(); playFrom = 0; draw(); } };
    playing = true; nextClick = S.map ? Counts.nearestBeat(S.map, from - 0.001) : 0;
    if (S.map && S.map.beats[nextClick] < from - 0.001) nextClick++;
    clickTimer = setInterval(scheduleClicks, 25); scheduleClicks();
    $('playIcon').innerHTML = '<use href="#i-pause"/>';
    loop();
  }
  function stop(keep) {
    if (playing) playFrom = now();
    if (src) { try { src.onended = null; src.stop(); } catch (_) {} src.disconnect(); src = null; }
    playing = false; clearInterval(clickTimer);
    if (!keep) $('playIcon').innerHTML = '<use href="#i-play"/>';
  }
  function seek(t) { t = Math.max(0, Math.min(S.song ? S.song.duration : 0, t)); if (playing) play(t); else { playFrom = t; draw(); } }
  function scheduleClicks() {
    if (!playing || !S.map) return;
    const horizon = now() + 0.12, b = S.map.beats;
    while (nextClick < b.length && b[nextClick] < horizon) {
      if ($('chkClick').checked) {
        const c = S.lay.count[nextClick], node = ctx.createBufferSource();
        node.buffer = c === 1 ? clicks.one : c === S.lay.P / 2 + 1 ? clicks.five : clicks.beat;
        node.connect(clickGain); node.start(playAt + (b[nextClick] - playFrom));
      }
      nextClick++;
    }
  }

  // ---------- opening a song ----------
  async function open(file) {
    if (!file) return;
    stop(); showBusy('Opening the song', 0, '');
    try {
      const f = await api.readSong(file);
      audio();
      const buffer = await ctx.decodeAudioData(f.bytes.slice(0));
      S.song = { name: f.name, path: f.path, hash: f.hash, buffer, duration: buffer.duration };
      buildPeaks();
      const cached = await api.cacheGet(f.hash);
      if (cached && cached.version === CACHE_VERSION && cached.map) {
        S.map = cached.map; S.detected = cached.detected || cached.map; S.engine = cached.engine; S.note = cached.note || '';
      } else await analyse();
      S.undo = []; S.redo = []; S.pick = -1; S.sel = null; S.view.start = Math.max(0, (S.map.beats[S.map.anchors[0]] || 0) - 0.4); playFrom = 0;
      showEditor();
    } catch (e) {
      hideBusy(); alertNote(`Couldn't open ${file.split(/[\\/]/).pop()}: ${e.message}`);
      if (!S.song) { $('empty').hidden = false; }
    }
  }
  async function analyse(engine) {
    showBusy('Mapping the beats', 0, 'Listening to the song');
    const sr = 22050, len = Math.ceil(S.song.duration * sr);
    const off = new OfflineAudioContext(1, len, sr), s = off.createBufferSource();
    s.buffer = S.song.buffer; s.connect(off.destination); s.start();
    const mono = (await off.startRendering()).getChannelData(0);
    const r = await api.analyse(mono, { engine: engine || 'auto' });
    S.engine = r.engine; S.note = r.note;
    S.map = { beats: r.beats, strength: r.strength, isDown: r.isDown, meter: r.meter, anchors: r.anchors };
    S.detected = Counts.clone(S.map);
    await save();
  }
  const save = () => S.song && api.cachePut(S.song.hash, { version: CACHE_VERSION, engine: S.engine, note: S.note, map: S.map, detected: S.detected, name: S.song.name });

  function buildPeaks() {
    const b = S.song.buffer, n = b.length, ch = []; for (let c = 0; c < b.numberOfChannels; c++) ch.push(b.getChannelData(c));
    const H = 128, m = Math.ceil(n / H), mn = new Float32Array(m), mx = new Float32Array(m);
    for (let i = 0; i < m; i++) {
      let lo = 1, hi = -1;
      for (let j = i * H, e = Math.min(n, j + H); j < e; j++) { let v = 0; for (const d of ch) v += d[j]; v /= ch.length; if (v < lo) lo = v; if (v > hi) hi = v; }
      mn[i] = lo; mx[i] = hi;
    }
    S.song.peaks = { mn, mx }; S.song.peakRate = b.sampleRate / H;
  }

  // ---------- UI state ----------
  function showBusy(title, p, stage) { $('busy').hidden = false; $('busyTitle').textContent = title; $('busyFill').style.width = (p * 100).toFixed(1) + '%'; $('busyStage').textContent = stage; }
  function hideBusy() { $('busy').hidden = true; }
  api.onProgress((p, stage) => { if (!$('busy').hidden) { $('busyFill').style.width = (p * 100).toFixed(1) + '%'; $('busyStage').textContent = stage; } });
  function alertNote(text) { const n = $('note'); n.textContent = text; n.hidden = !text; if (text && $('editor').hidden) { $('empty').hidden = true; $('editor').hidden = false; } }

  function showEditor() {
    hideBusy();
    $('empty').hidden = true; $('editor').hidden = false; $('songBox').hidden = false; $('chips').hidden = false;
    $('songName').textContent = S.song.name.replace(/\.[^.]+$/, '');
    const b = S.song.buffer;
    $('songMeta').textContent = `${fmt(S.song.duration, 0)} · ${b.numberOfChannels === 1 ? 'mono' : 'stereo'}`;
    $('tLen').textContent = fmt(S.song.duration);
    $('note').hidden = !S.note; $('note').textContent = S.note;
    refresh();
  }
  function refresh() {
    S.lay = Counts.layout(S.map);
    const t = Counts.tempo(S.map);
    const ce = $('chipEngine');
    ce.textContent = S.engine === 'beat-this' ? 'Beat This! mapping' : 'Simple beat finder';
    ce.className = 'chip ' + (S.engine === 'beat-this' ? 'model' : 'classic');
    $('chipBpm').textContent = `${t.bpm.toFixed(1)} BPM`;
    $('chipMeter').textContent = S.map.meter === 3 ? '3/4, counts of 6' : '4/4, counts of 8';
    const steady = t.drift < 2.5;
    $('tempoInfo').innerHTML = `<b>${t.bpm.toFixed(1)} BPM</b>, ${steady ? 'steady' : `the tempo moves about ${t.drift.toFixed(0)}% (a live band, or a song that builds)`}. ${S.map.beats.length} beats, ${countPhrases()} ${S.lay.P === 6 ? 'six' : 'eight'}-counts.`;
    $('fxOne').disabled = $('fxRestart').disabled = S.pick < 0;
    $('btnUndo').disabled = !S.undo.length; $('btnRedo').disabled = !S.redo.length;
    $('zoomLabel').textContent = `${ZOOMS[S.view.zoom]} ${S.lay.P === 6 ? 'six' : 'eight'}${ZOOMS[S.view.zoom] > 1 ? 's' : ''}`;
    selInfo(); draw();
  }
  const countPhrases = () => { let n = 0; for (let i = 0; i < S.lay.count.length; i++) if (S.lay.count[i] === 1 && S.lay.phrase[i] >= 0) n++; return n; };
  function fmt(t, dec = 1) { t = Math.max(0, t); const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(dec).padStart(dec ? 3 + dec : 2, '0')}`; }
  const phraseName = i => S.lay.phrase[i] < 0 ? 'Pickup' : `${S.lay.P === 6 ? 'Six' : 'Eight'} ${S.lay.phrase[i] + 1}`;

  function selInfo() {
    const el = $('selInfo');
    if (!S.sel) { el.innerHTML = 'Drag across the counts to select them. Selections always cover whole counts.'; return; }
    const { a, b } = S.sel, n = b - a + 1, P = S.lay.P;
    const t0 = S.map.beats[a], t1 = b + 1 < S.map.beats.length ? S.map.beats[b + 1] : S.song.duration;
    let txt = `<b>${phraseName(a)}, count ${S.lay.count[a]}</b> to <b>${phraseName(b)}, count ${S.lay.count[b]}</b>: ${n} counts, ${(t1 - t0).toFixed(1)} s.`;
    if (n % P) txt += ` <br>That isn't whole ${P === 6 ? 'six' : 'eight'}-counts: cutting it would move every later 1 by ${n % P} count${n % P > 1 ? 's' : ''}.`;
    else txt += ` <br>That's ${n / P} whole ${P === 6 ? 'six' : 'eight'}-count${n / P > 1 ? 's' : ''}, so a cut keeps every later 1 on a 1.`;
    el.innerHTML = txt;
  }

  // ---------- fixes ----------
  function apply(fn, label) {
    if (!S.map) return;
    const next = fn(S.map);
    S.undo.push({ map: S.map, label }); if (S.undo.length > 200) S.undo.shift(); S.redo = [];
    S.map = next; if (S.pick >= S.map.beats.length) S.pick = -1; S.sel = null;
    save(); refresh();
  }
  function undo() { const u = S.undo.pop(); if (!u) return; S.redo.push({ map: S.map, label: u.label }); S.map = u.map; S.sel = null; if (S.pick >= S.map.beats.length) S.pick = -1; save(); refresh(); }
  function redo() { const r = S.redo.pop(); if (!r) return; S.undo.push({ map: S.map, label: r.label }); S.map = r.map; S.sel = null; if (S.pick >= S.map.beats.length) S.pick = -1; save(); refresh(); }
  const fixes = {
    one: () => S.pick >= 0 && apply(m => Counts.setOne(m, S.pick), 'This is the 1'),
    restart: () => S.pick >= 0 && apply(m => Counts.restartHere(m, S.pick), 'Restart the count'),
    double: () => apply(Counts.doubleTime, 'Double time'),
    half: () => apply(Counts.halfTime, 'Half time'),
    steady: () => apply(m => S.sel ? Counts.steadyTempo(m, S.sel.a, Math.min(m.beats.length - 1, S.sel.b + 1)) : Counts.steadyTempo(m), 'Steady tempo'),
    reset: () => apply(() => Counts.clone(S.detected), 'Back to the first mapping'),
  };

  // ---------- drawing ----------
  const cv = $('cv'), ov = $('ov');
  function fit(c) { const r = c.getBoundingClientRect(), d = window.devicePixelRatio || 1; const w = Math.round(r.width * d), h = Math.round(r.height * d); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } return d; }
  function span() { // seconds shown in the counts lane
    const t = Counts.tempo(S.map), per = t.bpm ? 60 / t.bpm : 0.5;
    return Math.min(S.song.duration, ZOOMS[S.view.zoom] * S.lay.P * per + per * 0.5);
  }
  function viewClamp() { const sp = span(); S.view.start = Math.max(0, Math.min(S.view.start, S.song.duration - sp)); }
  let raf = 0;
  function loop() { cancelAnimationFrame(raf); const tick = () => { if (!playing) return; follow(); draw(); raf = requestAnimationFrame(tick); }; raf = requestAnimationFrame(tick); }
  function follow() { const t = now(), sp = span(); if (t > S.view.start + sp * 0.86 || t < S.view.start) S.view.start = t - sp * 0.12; viewClamp(); }

  function draw() {
    if (!S.song || !S.map || $('editor').hidden) return;
    viewClamp();
    drawLane(); drawOverview();
    const t = now(); $('tNow').textContent = fmt(t);
    const i = Math.max(0, Counts.nearestBeat(S.map, t + 0.0001) - (S.map.beats[Counts.nearestBeat(S.map, t + 0.0001)] > t + 0.02 ? 1 : 0));
    const before = t < S.map.beats[0] - 0.1;
    $('nowEight').textContent = before ? `The counting starts at ${fmt(S.map.beats[S.map.anchors[0]] ?? S.map.beats[0])}` : phraseName(i);
    $('nowCount').textContent = before ? '' : S.lay.count[i];
    $('nowCount').style.color = !before && S.lay.count[i] === 1 ? TAPES[(((S.lay.phrase[i] % 6) + 6) % 6)] : '';
  }

  function drawLane() {
    const d = fit(cv), W = cv.width, H = cv.height, g = cv.getContext('2d');
    const t0 = S.view.start, sp = span(), x = t => (t - t0) / sp * W;
    g.clearRect(0, 0, W, H);
    const band = 30 * d, numY = band + 26 * d, waveTop = band + 40 * d, waveH = H - waveTop - 8 * d, mid = waveTop + waveH / 2;
    const B = S.map.beats, lay = S.lay;
    const first = Math.max(0, Counts.nearestBeat(S.map, t0) - 2), last = Math.min(B.length - 1, Counts.nearestBeat(S.map, t0 + sp) + 2);
    // phrase blocks (top band) and tinted columns
    for (let i = first; i <= last; i++) {
      if (lay.count[i] !== 1 && i !== first) continue;
      let j = i + 1; while (j < B.length && lay.count[j] !== 1) j++;
      const xa = x(B[i]), xb = j < B.length ? x(B[j]) : x(S.song.duration), col = TAPES[(((lay.phrase[i] % 6) + 6) % 6)];
      g.fillStyle = col; g.globalAlpha = lay.phrase[i] < 0 ? 0.35 : 0.9; g.fillRect(xa + 1 * d, 2 * d, xb - xa - 2 * d, band - 6 * d);
      g.globalAlpha = 0.055; g.fillRect(xa, band, xb - xa, H - band);
      g.globalAlpha = 1; g.fillStyle = '#0E1119'; g.font = `700 ${12 * d}px Archivo, sans-serif`; g.textBaseline = 'middle'; g.textAlign = 'left';
      if (xb - xa > 60 * d) g.fillText(phraseName(i).toUpperCase(), Math.max(xa, 0) + 8 * d, band / 2);
    }
    // selection
    if (S.sel) {
      const xa = x(B[S.sel.a]), xb = S.sel.b + 1 < B.length ? x(B[S.sel.b + 1]) : x(S.song.duration);
      g.fillStyle = 'rgba(143,137,255,.20)'; g.fillRect(xa, band, xb - xa, H - band);
      g.strokeStyle = '#8F89FF'; g.lineWidth = 2 * d; g.strokeRect(xa + d, band + d, xb - xa - 2 * d, H - band - 2 * d);
    }
    // waveform
    const pk = S.song.peaks, pr = S.song.peakRate;
    g.fillStyle = '#56607d';
    for (let px = 0; px < W; px++) {
      const ta = t0 + px / W * sp, tb = t0 + (px + 1) / W * sp;
      let a = Math.floor(ta * pr), b = Math.max(a + 1, Math.floor(tb * pr)), lo = 0, hi = 0;
      for (let k = a; k < b && k < pk.mn.length; k++) { if (k < 0) continue; if (pk.mn[k] < lo) lo = pk.mn[k]; if (pk.mx[k] > hi) hi = pk.mx[k]; }
      const played = playing || playFrom > 0 ? ta < now() : false;
      g.fillStyle = played ? '#8F89FF' : '#56607d';
      g.fillRect(px, mid - hi * waveH / 2, 1, Math.max(1, (hi - lo) * waveH / 2));
    }
    // beat lines and counts
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    for (let i = first; i <= last; i++) {
      const xi = x(B[i]), c = lay.count[i];
      if (xi < -40 * d || xi > W + 40 * d) continue;
      const one = c === 1, half = c === lay.P / 2 + 1, col = TAPES[(((lay.phrase[i] % 6) + 6) % 6)];
      g.strokeStyle = one ? col : half ? 'rgba(233,236,245,.55)' : 'rgba(233,236,245,.22)';
      g.lineWidth = (one ? 3 : half ? 1.5 : 1) * d;
      g.beginPath(); g.moveTo(xi, one ? band : waveTop - 4 * d); g.lineTo(xi, H); g.stroke();
      g.fillStyle = one ? col : half ? '#E9ECF5' : '#97A0B8';
      g.font = `${one ? 800 : 600} ${(one ? 20 : 15) * d}px "JetBrains Mono", monospace`;
      g.fillText(String(c), xi, numY);
      if (i === S.pick) {
        g.strokeStyle = '#fff'; g.lineWidth = 2 * d; g.beginPath(); g.arc(xi, numY - 6 * d, 14 * d, 0, Math.PI * 2); g.stroke();
        g.setLineDash([4 * d, 4 * d]); g.beginPath(); g.moveTo(xi, waveTop); g.lineTo(xi, H); g.stroke(); g.setLineDash([]);
      }
    }
    if (hover >= first && hover <= last && hover !== S.pick) { const xi = x(B[hover]); g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1.5 * d; g.beginPath(); g.arc(xi, numY - 6 * d, 14 * d, 0, Math.PI * 2); g.stroke(); }
    // playhead
    const xp = x(now()); if (xp >= 0 && xp <= W) { g.fillStyle = '#fff'; g.fillRect(xp - d, band, 2 * d, H - band); }
  }

  function drawOverview() {
    const d = fit(ov), W = ov.width, H = ov.height, g = ov.getContext('2d'), dur = S.song.duration, x = t => t / dur * W;
    g.clearRect(0, 0, W, H);
    const B = S.map.beats, lay = S.lay, strip = 8 * d;
    for (let i = 0; i < B.length; i++) {
      if (lay.count[i] !== 1 && i !== 0) continue;
      let j = i + 1; while (j < B.length && lay.count[j] !== 1) j++;
      g.fillStyle = TAPES[(((lay.phrase[i] % 6) + 6) % 6)]; g.globalAlpha = lay.phrase[i] < 0 ? 0.35 : 0.85;
      g.fillRect(x(B[i]) + 0.5 * d, H - strip, (j < B.length ? x(B[j]) : W) - x(B[i]) - d, strip);
    }
    g.globalAlpha = 1;
    const pk = S.song.peaks, per = pk.mn.length / W, mid = (H - strip) / 2, h = (H - strip - 4 * d) / 2;
    for (let px = 0; px < W; px++) {
      let lo = 0, hi = 0; for (let k = Math.floor(px * per); k < Math.floor((px + 1) * per); k++) { if (pk.mn[k] < lo) lo = pk.mn[k]; if (pk.mx[k] > hi) hi = pk.mx[k]; }
      g.fillStyle = px / W * dur < now() ? '#8F89FF' : '#4a5470'; g.fillRect(px, mid - hi * h, 1, Math.max(1, (hi - lo) * h));
    }
    const xa = x(S.view.start), xb = x(S.view.start + span());
    g.strokeStyle = 'rgba(233,236,245,.8)'; g.lineWidth = 1.5 * d; g.strokeRect(xa, 1, xb - xa, H - 2); g.fillStyle = 'rgba(233,236,245,.07)'; g.fillRect(xa, 0, xb - xa, H);
    g.fillStyle = '#fff'; g.fillRect(x(now()) - d / 2, 0, d, H);
  }

  // ---------- mouse ----------
  let hover = -1, drag = null;
  const timeAt = e => { const r = cv.getBoundingClientRect(); return S.view.start + (e.clientX - r.left) / r.width * span(); };
  const cellAt = t => { const B = S.map.beats; let i = Counts.nearestBeat(S.map, t); if (B[i] > t && i > 0) i--; return Math.max(0, i); };
  cv.addEventListener('mousemove', e => {
    if (!S.map) return;
    if (drag) {
      const c = cellAt(timeAt(e));
      if (c !== drag.cell || Math.abs(e.clientX - drag.x) > 6) { drag.moved = true; S.sel = { a: Math.min(drag.cell, c), b: Math.max(drag.cell, c) }; selInfo(); draw(); }
      return;
    }
    const h = Counts.nearestBeat(S.map, timeAt(e)); if (h !== hover) { hover = h; draw(); }
  });
  cv.addEventListener('mouseleave', () => { hover = -1; draw(); });
  cv.addEventListener('mousedown', e => { if (!S.map || e.button !== 0) return; drag = { cell: cellAt(timeAt(e)), x: e.clientX, moved: false }; });
  window.addEventListener('mouseup', e => {
    if (!drag) return; const d = drag; drag = null;
    if (d.moved) { refresh(); return; }
    const i = Counts.nearestBeat(S.map, timeAt(e));
    S.pick = i; S.sel = null; seek(S.map.beats[i]); refresh();
  });
  cv.addEventListener('dblclick', e => { if (S.map) play(S.map.beats[Counts.nearestBeat(S.map, timeAt(e))]); });
  cv.addEventListener('wheel', e => {
    if (!S.map) return; e.preventDefault();
    if (e.ctrlKey || e.metaKey) { zoom(e.deltaY > 0 ? 1 : -1); return; }
    S.view.start += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / cv.clientWidth * span(); viewClamp(); draw();
  }, { passive: false });
  let ovDrag = false;
  const ovTime = e => { const r = ov.getBoundingClientRect(); return (e.clientX - r.left) / r.width * S.song.duration; };
  ov.addEventListener('mousedown', e => { if (!S.map) return; ovDrag = true; S.view.start = ovTime(e) - span() / 2; viewClamp(); draw(); });
  window.addEventListener('mousemove', e => { if (ovDrag) { S.view.start = ovTime(e) - span() / 2; viewClamp(); draw(); } });
  window.addEventListener('mouseup', e => { if (ovDrag) { ovDrag = false; if (!playing) seek(Math.max(0, ovTime(e))); } });
  function zoom(dir) { if (!S.map) return; const c = S.view.start + span() / 2; S.view.zoom = Math.max(0, Math.min(ZOOMS.length - 1, S.view.zoom + dir)); S.view.start = c - span() / 2; refresh(); }

  // ---------- buttons, keys, menu, drop ----------
  const pickFile = async () => { const f = await api.pickSong(); if (f) open(f); };
  $('btnOpen').onclick = pickFile; $('btnOpen2').onclick = pickFile;
  $('btnPlay').onclick = () => playing ? (stop(), draw()) : play();
  $('btnHome').onclick = () => { seek(0); S.view.start = 0; draw(); };
  $('btnZoomIn').onclick = () => zoom(-1); $('btnZoomOut').onclick = () => zoom(1);
  $('btnUndo').onclick = undo; $('btnRedo').onclick = redo;
  $('fxOne').onclick = fixes.one; $('fxRestart').onclick = fixes.restart; $('fxDouble').onclick = fixes.double;
  $('fxHalf').onclick = fixes.half; $('fxSteady').onclick = fixes.steady; $('fxReset').onclick = fixes.reset;
  $('musicVol').oninput = e => { audio(); musicGain.gain.value = +e.target.value; };
  $('clickVol').oninput = e => { audio(); clickGain.gain.value = +e.target.value; };
  $('btnExport').onclick = exportCounts;
  async function exportCounts() { if (!S.map) return; await api.saveText(S.song.name.replace(/\.[^.]+$/, '') + ' counts.txt', Counts.asText(S.map, S.song.name)); }
  document.addEventListener('keydown', e => {
    if (e.target.matches('input[type=text],textarea')) return;
    if (e.code === 'Space') { e.preventDefault(); $('btnPlay').click(); }
    else if (e.key === 'Home') { $('btnHome').click(); }
    else if (e.key === '1' && !e.ctrlKey && !e.metaKey) fixes.one();
    else if (e.key === 'Escape') { S.sel = null; selInfo(); draw(); }
    else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && S.map) {
      e.preventDefault();
      const dir = e.key === 'ArrowRight' ? 1 : -1, step = e.shiftKey ? S.lay.P : 1;
      S.pick = Math.max(0, Math.min(S.map.beats.length - 1, (S.pick < 0 ? Counts.nearestBeat(S.map, now()) : S.pick) + dir * step));
      const t = S.map.beats[S.pick]; if (t < S.view.start || t > S.view.start + span()) S.view.start = t - span() * 0.3;
      seek(t); refresh();
    }
  });
  api.onMenu(cmd => ({
    open: pickFile, 'export-counts': exportCounts, undo, redo,
    'set-one': fixes.one, 'restart-here': fixes.restart, double: fixes.double, half: fixes.half, steady: fixes.steady,
    reanalyse: async () => { if (!S.song) return; stop(); await analyse(); S.undo = []; S.redo = []; showEditor(); },
    'zoom-in': () => zoom(-1), 'zoom-out': () => zoom(1),
  }[cmd] || (() => {}))());
  api.onOpenFile(open);
  const drop = $('drop');
  window.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  window.addEventListener('dragleave', e => { if (!e.relatedTarget) drop.classList.remove('over'); });
  window.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) open(api.fileFromDrop(f)); });
  window.addEventListener('resize', draw);
  S.open = open; S.play = play; S.stop = stop; S.fixes = fixes; S.undoFn = undo; S.draw = draw; S.refresh = refresh; S.now = now;
})();
