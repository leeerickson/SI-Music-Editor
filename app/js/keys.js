/* SI Music Editor: keys. Which key each count of 8 is in, where the song changes key, and whether a join between two
 * pieces of the song will sound like a sudden key change (or a tempo jump). Pure functions, shared with the tests.
 *
 *  chroma(ch, sr, beats)       12 pitch-class strengths for every beat (C = 0 ... B = 11)
 *  keyOf(c12)                  best of the 24 major and minor keys (Krumhansl-Kessler profiles), with a confidence
 *  sections(map, chroma)       the key of every count of 8, smoothed, and the song's main key
 *  checkJoins(...)             for every join of an edit: do the two sides match in harmony and tempo?
 *  anotherSpot(...)            the same edit, with one join moved a few 8-counts earlier or later to a spot that matches
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./counts.js'), require('./edit.js'));
  else root.Keys = factory(root.Counts, root.Edit);
}(typeof self !== 'undefined' ? self : this, function (Counts, Edit) {
  'use strict';
  const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  // the usual spelling of each key: D♭ major (not C♯, seven sharps), G♯ minor (not A♭, seven flats)
  const MAJ_N = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'], MIN_N = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'B♭', 'B'];
  const spell = k => (k < 12 ? MAJ_N : MIN_N)[k % 12];
  const keyName = k => k < 0 ? '' : `${spell(k)} ${k < 12 ? 'major' : 'minor'}`;
  const short = k => k < 0 ? '' : `${spell(k)}${k < 12 ? '' : 'm'}`;

  function fftOf(n) {
    const lv = Math.log2(n) | 0, rev = new Uint32Array(n), cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < lv; b++) r |= ((i >> b) & 1) << (lv - 1 - b); rev[i] = r; }
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
    return (re, im) => {
      for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let size = 2; size <= n; size <<= 1) {
        const h = size >> 1, step = n / size;
        for (let i = 0; i < n; i += size) for (let j = i, k = 0; j < i + h; j++, k += step) {
          const l = j + h, tr = re[l] * cos[k] + im[l] * sin[k], ti = -re[l] * sin[k] + im[l] * cos[k];
          re[l] = re[j] - tr; im[l] = im[j] - ti; re[j] += tr; im[j] += ti;
        }
      }
    };
  }

  /** Chroma for every beat (beat i = from beat i to beat i+1): 12 numbers per beat in one Float32Array. */
  function chroma(ch, sr, beats) {
    // mono at about 11 kHz (a box filter is enough: only 65 Hz to 2.1 kHz is used)
    const k = Math.max(1, Math.round(sr / 11025)), r = sr / k, n = Math.floor(ch[0].length / k), x = new Float32Array(n);
    for (let i = 0; i < n; i++) { let s = 0; for (const d of ch) for (let j = i * k; j < i * k + k; j++) s += d[j]; x[i] = s / (k * ch.length); }
    const N = 4096, H = 1024, fft = fftOf(N), win = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    const re = new Float64Array(N), im = new Float64Array(N), fr = new Float64Array(12), mag = new Float64Array(N / 2);
    const spectrum = p => { for (let i = 0; i < N; i++) { re[i] = x[p + i] * win[i]; im[i] = 0; } fft(re, im); for (let b = 0; b < N / 2; b++) mag[b] = Math.sqrt(re[b] * re[b] + im[b] * im[b]); };
    // tuning: songs aren't always at A = 440 Hz. Where do the strong peaks sit between the semitones?
    let cx = 0, cy = 0;
    const step = Math.max(H, Math.floor((n - N) / 400 / H) * H);
    for (let p = 0; p + N <= n; p += step) {
      spectrum(p);
      let mx = 0; for (let b = 3; b < N / 2; b++) mx = Math.max(mx, mag[b]);
      if (mx < 1e-3) continue;
      for (let b = 3; b < N / 2 - 1; b++) {
        const f = b * r / N; if (f < 100 || f > 2000) continue;
        if (mag[b] < 0.1 * mx || mag[b] < mag[b - 1] || mag[b] < mag[b + 1]) continue;
        const a0 = Math.log(mag[b - 1] + 1e-12), a1 = Math.log(mag[b] + 1e-12), a2 = Math.log(mag[b + 1] + 1e-12);
        const fp = (b + 0.5 * (a0 - a2) / (a0 - 2 * a1 + a2 || 1e-12)) * r / N, m = 69 + 12 * Math.log2(fp / 440);
        const ang = 2 * Math.PI * (m - Math.round(m)), wgt = mag[b];
        cx += wgt * Math.cos(ang); cy += wgt * Math.sin(ang);
      }
    }
    const tuning = cx || cy ? Math.atan2(cy, cx) / (2 * Math.PI) : 0;   // semitones, -0.5 .. 0.5
    const pc = new Int8Array(N / 2).fill(-1);
    for (let b = 1; b < N / 2; b++) { const f = b * r / N; if (f >= 98 && f <= 2100) pc[b] = ((Math.round(69 + 12 * Math.log2(f / 440) - tuning) % 12) + 12) % 12; }
    // the bass line on its own (40-200 Hz): it usually plays the chord's root, which tells F (F A C) from Am (A C E)
    const pcB = new Int8Array(N / 2).fill(-1);
    for (let b = 1; b < N / 2; b++) { const f = b * r / N; if (f >= 40 && f < 200) pcB[b] = ((Math.round(69 + 12 * Math.log2(f / 440) - tuning) % 12) + 12) % 12; }
    const nb = beats.length, out = new Float32Array(nb * 12), cnt = new Float32Array(nb), bass = new Float32Array(nb * 12), cntB = new Float32Array(nb), frB = new Float64Array(12);
    out.tuning = tuning; out.bass = bass;
    let bi = 0;
    for (let p = 0; p + N <= n; p += H) {
      const tc = (p + N / 2) / r;
      while (bi + 1 < nb && beats[bi + 1] <= tc) bi++;
      if (tc < beats[0] || (bi === nb - 1 && tc > beats[nb - 1] + 1)) continue;
      spectrum(p); fr.fill(0);
      for (let b = 1; b < N / 2; b++) if (pc[b] >= 0) fr[pc[b]] += mag[b];
      let mx = 0; for (let q = 0; q < 12; q++) mx = Math.max(mx, fr[q]);
      if (mx < 1e-4) continue;                                  // silence says nothing about the key
      for (let q = 0; q < 12; q++) out[bi * 12 + q] += fr[q] / mx;
      cnt[bi]++;
      frB.fill(0); for (let b = 1; b < N / 2; b++) if (pcB[b] >= 0) frB[pcB[b]] += mag[b] * mag[b];
      let mb = 0, tb = 0; for (let q = 0; q < 12; q++) { mb = Math.max(mb, frB[q]); tb += frB[q]; }
      if (mb > 1e-6 && mb > 0.2 * tb) { for (let q = 0; q < 12; q++) bass[bi * 12 + q] += frB[q] / mb; cntB[bi]++; }   // only a clear bass note
    }
    for (let i = 0; i < nb; i++) if (cnt[i]) for (let q = 0; q < 12; q++) out[i * 12 + q] /= cnt[i];
    for (let i = 0; i < nb; i++) if (cntB[i]) for (let q = 0; q < 12; q++) bass[i * 12 + q] /= cntB[i];
    return out;
  }
  /** Sum of the chroma of beats a..b-1. */
  function sum(cr, a, b) { const s = new Float64Array(12); for (let i = Math.max(0, a); i < b && i * 12 < cr.length; i++) for (let q = 0; q < 12; q++) s[q] += cr[i * 12 + q]; return s; }
  function corr(a, b) {
    let ma = 0, mb = 0; for (let q = 0; q < 12; q++) { ma += a[q]; mb += b[q]; } ma /= 12; mb /= 12;
    let sab = 0, saa = 0, sbb = 0; for (let q = 0; q < 12; q++) { const x = a[q] - ma, y = b[q] - mb; sab += x * y; saa += x * x; sbb += y * y; }
    return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0;
  }
  /** The best key for 12 chroma numbers: { key (0-11 major, 12-23 minor, -1 none), score, margin }. */
  function keyOf(c) {
    let tot = 0; for (let q = 0; q < 12; q++) tot += c[q];
    if (tot <= 0) return { key: -1, score: 0, margin: 0 };
    const sc = [];
    for (let k = 0; k < 24; k++) { const prof = k < 12 ? MAJ : MIN, rot = new Float64Array(12); for (let q = 0; q < 12; q++) rot[q] = prof[((q - k) % 12 + 12) % 12]; sc.push(corr(c, rot)); }
    let best = 0; for (let k = 1; k < 24; k++) if (sc[k] > sc[best]) best = k;
    let second = -1; for (let k = 0; k < 24; k++) if (k !== best && (second < 0 || sc[k] > sc[second])) second = k;
    return { key: best, score: sc[best], margin: sc[best] - sc[second] };
  }
  /** Keys a listener hears as "the same place": the same key or its relative major / minor. */
  /** Only a clear answer counts: a lot of music, drums and pads especially, doesn't say its key. */
  const sure = r => (r.score >= 0.5 && r.margin >= 0.04 ? r.key : -1);
  /** Keys close enough that a short wobble between them isn't a key change: related, or a fifth apart. */
  const close = (a, b) => related(a, b) || (a >= 0 && b >= 0 && (a < 12) === (b < 12) && [5, 7].includes(((a - b) % 12 + 12) % 12));
  const related = (a, b) => a === b || (a < 12 && b === 12 + (a + 9) % 12) || (b < 12 && a === 12 + (b + 9) % 12);

  /** The key of every count of 8 (smoothed so one odd 8 doesn't count as a key change), and the song's key. */
  function sections(map, cr) {
    const lay = Counts.layout(map), P = lay.P, B = map.beats, starts = [];
    for (let i = 0; i < B.length; i++) if (lay.count[i] === 1 || i === 0) starts.push(i);
    // each 8 is judged with its neighbours (one 8 is often just two chords)
    // (and only a clear answer counts: a lot of music, drums and pads especially, doesn't say its key)
    const raw = starts.map((s, j) => sure(keyOf(sum(cr, starts[Math.max(0, j - 1)], starts[j + 2] ?? B.length))));
    // a key holds until two 8s in a row agree on a new one
    const key = raw.slice();
    for (let j = 1; j < key.length; j++) {
      if (key[j] < 0) { key[j] = key[j - 1]; continue; }
      if (key[j - 1] < 0) continue;
      if (key[j] === key[j - 1] || close(key[j], key[j - 1])) { key[j] = key[j - 1]; continue; }
      const nx = raw[j + 1];
      if (nx != null && (nx === raw[j] || related(nx, raw[j])) && !close(nx, key[j - 1])) continue;
      key[j] = key[j - 1];
    }
    // a key change only counts if the music stays there for at least three 8-counts
    for (let j = 1; j < key.length;) {
      let e = j; while (e < key.length && key[e] === key[j]) e++;
      if (key[j] !== key[j - 1] && e - j < 3 && e < key.length) for (let q = j; q < e; q++) key[q] = key[j - 1];
      j = e;
    }
    // the song's key: the key it spends longest in, or the whole song's chroma if no 8 is clear
    const time = new Map(); key.forEach(k => k >= 0 && time.set(k, (time.get(k) || 0) + 1));
    let song = -1, most = 0; for (const [k, v] of time) if (v > most) { most = v; song = k; }
    if (song < 0) song = sure(keyOf(sum(cr, 0, B.length)));
    return { starts, key, raw, song, P };
  }

  /** Harmony and tempo of the 8 beats before and after each join of an edit, against how much the song itself
   *  changes from one 8-count to the next. Returns [{ t, keyA, keyB, sim, tempo (ratio), clash, jump }]. */
  const limits = new WeakMap();   // chroma -> the song's own 8-to-8 limit (it's the same for every edit)
  function checkJoins(src, cr, edit) {
    const B = src.beats, P = src.meter === 3 ? 6 : 8, o = Edit.offsets(edit);
    const idx = t => { let lo = 0, hi = B.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (B[m] < t - 1e-6) lo = m + 1; else hi = m; } return lo; };
    // what's normal for this song: the harmony from one 8 to the next
    const W = 2 * P;   // two 8-counts each side
    const cached = limits.get(cr);
    if (cached && cached.beats === B) var limit = cached.limit; else {
    const norm = [];
    for (let i = W; i + W <= B.length; i += P) norm.push(corr(sum(cr, i - W, i), sum(cr, i, i + W)));
    norm.sort((a, b) => a - b);
    const low = norm.length ? norm[Math.floor(norm.length * 0.1)] : 0.5;
    limit = Math.min(0.55, low - 0.05);
    limits.set(cr, { beats: B, limit });
    }
    const ibi = (a, b) => { a = Math.max(1, a); b = Math.min(B.length - 1, b); return b > a ? (B[b] - B[a]) / (b - a) : 0; };
    const out = [];
    for (let k = 1; k < edit.segs.length; k++) {
      const e = idx(edit.segs[k - 1].t1), s = idx(edit.segs[k].t0);
      const ca = sum(cr, e - W, e), cb = sum(cr, s, s + W), ka = sure(keyOf(ca)), kb = sure(keyOf(cb));
      const sim = corr(ca, cb), ta = ibi(e - P, e), tb = ibi(s, s + P), ratio = ta && tb ? tb / ta : 1;
      out.push({ t: o[k], index: k, keyA: ka, keyB: kb, sim: +sim.toFixed(3), limit: +limit.toFixed(3), tempo: +ratio.toFixed(4),
        clash: sim < limit && !(ka >= 0 && related(ka, kb)), jump: Math.abs(ratio - 1) > 0.03 });
    }
    return out;
  }

  /** The same edit with join k (between piece k-1 and piece k) moved by whole 8-counts, both sides together, so the
   *  same amount of music is cut, moved or repeated: the nearest spot (up to 4 8-counts away) that sounds right.
   *  `skip` lists shifts already tried. Returns { edit, shift } or null. */
  function anotherSpot(src, cr, edit, k, skip = [], opts = {}) {
    const B = src.beats, P = Counts.layout(src).P, A = edit.segs[k - 1], Bs = edit.segs[k];
    const idx = t => { let lo = 0, hi = B.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (B[m] < t - 1e-6) lo = m + 1; else hi = m; } return Math.abs(B[lo] - t) < 1e-4 ? lo : -1; };
    const e = idx(A.t1), s = idx(Bs.t0);
    if (e < 0 || s < 0) return null;
    const tries = [];
    for (let d = 1; d <= 4; d++) tries.push(d, -d);
    let best = null;
    for (const d of tries) {
      if (skip.includes(d)) continue;
      const e2 = e + d * P, s2 = s + d * P;
      if (e2 < 1 || s2 < 0 || e2 >= B.length || s2 >= B.length) continue;
      const t1 = B[e2], t0 = B[s2];
      if (t1 <= A.t0 + 1e-6 || t0 >= Bs.t1 - 1e-6) continue;
      const ed = Edit.cloneEdit(edit); ed.segs[k - 1].t1 = t1; ed.segs[k].t0 = t0;
      if (ed.segs.length !== Edit.tidy(ed.segs.map(x => ({ ...x }))).length) continue;   // would undo the edit
      const j = checkJoins(src, cr, ed)[k - 1];
      if (j.clash || j.jump) continue;
      const score = j.sim - 0.02 * Math.abs(d) - (opts.cost ? 0.05 * opts.cost(ed) : 0);   // opts.cost: music theory
      if (!best || score > best.score) best = { edit: ed, shift: d, score };
    }
    return best && { edit: best.edit, shift: best.shift };
  }

  return { NAMES, fftOf, keyName, short, chroma, keyOf, related, close, sections, checkJoins, anotherSpot, corr, sum };
}));
