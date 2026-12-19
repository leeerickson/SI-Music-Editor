/* SI Music Editor: editing. Pure functions shared by the app and the tests.
 *
 * The original song is never changed. An edit is a list of pieces of it, played one after the other:
 *   edit = { segs: [{ t0, t1 }], fadeOut: seconds,       (source seconds; piece ends are always beat times)
 *            tx: { joinKey: { type, beats } },          how a join changes over (see TX; none = a clean cut, which
 *            endTx: { type, beats } }                    becomes a short dissolve where singing carries over the cut)
 * From the edit and the song's beat map come the edited beat map (what the teacher sees and counts along to) and the
 * edited audio. At every join the two pieces are lined up on the beat, cut just before the drum hit of the piece that
 * comes in, crossfaded, and level matched, so the counts carry on evenly and nothing jumps.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./counts.js'));
  else root.Edit = factory(root.Counts);
}(typeof self !== 'undefined' ? self : this, function (Counts) {
  'use strict';
  const EPS = 1e-6;

  const whole = duration => ({ segs: [{ t0: 0, t1: duration }], fadeOut: 0 });
  function cloneEdit(e) {
    const c = { segs: e.segs.map(s => ({ t0: s.t0, t1: s.t1 })), fadeOut: e.fadeOut || 0 };
    if (e.fadeIn) c.fadeIn = e.fadeIn;
    if (e.vol && e.vol.length) c.vol = e.vol.map(v => ({ ...v }));
    if (e.blur && e.blur.length) c.blur = e.blur.map(v => ({ ...v }));
    if (e.tx && Object.keys(e.tx).length) c.tx = JSON.parse(JSON.stringify(e.tx));
    if (e.endTx && e.endTx.type) c.endTx = { ...e.endTx };
    return c;
  }
  const length = e => e.segs.reduce((s, g) => s + g.t1 - g.t0, 0);
  const isWhole = (e, duration) => e.segs.length === 1 && e.segs[0].t0 < EPS && Math.abs(e.segs[0].t1 - duration) < EPS && !e.fadeOut && !e.fadeIn && !(e.vol && e.vol.length) && !(e.blur && e.blur.length) && !(e.endTx && e.endTx.type);

  // ---------- transitions ----------
  /** The ways a join (or the ending) can change over. beats: how many beats before the join it takes (the counts never move). */
  const TX = {
    cut:      { name: 'Clean cut', beats: 0, tip: 'On the beat, just before the drum hit. Where singing carries over the cut, a short dissolve.' },
    dissolve: { name: 'Dissolve', beats: 0, tip: 'A short blend of the two sides, about half a beat' },
    stutter:  { name: 'Stutter', beats: 2, tip: 'The last beats repeat the 1 faster and faster: 8ths, 16ths, 32nds' },
    echo:     { name: 'Echo out', beats: 2, tip: 'The last beats echo on in time with the music while the next part starts' },
    reverb:   { name: 'Reverb wash', beats: 2, tip: 'The last beats swell into a big room that rings on over the next part' },
    tapestop: { name: 'Tape stop', beats: 2, tip: 'The music slows down and stops, like a tape machine switched off' },
    backspin: { name: 'Backspin', beats: 2, tip: 'A DJ rewind: the music spins backwards, then the next part drops' },
    reverse:  { name: 'Reverse', beats: 1, tip: 'The last beat plays backwards, swelling into the next part' },
    filter:   { name: 'Filter sweep', beats: 4, tip: 'The sound closes down to just the bass, then the next part comes in full' },
  };
  /** The key a join's transition is kept under: which song times it joins (so it stays with that join through other edits). */
  const joinKey = (edit, k) => `${edit.segs[k - 1].t1.toFixed(3)}>${edit.segs[k].t0.toFixed(3)}`;
  const txOf = (edit, k) => (edit.tx && edit.tx[joinKey(edit, k)]) || null;
  /** Set join k's transition (k = index of the piece that comes in; k = segs.length means the ending). type 'cut' clears it. */
  function setTx(edit, k, type, beats) {
    const e = cloneEdit(edit), tx = type && type !== 'cut' ? { type, beats: beats || TX[type].beats } : null;
    if (k >= e.segs.length) { if (tx && tx.type !== 'dissolve') e.endTx = tx; else delete e.endTx; return e; }
    const key = joinKey(e, k);
    e.tx = e.tx || {};
    if (tx) e.tx[key] = tx; else delete e.tx[key];
    if (!Object.keys(e.tx).length) delete e.tx;
    return e;
  }

  /** Pieces next to each other in the song become one piece again (no join where there is no cut). */
  function tidy(segs) {
    const out = [];
    for (const s of segs) {
      if (s.t1 - s.t0 < 1e-4) continue;
      const p = out[out.length - 1];
      if (p && Math.abs(p.t1 - s.t0) < EPS) p.t1 = s.t1; else out.push({ t0: s.t0, t1: s.t1 });
    }
    return out;
  }

  /** Split the pieces at edited time t; returns the index of the first piece at or after t. */
  function splitAt(segs, t) {
    let o = 0;
    for (let k = 0; k < segs.length; k++) {
      const s = segs[k], len = s.t1 - s.t0;
      if (t <= o + EPS) return k;
      if (t < o + len - EPS) { const at = s.t0 + (t - o); segs.splice(k, 1, { t0: s.t0, t1: at }, { t0: at, t1: s.t1 }); return k + 1; }
      o += len;
    }
    return segs.length;
  }
  /** The pieces between edited times a and b. */
  function copyRange(edit, a, b) {
    const segs = cloneEdit(edit).segs, i = splitAt(segs, a), j = splitAt(segs, b);
    return segs.slice(i, j);
  }
  function cut(edit, a, b) {
    const e = cloneEdit(edit), i = splitAt(e.segs, a), j = splitAt(e.segs, b);
    e.segs.splice(i, j - i); e.segs = tidy(e.segs);
    return e;
  }
  function insert(edit, t, pieces) {
    const e = cloneEdit(edit), i = splitAt(e.segs, t);
    e.segs.splice(i, 0, ...pieces.map(s => ({ t0: s.t0, t1: s.t1 }))); e.segs = tidy(e.segs);
    return e;
  }
  /** Move edited [a, b) so it starts at edited time t (t is a time in the edit before the move). */
  function move(edit, a, b, t) {
    if (t > a - EPS && t < b + EPS) return cloneEdit(edit);
    const pieces = copyRange(edit, a, b), e = cut(edit, a, b);
    return insert(e, t >= b ? t - (b - a) : t, pieces);
  }
  const repeat = (edit, a, b) => insert(edit, b, copyRange(edit, a, b));
  /** Start the song at edited time a, and fade it in from a to b. */
  function fadeStart(edit, a, b) {
    const e = cut(edit, 0, a);
    e.fadeIn = Math.max(0, b - a);
    return e;
  }
  /** Make edited a..b louder or quieter by db (kept as song times, so it moves with that music through later edits). */
  function setVolume(edit, a, b, db) {
    const e = cloneEdit(edit), o = offsets(e);
    let vol = (e.vol || []).slice();
    e.segs.forEach((s, k) => {
      const ca = Math.max(a, o[k]), cb = Math.min(b, o[k] + s.t1 - s.t0);
      if (cb - ca < 1e-3) return;
      const s0 = s.t0 + ca - o[k], s1 = s.t0 + cb - o[k];
      // the new range replaces what it covers of older ones
      const keep = [];
      for (const v of vol) {
        if (v.s1 <= s0 + EPS || v.s0 >= s1 - EPS) { keep.push(v); continue; }
        if (v.s0 < s0 - EPS) keep.push({ s0: v.s0, s1: s0, db: v.db });
        if (v.s1 > s1 + EPS) keep.push({ s0: s1, s1: v.s1, db: v.db });
      }
      if (Math.abs(db) > 0.05) keep.push({ s0, s1, db });
      vol = keep;
    });
    vol.sort((p, q) => p.s0 - q.s0);
    if (vol.length) e.vol = vol; else delete e.vol;
    return e;
  }
  /** The volume change (dB) at song time t from edit.vol, ramped over 30 ms at each end. */
  function volAt(vol, t) {
    if (!vol) return 0;
    const R = 0.03;
    for (const v of vol) if (t > v.s0 - R && t < v.s1 + R) {
      const r = Math.min(1, (t - v.s0 + R) / (2 * R), (v.s1 + R - t) / (2 * R));
      return v.db * Math.max(0, r);
    }
    return 0;
  }
  /** Keep the song up to edited time b, and fade it out from a to b. */
  function fadeEnding(edit, a, b) {
    const e = cut(edit, b, length(edit) + 1);
    e.fadeOut = Math.max(0, b - a);
    return e;
  }

  /** Where every piece starts in the edit. */
  function offsets(edit) { const o = []; let t = 0; for (const s of edit.segs) { o.push(t); t += s.t1 - s.t0; } return o; }
  /** Edited time -> source time. */
  function toSource(edit, t) {
    let o = 0;
    for (const s of edit.segs) { const len = s.t1 - s.t0; if (t < o + len - EPS || s === edit.segs[edit.segs.length - 1]) return s.t0 + (t - o); o += len; }
    return t;
  }

  /** The beat map of the edited song: the source beats inside each piece, moved to where the piece plays. The counts
   *  carry the music's own counts (a 1 stays a 1); a piece that comes in starts its own count at its first 1.
   *  Also returns srcIndex (edited beat -> source beat) and the joins (edited times). */
  function deriveMap(src, edit, duration) {
    const lay = Counts.layout(src), P = lay.P, B = src.beats, o = offsets(edit);
    const m = { meter: src.meter, beats: [], strength: [], isDown: [], anchors: [] }, srcIndex = [], joins = [];
    const anchorSet = new Set(src.anchors);
    let lo = 0;
    for (let k = 0; k < edit.segs.length; k++) {
      const s = edit.segs[k];
      if (k > 0) joins.push({ t: o[k], from: edit.segs[k - 1].t1, to: s.t0 });
      while (lo > 0 && B[lo - 1] >= s.t0 - EPS) lo--;
      while (lo < B.length && B[lo] < s.t0 - EPS) lo++;
      let firstOne = true;
      for (let i = lo; i < B.length && B[i] < s.t1 - EPS; i++) {
        const j = m.beats.length;
        m.beats.push(B[i] - s.t0 + o[k]); m.strength.push(src.strength[i]); m.isDown.push(src.isDown[i]); srcIndex.push(i);
        if (anchorSet.has(i) || (k > 0 && firstOne && lay.count[i] === 1)) m.anchors.push(j);
        if (lay.count[i] === 1) firstOne = false;
      }
    }
    // a song that starts mid-eight: count back from the first 1 (as the source layout does)
    if (!m.anchors.length) { const j = srcIndex.findIndex(i => lay.count[i] === 1); m.anchors.push(j >= 0 ? j : 0); }
    m.anchors = [...new Set(m.anchors)].sort((a, b) => a - b);
    // drop anchors that the counting reaches anyway (keeps phrase numbers right)
    const keep = [m.anchors[0]];
    for (let q = 1; q < m.anchors.length; q++) {
      const a = m.anchors[q], prev = keep[keep.length - 1];
      if ((a - prev) % P !== 0 || !contiguous(srcIndex, prev, a)) keep.push(a);
    }
    m.anchors = keep;
    return { map: m, srcIndex, joins, P };
  }
  const contiguous = (idx, a, b) => { for (let i = a + 1; i <= b; i++) if (idx[i] !== idx[i - 1] + 1) return false; return true; };

  // ---------- audio ----------
  /** Where the drum hit is near source time t: seconds after t (negative = before), or null if nothing clear. */
  function attackNear(ch, sr, t, win = 0.025) {
    const hop = Math.max(1, Math.round(sr * 0.0005)), w = Math.round(sr * 0.002);
    const c0 = Math.round((t - win) * sr) - 8 * hop, c1 = Math.round((t + win) * sr);
    if (c0 < 0 || c1 + w >= ch[0].length) return null;
    const e = [];
    for (let p = c0; p <= c1; p += hop) {
      let s = 0; for (const d of ch) for (let i = p; i < p + w; i++) s += d[i] * d[i];
      e.push(10 * Math.log10(s / (w * ch.length) + 1e-12));
    }
    let best = -1, rise = 0;
    for (let k = 8; k < e.length; k++) {
      let base = Infinity; for (let q = k - 8; q < k - 1; q++) base = Math.min(base, e[q]);
      const r = e[k] - base; if (r > rise) { rise = r; best = k; }
    }
    return rise >= 6 ? (c0 + best * hop) / sr - t : null;
  }
  const rms = (ch, a, b) => {
    a = Math.max(0, Math.floor(a)); b = Math.min(ch[0].length, Math.floor(b)); if (b <= a) return 0;
    let s = 0; for (const d of ch) for (let i = a; i < b; i++) s += d[i] * d[i];
    return Math.sqrt(s / ((b - a) * ch.length));
  };

  /** Render the edited song. ch: source channels (Float32Array[]), sr: their rate, beatLen: seconds per beat
   *  (for level matching). Returns { channels, joins: [{ t, xfade, gainDb }] }. */
  function render(ch, sr, edit, beatLen = 0.5, opts = {}) {
    const segs = edit.segs, o = offsets(edit), body = Math.round(length(edit) * sr), nc = ch.length;
    const endTx = edit.endTx && TX[edit.endTx.type] ? edit.endTx : null;
    const tailN = endTx && (endTx.type === 'echo' || endTx.type === 'reverb') ? Math.round(tailLen(endTx, beatLen) * sr) : 0;
    const total = body + tailN;
    const out = []; for (let c = 0; c < nc; c++) out.push(new Float32Array(total));
    const PRE = 0.003, joins = [], carry = opts.carry || [];
    // plan each boundary: cut time relative to the join, crossfade length, gain for the piece that comes in
    const plan = segs.map(() => ({ inCut: 0, inFade: 0, outCut: 0, outFade: 0, gain: 1 }));
    for (let k = 1; k < segs.length; k++) {
      const A = segs[k - 1], Bs = segs[k];
      const dA = attackNear(ch, sr, A.t1), dB = attackNear(ch, sr, Bs.t0);
      const clear = dB != null, set = txOf(edit, k);
      let type = set && TX[set.type] ? set.type : 'cut';
      const auto = type === 'cut' && !!carry[k - 1];                // singing carries over this cut: blend it
      if (auto) type = 'dissolve';
      let cutAt = Math.min(dA ?? 0, dB ?? 0, 0.012) - PRE;          // just before the earlier of the two hits
      let xf = clear ? 0.012 : 0.05;                                // short over a drum hit, longer for soft music
      if (type === 'dissolve') { xf = Math.min(0.25, Math.max(0.12, beatLen / 2)); cutAt += xf / 2; }   // centred on the join
      const ra = rms(ch, (A.t1 - 2 * beatLen) * sr, A.t1 * sr), rb = rms(ch, (Bs.t0 - 2 * beatLen) * sr, Bs.t0 * sr);
      let gdb = ra > 1e-5 && rb > 1e-5 ? 20 * Math.log10(ra / rb) : 0;
      gdb = Math.abs(gdb) > 9 ? 0 : gdb / 2;                         // a big change is the music's own; smooth half of a small one
      plan[k - 1].outCut = cutAt; plan[k - 1].outFade = xf;
      Object.assign(plan[k], { inCut: cutAt, inFade: xf, gain: Math.pow(10, gdb / 20) });
      if (type !== 'cut' && type !== 'dissolve') plan[k - 1].fx = { type, beats: set.beats || TX[type].beats };
      joins.push({ t: o[k], xfade: xf, gainDb: +gdb.toFixed(2), attack: clear, type, auto });
    }
    if (endTx) plan[segs.length - 1].fx = { type: endTx.type, beats: endTx.beats || TX[endTx.type].beats, end: true };
    const tails = [], vol = edit.vol && edit.vol.length ? edit.vol : null;
    // words blurred out: each is the song with that spot covered, ready to cross in and out
    const blurs = edit.blur && edit.blur.length ? edit.blur.map(b => blurBlock(ch, sr, b, beatLen)).filter(Boolean) : null;
    const bMin = blurs ? Math.min(...blurs.map(b => b.a)) : 0, bMax = blurs ? Math.max(...blurs.map(b => b.a + b.n)) : 0;
    for (let k = 0; k < segs.length; k++) {
      const s = segs[k], p = plan[k], len = s.t1 - s.t0;
      // this piece sounds from (its start + inCut - inFade) to (its end + outCut), in its own time
      const a = k === 0 ? 0 : p.inCut - p.inFade, b = k === segs.length - 1 ? len : len + p.outCut;
      const ia = Math.round((o[k] + a) * sr), ib = Math.min(body, Math.round((o[k] + b) * sr));
      const shift = Math.round((s.t0 - o[k]) * sr);                  // source sample = out sample + shift
      const fadeIn0 = k === 0 ? ia : ia, fadeInN = k === 0 ? (s.t0 > EPS ? Math.round(0.004 * sr) : 0) : Math.round(p.inFade * sr);
      const fadeOutN = k === segs.length - 1 ? (s.t1 < ch[0].length / sr - EPS ? Math.round(0.006 * sr) : 0) : Math.round(p.outFade * sr);
      const rampN = Math.round(beatLen * sr), g0 = p.gain;
      // a transition out of this piece: its last beats come from the effect instead of the song
      let r0 = Infinity, fx = null;
      if (p.fx) {
        r0 = Math.max(Math.max(0, ia) + (k === 0 ? 0 : Math.round(p.inFade * sr)), Math.round((o[k] + len - p.fx.beats * beatLen) * sr));
        if (r0 < ib) {
          fx = outFx(ch, sr, p.fx.type, r0 + shift, ib - r0, beatLen);
          if (fx.tail) tails.push({ at: r0, data: fx.tail });
        } else r0 = Infinity;
      }
      for (let i = Math.max(0, ia); i < ib; i++) {
        const si = i + shift; if (si < 0 || si >= ch[0].length) continue;
        let g = 1;
        const fi = i - fadeIn0; if (fi < fadeInN) g *= Math.sin(Math.PI / 2 * (fi + 0.5) / fadeInN);
        const fo = ib - 1 - i; if (fo < fadeOutN) g *= Math.sin(Math.PI / 2 * (fo + 0.5) / fadeOutN);
        if (g0 !== 1) { const r = i - (ia + fadeInN); g *= r <= 0 ? g0 : r >= rampN ? 1 : g0 + (1 - g0) * (0.5 - 0.5 * Math.cos(Math.PI * r / rampN)); }
        if (vol) { const v = volAt(vol, si / sr); if (v) g *= Math.pow(10, v / 20); }
        if (i >= r0 && fx.dry) { for (let c = 0; c < nc; c++) out[c][i] += fx.dry[c][i - r0] * g; }
        else if (blurs && si >= bMin && si < bMax) { for (let c = 0; c < nc; c++) out[c][i] += blurRead(blurs, ch, c, si) * g; }
        else for (let c = 0; c < nc; c++) out[c][i] += ch[c][si] * g;
      }
    }
    if (edit.fadeOut > 0) {
      const n = Math.min(body, Math.round(edit.fadeOut * sr));
      for (let i = 0; i < n; i++) { const g = Math.pow(1 - (i + 1) / n, 2); for (let c = 0; c < nc; c++) out[c][body - n + i] *= g; }
    }
    if (edit.fadeIn > 0) {
      const n = Math.min(body, Math.round(edit.fadeIn * sr));
      for (let i = 0; i < n; i++) { const g = Math.pow((i + 1) / n, 2); for (let c = 0; c < nc; c++) out[c][i] *= g; }
    }
    for (const t of tails) for (let c = 0; c < nc; c++) {
      const d = t.data[Math.min(c, t.data.length - 1)], o2 = out[c];
      for (let i = 0, n = Math.min(d.length, total - t.at); i < n; i++) o2[t.at + i] += d[i];
    }
    return { channels: out, joins, ending: endTx ? endTx.type : null };
  }

  // ---------- blurring out a word ----------
  /** The ways to cover a word, for the menu. */
  const BLUR = {
    voice:   { name: 'Hide the voice', tip: 'Takes out what is in the middle (where the singer is); the music at the sides plays on' },
    bleep:   { name: 'Bleep', tip: 'The classic TV bleep over the hidden voice' },
    reverse: { name: 'Reverse', tip: 'Plays the word backwards, like a radio edit' },
    muffle:  { name: 'Muffle', tip: 'Muffles the sound, so the word can\'t be made out' },
    patch:   { name: 'Patch it over', tip: 'Puts in the same spot from the eight before, where the word isn\'t sung' },
    mute:    { name: 'Mute', tip: 'Silence for just that moment' },
  };
  /** One blurred word { s0, s1 (song seconds), type, from (song seconds the patch is taken from) } as a block of
   *  samples: covered audio over [a, a+n) that crosses in and out over R. */
  function blurBlock(ch, sr, b, beatLen) {
    if (!BLUR[b.type] || !(b.s1 > b.s0)) return null;
    const R = Math.round(0.015 * sr), n0 = ch[0].length;
    const a = Math.max(0, Math.round(b.s0 * sr) - R), e = Math.min(n0, Math.round(b.s1 * sr) + R), n = e - a; if (n <= 0) return null;
    const nc = ch.length, data = [];
    const side = i => nc > 1 ? (ch[0][i] - ch[1][i]) / 2 : 0;
    for (let c = 0; c < nc; c++) data.push(new Float32Array(n));
    if (b.type === 'voice' || b.type === 'bleep') {
      // the centre is where the singer is: keep the side (and the bass, which is centred too: a low-pass of the middle)
      let lp = 0; const k = 1 - Math.exp(-2 * Math.PI * 160 / sr);
      for (let i = Math.max(0, a - 2048); i < e; i++) { const m = nc > 1 ? (ch[0][i] + ch[1][i]) / 2 : ch[0][i]; lp += k * (m - lp);
        if (i < a) continue; const sd = side(i);
        for (let c = 0; c < nc; c++) data[c][i - a] = lp + (nc > 1 ? (c === 0 ? sd : -sd) : 0); }
      if (b.type === 'bleep') for (let i = 0; i < n; i++) { const tone = 0.22 * Math.sin(2 * Math.PI * 1000 * i / sr); for (let c = 0; c < nc; c++) data[c][i] = data[c][i] * 0.5 + tone; }
    } else if (b.type === 'reverse') {
      for (let c = 0; c < nc; c++) for (let i = 0; i < n; i++) data[c][i] = ch[c][e - 1 - i];
    } else if (b.type === 'muffle') {
      // four poles at 350 Hz, run forwards and back (no smear in time)
      const k = 1 - Math.exp(-2 * Math.PI * 350 / sr), P = Math.round(0.05 * sr);
      for (let c = 0; c < nc; c++) {
        const lo = Math.max(0, a - P), hi = Math.min(n0, e + P), tmp = new Float32Array(hi - lo);
        for (let i = lo; i < hi; i++) tmp[i - lo] = ch[c][i];
        for (let pass = 0; pass < 2; pass++) { let y1 = 0, y2 = 0; for (let i = 0; i < tmp.length; i++) { y1 += k * (tmp[i] - y1); y2 += k * (y1 - y2); tmp[i] = y2; }
          let z1 = 0, z2 = 0; for (let i = tmp.length - 1; i >= 0; i--) { z1 += k * (tmp[i] - z1); z2 += k * (z1 - z2); tmp[i] = z2; } }
        for (let i = 0; i < n; i++) data[c][i] = tmp[a - lo + i] * 1.4;
      }
    } else if (b.type === 'patch') {
      const off = Math.round(((b.from != null ? b.from : b.s0 - 8 * beatLen) - b.s0) * sr);
      for (let c = 0; c < nc; c++) for (let i = 0; i < n; i++) { const j = a + i + off; data[c][i] = j >= 0 && j < n0 ? ch[c][j] : 0; }
    } // mute: zeros
    return { a, n, R, data };
  }
  /** Song sample si of channel c with any blurred word crossed in. */
  function blurRead(blurs, ch, c, si) {
    for (const b of blurs) {
      const k = si - b.a; if (k < 0 || k >= b.n) continue;
      const w = Math.min(1, (k + 0.5) / b.R, (b.n - k - 0.5) / b.R), s = Math.sin(Math.PI / 2 * w);
      return ch[c][si] * Math.cos(Math.PI / 2 * w) + b.data[Math.min(c, b.data.length - 1)][k] * s;
    }
    return ch[c][si];
  }
  /** Add (or replace, where it overlaps) a blurred word: edited times a..b, kept in song time so it stays with the word. */
  function setBlur(edit, a, b, type, from) {
    const e = cloneEdit(edit), s0 = toSource(e, a), s1 = s0 + (b - a);
    const list = (e.blur || []).filter(x => x.s1 <= s0 || x.s0 >= s1);
    if (type) list.push({ s0, s1, type, ...(from != null ? { from } : {}) });
    list.sort((p, q) => p.s0 - q.s0);
    if (list.length) e.blur = list; else delete e.blur;
    return e;
  }
  const tailLen = (fx, beatLen) => fx.type === 'echo' ? 6 * beatLen : Math.min(4, Math.max(2.2, 6 * beatLen));
  const clampAt = (d, i) => d[i < 0 ? 0 : i >= d.length ? d.length - 1 : i];
  /** Linear read of channel d at a fractional sample position. */
  function readAt(d, pos) { const i = Math.floor(pos), f = pos - i; return clampAt(d, i) * (1 - f) + clampAt(d, i + 1) * f; }

  /** The effect that replaces n samples of the song from source sample s0 (the last beats before a join or the end).
   *  Returns { dry: channels of n samples (or null: the song plays as it is), tail: channels added from the same
   *  output sample on, running past the join (echo and reverb) }. */
  function outFx(ch, sr, type, s0, n, beatLen) {
    const bl = beatLen * sr, nc = ch.length, mk = len => { const r = []; for (let c = 0; c < nc; c++) r.push(new Float32Array(len)); return r; };
    if (type === 'stutter') {
      // repeat the 1 (the first slice of the region): 8th notes, then 16ths, then 32nds
      const beats = n / bl, base = beats >= 2 ? bl / 2 : bl / 4;
      const parts = [[0, 0.5, base], [0.5, 0.75, base / 2], [0.75, 1.01, base / 4]];
      const dry = mk(n), up = Math.round(0.0015 * sr), down = Math.round(0.004 * sr);
      for (const [pa, pb, L0] of parts) {
        const a = Math.round(pa * n), b = Math.min(n, Math.round(pb * n)), L = Math.max(up + down + 8, Math.round(L0));
        for (let i = a; i < b; i++) {
          const pos = (i - a) % L, env = Math.min(1, (pos + 0.5) / up, (Math.min(L, b - (i - pos)) - pos) / down);
          for (let c = 0; c < nc; c++) dry[c][i] = ch[c][s0 + pos] * Math.max(0, env);
        }
      }
      return { dry };
    }
    if (type === 'tapestop') {
      // the speed runs down from 1 to 0 (pitch drops with it); the last part is silent
      const dry = mk(n), stop = Math.round(n * 0.92);
      let pos = s0;
      for (let i = 0; i < n; i++) {
        const u = Math.min(1, i / stop), r = Math.pow(1 - u, 1.4);
        const g = i >= stop ? 0 : Math.min(1, (stop - i) / (0.03 * sr));
        for (let c = 0; c < nc; c++) dry[c][i] = readAt(ch[c], pos) * g;
        pos += r;
      }
      return { dry };
    }
    if (type === 'backspin') {
      // a hand on the record: a short drag, then a fast spin backwards that fades away
      const dry = mk(n), grab = Math.round(Math.min(n * 0.25, 0.18 * sr));
      let pos = s0;
      for (let i = 0; i < n; i++) {
        const v = i < grab ? 1 - 5 * (i / grab) : -4;
        const g = Math.pow(1 - i / n, 1.5);
        for (let c = 0; c < nc; c++) dry[c][i] = readAt(ch[c], pos) * g;
        pos = Math.max(1, pos + v);
      }
      return { dry };
    }
    if (type === 'reverse') {
      // the region backwards, swelling up to the join
      const dry = mk(n), up = Math.round(0.004 * sr);
      for (let c = 0; c < nc; c++) for (let i = 0; i < n; i++) {
        const g = (0.25 + 0.75 * Math.pow(i / n, 2)) * Math.min(1, (i + 0.5) / up, (n - i) / up);
        dry[c][i] = ch[c][s0 + n - 1 - i] * g;
      }
      return { dry };
    }
    if (type === 'filter') {
      // a resonant low-pass closing from 16 kHz to 200 Hz, a touch quieter at the end
      const dry = mk(n), pre = Math.round(0.02 * sr), Q = 1.6;
      for (let c = 0; c < nc; c++) {
        let x1 = 0, x2 = 0, y1 = 0, y2 = 0, b0, b1, b2, a1, a2;
        for (let i = -pre; i < n; i++) {
          if ((i + pre) % 32 === 0) {
            const u = Math.max(0, i) / n, f = Math.min(0.45 * sr, 16000 * Math.pow(200 / 16000, Math.pow(u, 0.8)));
            const w = 2 * Math.PI * f / sr, al = Math.sin(w) / (2 * Q), cs = Math.cos(w), a0 = 1 + al;
            b0 = (1 - cs) / 2 / a0; b1 = (1 - cs) / a0; b2 = b0; a1 = -2 * cs / a0; a2 = (1 - al) / a0;
          }
          const x = clampAt(ch[c], s0 + i), y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
          x2 = x1; x1 = x; y2 = y1; y1 = y;
          if (i >= 0) dry[c][i] = y * (1 - 0.3 * i / n);
        }
      }
      return { dry };
    }
    if (type === 'echo') {
      // the region plays as it is; its last beat echoes every half beat, darker each time
      const T = Math.round(tailLen({ type }, beatLen) * sr), len = n + T, tail = mk(len), d = Math.max(1, Math.round(bl / 2));
      const inA = Math.max(0, n - Math.round(bl));
      for (let c = 0; c < nc; c++) {
        const buf = new Float32Array(len), t = tail[c];
        for (let i = inA; i < n; i++) buf[i] = ch[c][s0 + i] * Math.min(1, (i - inA) / (0.004 * sr));
        let lp = 0;
        for (let i = d; i < len; i++) {
          // feedback 0.5 through a gentle low-pass
          lp += 0.35 * (buf[i - d] - lp);
          const y = lp * 0.5;
          buf[i] += y; t[i] = y * 0.75;
        }
        for (let i = len - Math.round(0.3 * sr); i < len; i++) if (i >= 0) t[i] *= (len - i) / (0.3 * sr);
      }
      return { dry: null, tail };
    }
    if (type === 'reverb') {
      // a big room fed by the region, swelling up to the join; it rings on after, then dies away
      const T = Math.round(tailLen({ type }, beatLen) * sr), len = n + T, tail = mk(len), k = sr / 44100;
      const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], aps = [556, 441, 341, 225];
      for (let c = 0; c < nc; c++) {
        const sp = c * 23, cb = combs.map(L => ({ b: new Float32Array(Math.round((L + sp) * k)), i: 0, f: 0 }));
        const ab = aps.map(L => ({ b: new Float32Array(Math.round((L + sp) * k)), i: 0 })), t = tail[c];
        for (let i = 0; i < len; i++) {
          const x = i < n ? (ch[0][s0 + i] + (nc > 1 ? ch[1][s0 + i] : ch[0][s0 + i])) * 0.5 * 0.03 * Math.pow(i / n, 1.5) : 0;
          let y = 0;
          for (const q of cb) { const o = q.b[q.i]; q.f = o * 0.75 + q.f * 0.25; q.b[q.i] = x + q.f * 0.86; if (++q.i >= q.b.length) q.i = 0; y += o; }
          for (const q of ab) { const o = q.b[q.i]; q.b[q.i] = y + o * 0.5; y = o - y; if (++q.i >= q.b.length) q.i = 0; }
          const fade = i < n ? 1 : Math.pow(1 - (i - n) / T, 2);
          t[i] = y * fade * 2.2;
        }
      }
      // the dry song thins out under the swell
      const dry = mk(n);
      for (let c = 0; c < nc; c++) for (let i = 0; i < n; i++) dry[c][i] = ch[c][s0 + i] * (1 - 0.35 * Math.pow(i / n, 2));
      return { dry, tail };
    }
    return { dry: null };
  }

  /** A WAV file (24-bit PCM) of the channels. */
  /** opts.comment: a LIST/INFO ICMT comment, written before the music (players read only the start of a file). */
  function encodeWav(channels, sr, bits = 24, opts = {}) {
    const nc = channels.length, n = channels[0].length, bps = bits / 8, data = n * nc * bps;
    const cm = opts.comment ? new TextEncoder().encode(opts.comment) : null, cmLen = cm ? cm.length + 1 : 0, cmPad = cmLen + (cmLen & 1);
    const list = cm ? 12 + 8 + cmPad : 0;   // 'LIST' size 'INFO' + 'ICMT' size text\0 (padded to even)
    const buf = new ArrayBuffer(44 + list + data), v = new DataView(buf);
    const str = (p, s) => { for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + list + data, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true); v.setUint32(24, sr, true);
    v.setUint32(28, sr * nc * bps, true); v.setUint16(32, nc * bps, true); v.setUint16(34, bits, true);
    if (cm) { str(36, 'LIST'); v.setUint32(40, list - 8, true); str(44, 'INFO'); str(48, 'ICMT'); v.setUint32(52, cmLen, true); new Uint8Array(buf, 56, cm.length).set(cm); }
    str(36 + list, 'data'); v.setUint32(40 + list, data, true);
    const max = Math.pow(2, bits - 1) - 1; let p = 44 + list;
    for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) {
      let x = Math.round(Math.max(-1, Math.min(1, channels[c][i])) * max);
      if (bits === 24) { v.setUint8(p, x & 255); v.setUint8(p + 1, (x >> 8) & 255); v.setUint8(p + 2, (x >> 16) & 255); p += 3; }
      else { v.setInt16(p, x, true); p += 2; }
    }
    return buf;
  }


  /** The sample rate written in a music file's header (WAV, FLAC, MP3, M4A, Ogg), or 0 if it can't be told.
   *  The song is decoded at this rate so a saved edit keeps the file's own rate. */
  function sampleRateOf(u) {
    const at = (p, s) => { for (let i = 0; i < s.length; i++) if (u[p + i] !== s.charCodeAt(i)) return false; return true; };
    const find = (s, from = 0, to = u.length) => { for (let i = from; i < Math.min(to, u.length - s.length); i++) if (at(i, s)) return i; return -1; };
    const ok = r => (r >= 8000 && r <= 384000 ? r : 0);
    if (at(0, 'RIFF') && at(8, 'WAVE')) {
      let o = 12; while (o + 8 <= u.length) { const sz = u[o + 4] | u[o + 5] << 8 | u[o + 6] << 16 | u[o + 7] << 24; if (at(o, 'fmt ')) return ok((u[o + 12] | u[o + 13] << 8 | u[o + 14] << 16 | u[o + 15] << 24) >>> 0); o += 8 + sz + (sz & 1); }
      return 0;
    }
    let o = 0;
    if (at(0, 'ID3')) o = 10 + ((u[6] & 127) << 21 | (u[7] & 127) << 14 | (u[8] & 127) << 7 | (u[9] & 127));
    if (at(o, 'fLaC')) return ok(u[o + 18] << 12 | u[o + 19] << 4 | u[o + 20] >> 4);
    if (at(0, 'OggS')) { if (find('OpusHead', 0, 512) >= 0) return 48000; const v = find('\x01vorbis', 0, 512); return v < 0 ? 0 : ok((u[v + 12] | u[v + 13] << 8 | u[v + 14] << 16 | u[v + 15] << 24) >>> 0); }
    if (at(4, 'ftyp')) {
      for (const tag of ['mp4a', 'alac', 'fLaC']) { const q = find(tag, 8); if (q > 0 && at(q - 4 + 4, tag) && q > 4) { const r = u[q + 28] << 8 | u[q + 29]; if (ok(r)) return r < 32000 && tag === 'mp4a' ? r * 2 : r; } }
      return 0;
    }
    const rates = [[11025, 12000, 8000], 0, [22050, 24000, 16000], [44100, 48000, 32000]];
    for (let i = o; i < Math.min(u.length - 4, o + 65536); i++) {
      if (u[i] !== 0xFF || (u[i + 1] & 0xE0) !== 0xE0) continue;
      const ver = (u[i + 1] >> 3) & 3, layer = (u[i + 1] >> 1) & 3, sri = (u[i + 2] >> 2) & 3, bri = u[i + 2] >> 4;
      if (ver === 1 || !layer || sri === 3 || bri === 15 || !bri) continue;
      return rates[ver][sri];
    }
    return 0;
  }

  return { BLUR, setBlur, blurBlock, TX, joinKey, txOf, setTx, outFx, sampleRateOf, whole, cloneEdit, length, isWhole, tidy, copyRange, cut, insert, move, repeat, fadeEnding, fadeStart, setVolume, volAt, offsets, toSource, deriveMap, attackNear, render, encodeWav };
}));
