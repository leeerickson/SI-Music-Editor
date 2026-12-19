/* SI Music Editor: sections and "fit to a length". Pure functions, shared with the tests.
 *
 *  energy(ch, sr, beats)          loudness and bass of every beat
 *  detect(map, chroma, energy)    the song's sections, in whole 8-counts: [{ t, label }] (source seconds)
 *  list(map, sections)            sections as beat ranges with their names numbered (Verse 1, Verse 2...)
 *  fit(...)                       edits of the song that come close to a run time, best first
 *
 * Sections are kept in source seconds (the 1 they start on), so they survive count fixes and edits.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./counts.js'), require('./edit.js'), require('./keys.js'));
  else root.Sections = factory(root.Counts, root.Edit, root.Keys);
}(typeof self !== 'undefined' ? self : this, function (Counts, Edit, Keys) {
  'use strict';
  const NAMES = ['Intro', 'Verse', 'Pre-chorus', 'Chorus', 'Bridge', 'Break', 'Instrumental', 'Drop', 'Outro'];

  /** Loudness (dB), how much of it is bass (below ~150 Hz, dB relative to the whole) and the sound's colour
   *  (TB log band levels from 80 Hz up, for telling a full chorus from a thin verse) for every beat. */
  const TB = 16;
  function energy(ch, sr, beats) {
    const n = ch[0].length, a = Math.exp(-2 * Math.PI * 150 / sr), db = [], low = [];
    let lp = 0, bi = 0, s = 0, sl = 0, c = 0;
    const flush = () => { db.push(c ? 10 * Math.log10(s / c + 1e-10) : -100); low.push(c ? 10 * Math.log10((sl + 1e-12) / (s + 1e-10)) : -30); s = sl = c = 0; };
    const start = Math.max(0, Math.round(beats[0] * sr));
    for (let i = 0; i < start; i++) { let v = 0; for (const d of ch) v += d[i]; lp = a * lp + (1 - a) * v / ch.length; }
    for (let i = start; i < n; i++) {
      let v = 0; for (const d of ch) v += d[i]; v /= ch.length;
      lp = a * lp + (1 - a) * v;
      if (bi + 1 < beats.length && i >= beats[bi + 1] * sr) { flush(); bi++; }
      if (i % 4 === 0) { s += v * v; sl += lp * lp; c++; }
    }
    flush(); while (db.length < beats.length) { db.push(-100); low.push(-30); }
    return { db, low, tim: colour(ch, sr, beats) };
  }
  /** TB band levels (dB) per beat, from short spectra. */
  function colour(ch, sr, beats) {
    const N = sr > 30000 ? 2048 : 1024, H = N, fft = Keys.fftOf(N), nb = beats.length, out = new Float32Array(nb * TB), cnt = new Float32Array(nb);
    const top = Math.min(11000, sr / 2.2), edges = []; for (let q = 0; q <= TB; q++) edges.push(Math.round(80 * Math.pow(top / 80, q / TB) * N / sr));
    const re = new Float64Array(N), im = new Float64Array(N), band = new Float64Array(TB), n = ch[0].length;
    let bi = 0;
    for (let p = Math.max(0, Math.round(beats[0] * sr)); p + N <= n; p += H) {
      const tc = (p + N / 2) / sr;
      while (bi + 1 < nb && beats[bi + 1] <= tc) bi++;
      if (bi === nb - 1 && tc > beats[nb - 1] + 1) break;
      for (let i = 0; i < N; i++) { let v = 0; for (const d of ch) v += d[p + i]; re[i] = v / ch.length * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); im[i] = 0; }
      fft(re, im); band.fill(0);
      for (let q = 0; q < TB; q++) for (let k = edges[q]; k < Math.max(edges[q] + 1, edges[q + 1]); k++) band[q] += re[k] * re[k] + im[k] * im[k];
      for (let q = 0; q < TB; q++) out[bi * TB + q] += 10 * Math.log10(band[q] + 1e-10);
      cnt[bi]++;
    }
    for (let i = 0; i < nb; i++) for (let q = 0; q < TB; q++) out[i * TB + q] = cnt[i] ? out[i * TB + q] / cnt[i] : (i ? out[(i - 1) * TB + q] : -100);
    return out;
  }

  /** The song's 8-counts: the beat each starts on (a pickup joins the first). */
  function eights(map) {
    const lay = Counts.layout(map), st = [];
    for (let i = 0; i < map.beats.length; i++) if (lay.count[i] === 1 && lay.phrase[i] >= 0) st.push(i);
    if (!st.length || st[0] !== 0) { if (st.length && st[0] < lay.P) st[0] = 0; else st.unshift(0); }
    // a stub of a few beats after the last full 8 (a held last chord, one beat too many in the fade) joins that 8,
    // so it can't throw out how the whole song is cut up
    if (st.length > 1 && map.beats.length - st[st.length - 1] < Math.ceil(lay.P / 2)) st.pop();
    return st;
  }

  /** What every 8-count sounds like: its chords beat by beat (so the same progression in the same order matches),
   *  its colour, loudness and bass. */
  function features(map, chroma, en) {
    const st = eights(map), B = map.beats.length, P = Counts.layout(map).P;
    return st.map((s, j) => {
      const e = st[j + 1] ?? B, c = Keys.sum(chroma, s, e), seq = new Float64Array(P * 12), tim = new Float64Array(TB);
      for (let k = 0; k < P && s + k < e; k++) {
        const i = s + k; let m = 0, nn = 0;
        for (let q = 0; q < 12; q++) m += chroma[i * 12 + q] || 0; m /= 12;
        for (let q = 0; q < 12; q++) { const v = (chroma[i * 12 + q] || 0) - m; seq[k * 12 + q] = v; nn += v * v; }
        nn = Math.sqrt(nn) || 1; for (let q = 0; q < 12; q++) seq[k * 12 + q] /= nn;
      }
      let d = 0, l = 0, k = 0;
      for (let i = s; i < e; i++) if (en.db[i] > -90) { d += en.db[i]; l += en.low[i]; k++; if (en.tim) for (let q = 0; q < TB; q++) tim[q] += en.tim[i * TB + q]; }
      if (k) for (let q = 0; q < TB; q++) tim[q] /= k;
      // colour = shape of the spectrum (the level is counted on its own)
      let tm = 0; for (let q = 0; q < TB; q++) tm += tim[q]; tm /= TB; for (let q = 0; q < TB; q++) tim[q] -= tm;
      let br = 0, bw = 0; for (let q = 0; q < TB; q++) { const w = Math.pow(10, (tim[q]) / 20); br += q * w; bw += w; }
      return { s, e, c, seq, tim, db: k ? d / k : -100, low: k ? l / k : -30, bright: bw ? br / bw : 0 };
    });
  }
  const cos = (a, b) => { let ab = 0, aa = 0, bb = 0; for (let i = 0; i < a.length; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; } return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0; };
  const dist = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return Math.sqrt(s / a.length); };

  /** How alike every two 8-counts are, 0..1: S (as heard), R (rank in this song: 0.9 = more alike than 90% of
   *  the pairs, so a song that is one groove all through still shows which parts come back) and T (only the sound:
   *  instruments and loudness; chords change every 8 inside a section, the band changes at its edges). */
  function similarity(F) {
    const n = F.length, td = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) td.push(dist(F[i].tim, F[j].tim));
    td.sort((p, q) => p - q);
    const tScale = Math.max(0.5, td[Math.floor(td.length / 2)] || 1);
    const S = F.map(() => new Float64Array(n)), T = F.map(() => new Float64Array(n));
    const vals = [];
    for (let i = 0; i < n; i++) for (let j = i; j < n; j++) {
      const h = Math.max(0, cos(F[i].seq, F[j].seq)), t = Math.exp(-dist(F[i].tim, F[j].tim) / tScale), d = Math.exp(-Math.abs(F[i].db - F[j].db) / 4);
      S[i][j] = S[j][i] = 0.55 * h + 0.3 * t + 0.15 * d;
      T[i][j] = T[j][i] = 0.65 * t + 0.35 * d;
      if (j > i) vals.push(S[i][j]);
    }
    vals.sort((p, q) => p - q);
    const rank = v => { let lo = 0, hi = vals.length; while (lo < hi) { const m = (lo + hi) >> 1; if (vals[m] < v) lo = m + 1; else hi = m; } return vals.length ? lo / vals.length : 0; };
    const R = S.map((row, i) => row.map((v, j) => (i === j ? 1 : rank(v))));
    return { S, R, T };
  }

  /** The words sung in every 8-count, and which lines come back later in the song (choruses repeat their words,
   *  verses don't). lyrics = [{ t (song seconds), text }]. */
  function wordsOf(F, map, lyrics) {
    if (!lyrics || !lyrics.length) return null;
    const norm = s => String(s).toLowerCase().replace(/[^a-z0-9\u00c0-\u024f\u0400-\u04ff ]+/g, '').replace(/\s+/g, ' ').trim();
    const B = map.beats, startT = j => (j === 0 ? -Infinity : B[F[j].s]), endT = j => (j + 1 < F.length ? B[F[j + 1].s] : Infinity);
    const per = F.map(() => []), times = new Map();
    // the same line sung again counts as the same line even when it was written down a little differently (lyrics
    // written from the singing mishear a word here and there): lines sharing most of their words are one line
    const seen = [];
    // (the same words in the same order: the longest run of shared words, in order, is at least 70% of the longer line)
    const lcs = (a, b) => { let prev = new Array(b.length + 1).fill(0); for (const x of a) { const cur = [0]; for (let j = 0; j < b.length; j++) cur.push(x === b[j] ? prev[j] + 1 : Math.max(prev[j + 1], cur[j])); prev = cur; } return prev[b.length]; };
    const keyOf = w => {
      const ws = w.split(' ');
      if (ws.length >= 3) for (const k of seen) if (lcs(ws, k.ws) >= 0.7 * Math.max(ws.length, k.ws.length)) return k.key;
      seen.push({ ws, key: w }); return w;
    };
    for (const l of lyrics) {
      const w0 = norm(l.text); if (!w0) continue;
      const w = keyOf(w0);
      // a line sung just before the 1 (a pickup) belongs to the 8 it leads into
      const t = l.t + 0.25 * (B.length > 1 ? (B[B.length - 1] - B[0]) / (B.length - 1) : 0.5);
      let j = 0; while (j + 1 < F.length && t >= startT(j + 1)) j++;
      if (t < endT(j)) { per[j].push(w); times.set(w, (times.get(w) || 0) + 1); }
    }
    if (!per.some(x => x.length)) return null;
    return per.map(ws => ({ sung: ws.length > 0, lines: ws, rep: ws.length ? ws.filter(w => times.get(w) > 1).length / ws.length : 0 }));
  }

  /** Find the sections: split the song at whole 8-counts where the music changes or where a passage that comes back
   *  starts or ends (most sections are 2, 4 or 8 eights), group the sections that come back, and name them from what
   *  they do in the song. opts.lyrics (timed lines) helps: a chorus comes back with the same words, a verse with new
   *  ones, and an instrumental has none. Returns [{ t, label }]. */
  function detect(map, chroma, en, opts = {}) {
    const F = features(map, chroma, en), n = F.length;
    if (n < 3) return [{ t: 0, label: 'Song' }];
    const { S, R, T } = similarity(F), W = wordsOf(F, map, opts.lyrics);
    const at = (M, i, j) => (i >= 0 && j >= 0 && i < n && j < n ? M[i][j] : 0);
    // 1) where the band changes: the eights just before b sound unlike those just after (a checkerboard look)
    const change = new Float64Array(n + 1);
    for (let b = 1; b < n; b++) {
      let x = 0, w = 0, k = 0, kw = 0;
      for (let p = Math.max(0, b - 2); p < b; p++) for (let q = b; q < Math.min(n, b + 2); q++) { x += T[p][q]; k++; }
      for (const [p, q] of [[b - 2, b - 1], [b, b + 1]]) if (p >= 0 && q < n) { w += T[p][q]; kw++; }
      change[b] = Math.max(0, (kw ? w / kw : 1) - x / k);
    }
    // 2) where what the music repeats changes: the eights just before b come back in other places than the eights
    //    just after (a verse is like the other verses, a chorus like the other choruses), compared over 2 and 4 eights
    const rep = new Float64Array(n + 1);
    const pearson = (x, y) => { const m = x.length; let mx = 0, my = 0; for (let i = 0; i < m; i++) { mx += x[i]; my += y[i]; } mx /= m; my /= m; let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < m; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; } return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0; };
    for (let b = 1; b < n; b++) {
      let sum = 0, k = 0;
      for (const w of [2, 4]) {
        if (b - w < 0 && b + w > n) continue;
        const lo = Math.max(0, b - w), hi = Math.min(n, b + w), x = [], y = [];
        for (let j = 0; j < n; j++) {
          if (j >= lo - 1 && j < hi + 1) continue;
          let l = 0, r = 0; for (let i = lo; i < b; i++) l += R[i][j]; for (let i = b; i < hi; i++) r += R[i][j];
          x.push(l / (b - lo)); y.push(r / (hi - b));
        }
        if (x.length >= 4) { sum += (1 - pearson(x, y)) / 2; k++; }
      }
      rep[b] = k ? sum / k : 0;
    }
    //    and where a run of alike eights (a stripe in the picture of the song) begins or ends at b and somewhere else
    const stripe = new Float64Array(n + 1);
    for (let b = 1; b < n; b++) {
      let sum = 0;
      for (let j = 0; j < n; j++) {
        if (Math.abs(j - b) < 2) continue;
        const on = Math.min(at(R, b, j), at(R, b + 1, j + 1)), before = at(R, b - 1, j - 1);
        const end = Math.min(at(R, b - 1, j - 1), at(R, b - 2, j - 2)), after = at(R, b, j);
        sum += Math.max(0, on - before - 0.15) + Math.max(0, end - after - 0.15);
      }
      stripe[b] = sum;
    }
    const norm = a => { let m = 0; for (const v of a) m = Math.max(m, v); return m > 0 ? a.map(v => v / m) : a; };
    const cN = norm(change), rN = (r1 => norm(rep).map((v, i) => 0.5 * v + 0.5 * r1[i]))(norm(stripe));
    // 3) words: the chorus's lines starting, or singing starting / stopping
    const wb = new Float64Array(n + 1);
    if (W) for (let b = 1; b < n; b++) {
      const p = W[b - 1], q = W[b];
      if (p.sung !== q.sung) wb[b] = 0.6;
      else if (p.sung && Math.abs(p.rep - q.rep) >= 0.5) wb[b] = 0.8;
      else if (p.sung && q.sung && p.rep > 0.5 && q.rep > 0.5 && p.lines[0] !== q.lines[0] && W.some((x, j) => j !== b && x.lines[0] === q.lines[0] && j > 0 && W[j - 1].lines[0] !== q.lines[0] && W[j - 1].rep < 0.5)) wb[b] = 0.5;   // a chorus's first line
    }
    // another piece starting (a recital medley): the tempo is a new one and stays there, or the music stopped just before
    const piece = new Float64Array(n + 1), B = map.beats;
    const beatLen = (a, b) => { const v = []; for (let i = F[a].s; i + 1 < B.length && i < F[b - 1].e; i++) v.push(B[i + 1] - B[i]); v.sort((p, q) => p - q); return v[v.length >> 1] || 0.5; };
    const levels = en.db.filter(v => v > -90).sort((p, q) => p - q), usual = levels[levels.length >> 1] ?? -20;
    for (let b = 1; b < n; b++) {
      if (b >= 2 && b + 2 <= n && Math.abs(Math.log(beatLen(b - 2, b) / beatLen(b, b + 2))) > 0.13) piece[b] = 0.8;
      const s = F[b].s; let low = 0; for (let i = Math.max(0, s - 2); i < s; i++) low = Math.min(low, en.db[i] - usual);
      if (low < -28) piece[b] = Math.max(piece[b], 0.8);
    }
    // a slow change shows at several eights in a row: only the middle of it counts
    for (let b = 1; b < n; b++) if (piece[b]) { let e = b; while (e + 1 < n && piece[e + 1]) e++; const m = (b + e) >> 1; for (let i = b; i <= e; i++) if (i !== m) piece[i] = 0; b = e; }
    const bound = b => (b <= 0 || b >= n ? 0 : 0.55 * cN[b] + 0.45 * rN[b] + wb[b] + piece[b]);
    // 4) the best cut into sections: strong boundaries, sections of 2, 4 or 8 eights preferred
    const shape = { 1: -0.25, 2: 0.05, 3: -0.12, 4: 0.12, 5: -0.15, 6: -0.02, 7: -0.15, 8: 0.06 };
    const best = new Float64Array(n + 1).fill(-Infinity), from = new Int32Array(n + 1);
    best[0] = 0;
    for (let b = 1; b <= n; b++) for (let L = 1; L <= 8 && L <= b; L++) {
      const a = b - L, lastBit = b === n && L < 2 ? 0.2 : 0;   // a short tag at the very end is fine
      const sc = best[a] + bound(a) - 0.32 + (shape[L] ?? -0.2) + lastBit;
      if (sc > best[b]) { best[b] = sc; from[b] = a; }
    }
    const segs = []; for (let b = n; b > 0; b = from[b]) segs.unshift([from[b], b]);
    // a few beats left after the last whole 8 (the last chord ringing) belong to the section before them
    const P = Counts.layout(map).P;
    if (segs.length > 1 && segs[segs.length - 1][1] - segs[segs.length - 1][0] === 1 && F[n - 1].e - F[n - 1].s < P / 2) segs.splice(-2, 2, [segs[segs.length - 2][0], n]);
    // 5) group the sections that come back: compare them eight by eight from their starts (or their ends)
    const alike = (p, q) => {
      const lp = p[1] - p[0], lq = q[1] - q[0], L = Math.min(lp, lq);
      if (L / Math.max(lp, lq) < 0.5) return 0;
      let s0 = 0, s1 = 0;
      for (let i = 0; i < L; i++) { s0 += R[p[0] + i][q[0] + i]; s1 += R[p[1] - 1 - i][q[1] - 1 - i]; }
      return Math.max(s0, s1) / L;
    };
    const group = new Int32Array(segs.length).fill(-1), members = [];
    for (let i = 0; i < segs.length; i++) {
      let bg = -1, bs = 0;
      for (let g = 0; g < members.length; g++) { const s = members[g].reduce((t, m) => t + alike(segs[i], segs[m]), 0) / members[g].length; if (s > bs) { bs = s; bg = g; } }
      if (bg >= 0 && bs > 0.8) { group[i] = bg; members[bg].push(i); } else { group[i] = members.length; members.push([i]); }
    }
    // the same words in two places make them the same part, whatever the band plays under them
    const linesOf = ([a, b]) => { const s = new Set(); if (W) for (let i = a; i < b; i++) for (const l of W[i].lines) s.add(l); return s; };
    if (W) for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
      if (group[i] === group[j]) continue;
      const A = linesOf(segs[i]), Bs = linesOf(segs[j]); if (A.size < 2 || Bs.size < 2) continue;
      let both = 0; for (const l of A) if (Bs.has(l)) both++;
      if (both / Math.min(A.size, Bs.size) >= 0.6 && alike(segs[i], segs[j]) > 0.55) { const from = group[j], to = group[i]; for (let k = 0; k < segs.length; k++) if (group[k] === from) group[k] = to; }
    }
    // 6) name them from what they do
    const ns = segs.length;
    const info = segs.map(([a, b], i) => {
      let db = 0, br = 0, sung = 0, rp = 0, k = 0;
      for (let e = a; e < b; e++) { db += F[e].db; br += F[e].bright; if (W) { sung += W[e].sung ? 1 : 0; rp += W[e].rep; } k++; }
      return { i, a, b, g: group[i], db: db / k, bright: br / k, sung: W ? sung / k : null, rep: W ? rp / Math.max(1, sung) : 0 };
    });
    const mean = f => info.reduce((s, x) => s + f(x), 0) / ns, sd = f => { const m = mean(f); return Math.sqrt(info.reduce((s, x) => s + (f(x) - m) ** 2, 0) / ns) || 1; };
    const mDb = mean(x => x.db), sDb = Math.max(1.5, sd(x => x.db)), mBr = mean(x => x.bright), sBr = sd(x => x.bright);
    for (const x of info) { x.loud = (x.db - mDb) / sDb; x.brz = (x.bright - mBr) / sBr; }
    const groups = new Map();
    for (const x of info) { if (!groups.has(x.g)) groups.set(x.g, []); groups.get(x.g).push(x); }
    const gStat = g => { const xs = groups.get(g); const avg = f => xs.reduce((s, x) => s + f(x), 0) / xs.length; return { n: xs.length, loud: avg(x => x.loud), br: avg(x => x.brz), sung: W ? avg(x => x.sung) : 1, rep: avg(x => x.rep), first: xs[0].i, len: avg(x => x.b - x.a) }; };
    const inner = x => x.i > 0 && x.i < ns - 1;
    const repeated = [...groups.keys()].filter(g => groups.get(g).filter(inner).length >= 1 && groups.get(g).length >= 2);
    let chorus = -1, cs = -Infinity;
    for (const g of repeated) {
      const st = gStat(g); if (W && st.sung < 0.3) continue;
      const sc = 0.9 * st.loud + 0.3 * st.br + 0.35 * Math.min(st.n, 4) + (W ? 2 * st.rep : 0) + (st.len >= 2 ? 0.2 : -0.4) + (st.first === 0 ? -0.5 : 0);
      if (sc > cs) { cs = sc; chorus = g; }
    }
    const before = g => groups.get(g).filter(x => x.i + 1 < ns && info[x.i + 1].g === chorus).length / groups.get(g).length;
    // a pre-chorus is short, comes back, leads into the chorus and builds up to it (or keeps its words)
    const pre = new Set();
    for (const g of repeated) {
      if (g === chorus) continue;
      const st = gStat(g); if (st.len > 2.5 || before(g) < 0.5) continue;
      const xs = groups.get(g).filter(x => x.i > 0), lift = xs.reduce((s, x) => s + x.loud - info[x.i - 1].loud, 0) / Math.max(1, xs.length);
      if ((W && st.rep >= 0.5) || lift >= 0.2) pre.add(g);
    }
    let verse = -1, vs = -Infinity;
    for (const g of repeated) {
      if (g === chorus || pre.has(g)) continue;
      const st = gStat(g); if (W && st.sung < 0.3) continue;
      const sc = 0.4 * Math.min(st.n, 4) + st.len * 0.15 - 0.3 * st.loud + (W ? 1 - st.rep : 0) + 0.3 * before(g) + (st.first <= 2 ? 0.3 : 0);
      if (sc > vs) { vs = sc; verse = g; }
    }
    const firstChorus = info.findIndex(x => x.g === chorus);
    const labels = info.map(x => {
      const first = x.i === 0, last = x.i === ns - 1, quiet = x.loud < -0.8, unsung = W && x.sung < 0.25;
      if (first && (x.g !== chorus || unsung || !W) && (x.g !== verse || quiet || unsung || groups.get(x.g).length === 1)) return 'Intro';
      if (last && (x.g !== chorus || unsung || quiet)) return x.g === verse && !quiet && !unsung ? 'Verse' : 'Outro';
      if (unsung) return quiet ? 'Break' : 'Instrumental';
      if (x.g === chorus) return 'Chorus';
      if (pre.has(x.g)) return 'Pre-chorus';
      if (x.g === verse) return 'Verse';
      if (quiet && !W) return 'Break';
      if (groups.get(x.g).length > 1) {
        if (x.i + 1 < ns && info[x.i + 1].g === chorus && x.b - x.a <= 2) return 'Pre-chorus';
        return W ? 'Verse' : (x.loud > 0.3 ? 'Instrumental' : 'Verse');
      }
      // once only: before the first chorus it's more verse, after it it's the bridge
      if (x.i + 1 < ns && info[x.i + 1].g === chorus && x.b - x.a <= 2 && firstChorus >= 0 && x.i < firstChorus) return 'Pre-chorus';
      return firstChorus >= 0 && x.i > firstChorus ? 'Bridge' : 'Verse';
    });
    // the same name next to itself is one section, except choruses played back to back: those are cut at the
    // length the chorus has where it stands alone (or where its words start again)
    const runs = [];
    segs.forEach(([a, b], i) => {
      const r = runs[runs.length - 1];
      if (r && r.label === labels[i]) { r.b = b; r.parts.push(a); } else runs.push({ label: labels[i], a, b, parts: [a] });
    });
    const solo = runs.filter((r, k) => r.label === 'Chorus' && (k === 0 || runs[k - 1].label !== 'Chorus')).map(r => r.b - r.a);
    const unit = solo.length ? solo.slice().sort((p, q) => solo.filter(v => v === q).length - solo.filter(v => v === p).length || p - q)[0] : 0;
    const out = [];
    for (const r of runs) {
      let starts = [r.a];
      if (r.label === 'Chorus' && unit && r.b - r.a > unit) {
        const firstLine = W && W[r.a].lines[0];
        starts = [];
        for (let a = r.a; a < r.b; ) {
          starts.push(a);
          let next = a + unit;
          if (firstLine && next < r.b && W[next].lines[0] !== firstLine) for (const e of [next - 1, next + 1]) if (e > a + 1 && e < r.b && W[e].lines[0] === firstLine && r.parts.includes(e)) { next = e; break; }
          if (r.b - next < 2) break;
          a = next;
        }
      }
      // a long run of the same part (a song that changes little) is cut where the music changes most, into pieces
      // of at most 8 eights, so a teacher can still cut, move and repeat it a piece at a time
      if (starts.length === 1 && r.b - r.a > 8) {
        starts = [];
        for (let a = r.a; ; ) {
          starts.push(a);
          if (r.b - a <= 8) break;
          let cut = -1, cs = -Infinity;
          for (const p of r.parts) if (p >= a + 2 && p <= a + 8 && r.b - p >= 2) { const s = bound(p) + (shape[p - a] ?? -0.2); if (s > cs) { cs = s; cut = p; } }
          if (cut < 0) cut = Math.min(a + 4, r.b - 2);   // no part boundary in reach: every 4 eights (32 counts)
          a = cut;
        }
      }
      for (const a of starts) out.push({ t: map.beats[F[a].s], label: r.label });
    }
    out[0].t = 0;
    return out.map(({ t, label }) => ({ t: +t.toFixed(4), label }));
  }

  /** Sections as beat ranges [a, b) of the map, with numbered names. */
  function list(map, sections) {
    const B = map.beats, lay = Counts.layout(map), seen = new Map(), total = new Map();
    const near = t => { let best = 0, bd = Infinity; for (let i = 0; i < B.length; i++) { if (lay.count[i] !== 1 && i !== 0) continue; const d = Math.abs(B[i] - t); if (d < bd) { bd = d; best = i; } } return best; };
    const secs = sections.slice().sort((p, q) => p.t - q.t).map(s => ({ label: s.label, a: s.t <= 0.001 ? 0 : near(s.t) }));
    const uniq = []; for (const s of secs) { if (uniq.length && uniq[uniq.length - 1].a === s.a) uniq[uniq.length - 1] = s; else uniq.push(s); }
    if (uniq.length && uniq[0].a !== 0) uniq.unshift({ label: 'Intro', a: 0 });
    for (const s of uniq) total.set(s.label, (total.get(s.label) || 0) + 1);
    return uniq.map((s, i) => {
      const k = (seen.get(s.label) || 0) + 1; seen.set(s.label, k);
      return { label: s.label, name: total.get(s.label) > 1 ? `${s.label} ${k}` : s.label, a: s.a, b: i + 1 < uniq.length ? uniq[i + 1].a : B.length,
        t0: s.a === 0 ? 0 : B[s.a], t1: i + 1 < uniq.length ? B[uniq[i + 1].a] : Infinity };
    });
  }

  /** Edits of the song that come close to `target` seconds, best first: whole sections taken out or a chorus played
   *  again, a few 8-counts trimmed from inside a long section, and the song's own ending or a fade-out on an 8.
   *  Every join is checked for key and tempo. Returns [{ edit, length, about }]. */
  function fit(src, chroma, sections, duration, target, opts = {}) {
    const B = src.beats, lay = Counts.layout(src), P = lay.P, secs = list(src, sections), n = secs.length;
    const per = (B[B.length - 1] - B[0]) / Math.max(1, B.length - 1), eightLen = per * P;
    const t1 = i => Math.min(duration, secs[i].t1);
    const results = [];
    const judge = (keep, extra, fadeAt, trims) => {
      // pieces of the song in order (keep = section indices, with repeats), trims = { sectionIndex: eights cut from its end }
      let segs = [];
      for (const i of keep) {
        let a = secs[i].t0, b = t1(i);
        if (trims[i]) { const bi = Math.max(secs[i].a + P, secs[i].b - trims[i] * P); if (bi >= secs[i].b) continue; b = B[bi]; }
        segs.push({ t0: a, t1: b });
      }
      let e = { segs: Edit.tidy(segs), fadeOut: 0 };
      if (!e.segs.length) return;
      if (fadeAt != null) { const len = Edit.length(e); if (fadeAt >= len) return; e = Edit.fadeEnding(e, Math.max(0, fadeAt - Math.min(eightLen, 8)), fadeAt); }
      const len = Edit.length(e), checks = Keys.checkJoins(src, chroma, e);
      const bad = checks.filter(c => c.clash || c.jump).length;
      const off = Math.abs(len - target);
      const score = off + 4 * checks.length + 25 * bad + (fadeAt != null ? 6 : 0) + (keep[0] !== 0 ? 10 : 0) + extra + (opts.judge ? opts.judge(e) : 0);
      results.push({ edit: e, length: len, score, joins: checks.length, bad, keep, trims, fade: fadeAt != null });
    };
    const intro = secs[0] && /intro/i.test(secs[0].label) ? 0 : -1;
    // 1) take out any set of whole sections (never the first), keep the ending
    // (the last section stays: it holds the song's own ending; a fade-out on an 8 is the other way to end early)
    const mid = Math.max(0, n - 2), maxMask = 1 << Math.min(mid, 13);
    for (let m = 0; m < maxMask; m++) {
      const keep = [0]; for (let i = 1; i < n - 1; i++) if (!(m >> (i - 1) & 1)) keep.push(i);
      if (n > 1) keep.push(n - 1);
      const len0 = keep.reduce((s, i) => s + t1(i) - secs[i].t0, 0);
      if (len0 < target - 3 * eightLen) continue;   // even a repeat or two won't bring this back up much
      // lose any remaining time by ending early with a fade on an 8 (if well over), or by trimming 8s
      judge(keep, 0, null, {});
      if (len0 > target + eightLen / 2) {
        // fade on the 8 nearest the target
        const fadeAt = alignToEight(src, keep, secs, t1, target, lay);
        if (fadeAt) judge(keep, 0, fadeAt, {});
        // trim whole 8s from the end of the longest kept sections (not the last one: it holds the ending)
        const over = Math.round((len0 - target) / eightLen);
        if (over > 0) {
          const longest = keep.slice(0, -1).filter((i, q, arr) => arr.indexOf(i) === q).sort((p, q) => (secs[q].b - secs[q].a) - (secs[p].b - secs[p].a));
          const trims = {}; let left = over;
          for (const i of longest) { const can = Math.floor((secs[i].b - secs[i].a) / P) - 2; if (can <= 0) continue; const t = Math.min(can, left); trims[i] = t; left -= t; if (!left) break; }
          if (over - left > 0) judge(keep, 2, null, trims);
        }
      }
    }
    // 2) a song too short: play a chorus (or the loudest repeated section) again, once or twice
    if (Edit.length(Edit.whole(duration)) < target - eightLen / 2) {
      const cands = secs.map((s, i) => i).filter(i => i > 0 && i < n - 1);
      cands.sort((p, q) => (/chorus/i.test(secs[q].label) ? 1 : 0) - (/chorus/i.test(secs[p].label) ? 1 : 0));
      for (const i of cands.slice(0, 4)) for (const times of [1, 2, 3]) {
        const keep = []; for (let q = 0; q < n; q++) { keep.push(q); if (q === i) for (let r = 0; r < times; r++) keep.push(q); }
        judge(keep, 2 * times, null, {});
        const fadeAt = alignToEight(src, keep, secs, t1, target, lay); if (fadeAt) judge(keep, 2 * times, fadeAt, {});
      }
    }
    results.sort((p, q) => p.score - q.score);
    // only answers that are really close (a whole 8, or 6% of the time), unless there are none
    const near = results.filter(r => Math.abs(r.length - target) <= Math.max(eightLen * 0.75, target * 0.06));
    if (near.length) results.splice(0, results.length, ...near);
    // different answers only
    const out = [], seen = new Set();
    for (const r of results) { const k = JSON.stringify(r.edit); if (seen.has(k)) continue; seen.add(k); r.about = describe(r, secs, target); out.push(r); if (out.length >= (opts.max || 5)) break; }
    return out;
  }
  /** Edited time of the 8-count start nearest to `target`, for the kept sections in order. */
  function alignToEight(src, keep, secs, t1, target, lay) {
    const B = src.beats; let o = 0, best = 0, bd = Infinity;
    for (const i of keep) {
      for (let b = secs[i].a; b < secs[i].b && b < B.length; b++) if (lay.count[b] === 1) { const t = o + B[b] - secs[i].t0; const d = Math.abs(t - target); if (d < bd && t > 8) { bd = d; best = t; } }
      o += t1(i) - secs[i].t0;
    }
    return best;
  }
  function describe(r, secs, target) {
    const all = secs.map((_, i) => i), kept = new Set(r.keep), out = all.filter(i => !kept.has(i)).map(i => secs[i].name);
    const again = new Map(); r.keep.forEach((i, q) => { if (q > 0 && r.keep[q - 1] === i) again.set(i, (again.get(i) || 0) + 1); });
    const twice = [...again].map(([i, k]) => `${secs[i].name}${k === 1 ? ' again' : k === 2 ? ' twice more' : ` ${k} more times`}`);
    const trims = Object.keys(r.trims || {}).map(i => `${r.trims[i]} eight${r.trims[i] > 1 ? 's' : ''} from ${secs[i].name}`);
    const parts = [];
    if (out.length) parts.push(`takes out ${joinList(out)}`);
    if (twice.length) parts.push(`plays ${joinList(twice)}`);
    if (trims.length) parts.push(`trims ${joinList(trims)}`);
    parts.push(r.fade ? 'ends with a fade on an 8' : 'keeps the song\'s own ending');
    return parts.join(', ');
  }
  const joinList = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];

  return { NAMES, energy, eights, detect, list, fit };
}));
