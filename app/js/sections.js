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

  /** Loudness (dB) and how much of it is bass (below ~150 Hz, dB relative to the whole) for every beat. */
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
    return { db, low };
  }

  /** The song's 8-counts: the beat each starts on (a pickup joins the first). */
  function eights(map) {
    const lay = Counts.layout(map), st = [];
    for (let i = 0; i < map.beats.length; i++) if (lay.count[i] === 1 && lay.phrase[i] >= 0) st.push(i);
    if (!st.length || st[0] !== 0) { if (st.length && st[0] < lay.P) st[0] = 0; else st.unshift(0); }
    return st;
  }

  /** How alike two 8-counts are (0..1): harmony, loudness and bass. */
  function features(map, chroma, en) {
    const st = eights(map), B = map.beats.length;
    return st.map((s, j) => {
      const e = st[j + 1] ?? B, c = Keys.sum(chroma, s, e);
      let d = 0, l = 0, k = 0, str = 0; for (let i = s; i < e; i++) { if (en.db[i] > -90) { d += en.db[i]; l += en.low[i]; k++; } str += map.strength[i] || 0; }
      return { s, e, c, db: k ? d / k : -100, low: k ? l / k : -30, str: str / Math.max(1, e - s) };
    });
  }
  function sim(a, b) {
    const h = (Keys.corr(a.c, b.c) + 1) / 2;
    return 0.45 * h + 0.35 * Math.exp(-Math.abs(a.db - b.db) / 3) + 0.2 * Math.exp(-Math.abs(a.low - b.low) / 3);
  }

  /** Find the sections: split the 8-counts where the music changes (most sections are 2 or 4 eights), group the
   *  sections that sound alike, and name them. Returns [{ t, label }]. */
  function detect(map, chroma, en) {
    const F = features(map, chroma, en), n = F.length;
    if (n < 3) return [{ t: 0, label: 'Song' }];
    const S = F.map(a => F.map(b => sim(a, b)));
    // dynamic programming: segments of 1..8 eights, scored by how alike their eights are and how different from
    // their neighbours; whole 2s and 4s are what songs are made of
    const shape = { 1: -0.10, 2: 0.06, 3: -0.02, 4: 0.10, 5: -0.05, 6: 0.0, 7: -0.08, 8: 0.04 };
    const within = (a, b) => { if (b - a < 2) return 0.62; let s = 0, k = 0; for (let i = a; i < b; i++) for (let j = i + 1; j < b; j++) { s += S[i][j]; k++; } return s / k; };
    const edge = i => { if (i <= 0 || i >= n) return 0; let s = 0, k = 0; for (let a = Math.max(0, i - 2); a < i; a++) for (let b = i; b < Math.min(n, i + 2); b++) { s += S[a][b]; k++; } return 1 - s / k; };
    const best = new Float64Array(n + 1).fill(-Infinity), from = new Int32Array(n + 1);
    best[0] = 0;
    for (let b = 1; b <= n; b++) for (let L = 1; L <= 8 && L <= b; L++) {
      const a = b - L, sc = best[a] + L * (within(a, b) - 0.6) + shape[L] + 0.8 * edge(b) - 0.05;
      if (sc > best[b]) { best[b] = sc; from[b] = a; }
    }
    const segs = []; for (let b = n; b > 0; b = from[b]) segs.unshift([from[b], b]);
    // group alike sections: compare them eight by eight from their starts
    const alike = (p, q) => { const L = Math.min(p[1] - p[0], q[1] - q[0]); let s = 0; for (let i = 0; i < L; i++) s += S[p[0] + i][q[0] + i]; return s / L; };
    const group = new Int32Array(segs.length).fill(-1); let g = 0;
    for (let i = 0; i < segs.length; i++) {
      if (group[i] >= 0) continue; group[i] = g;
      for (let j = i + 1; j < segs.length; j++) if (group[j] < 0 && alike(segs[i], segs[j]) > 0.8) group[j] = g;
      g++;
    }
    // name them
    const loud = segs.map(([a, b]) => { let s = 0; for (let i = a; i < b; i++) s += F[i].db; return s / (b - a); });
    const songLoud = loud.reduce((s, v) => s + v, 0) / loud.length;
    const count = new Map(); for (const x of group) count.set(x, (count.get(x) || 0) + 1);
    const glLoud = new Map(); segs.forEach((_, i) => glLoud.set(group[i], Math.max(glLoud.get(group[i]) ?? -200, loud[i])));
    const repeated = [...count.keys()].filter(x => count.get(x) > 1);
    let chorus = -1, verse = -1;
    for (const x of repeated) if (chorus < 0 || glLoud.get(x) > glLoud.get(chorus)) chorus = x;
    // the verse: the other section that comes back in the middle of the song
    const midCount = new Map(); segs.forEach((_, i) => { if (i > 0 && i < segs.length - 1) midCount.set(group[i], (midCount.get(group[i]) || 0) + 1); });
    for (const x of repeated) if (x !== chorus && (midCount.get(x) || 0) > 1 && (verse < 0 || midCount.get(x) > midCount.get(verse))) verse = x;
    const labels = segs.map((seg, i) => {
      const x = group[i], first = i === 0, last = i === segs.length - 1, quiet = loud[i] < songLoud - 2;
      if (first && x !== chorus && (count.get(x) === 1 || quiet || !midCount.get(x))) return 'Intro';
      if (last && x !== chorus && (count.get(x) === 1 || quiet || !midCount.get(x))) return 'Outro';
      if (x === chorus) return 'Chorus';
      if (x === verse) return 'Verse';
      if (count.get(x) > 1) return quiet ? 'Break' : 'Instrumental';
      if (quiet) return 'Break';
      return i > segs.length / 3 ? 'Bridge' : 'Verse';
    });
    // the same name next to itself is one section (unless the music clearly starts over)
    const out = [];
    let run = 0;
    segs.forEach(([a, b], i) => {
      const same = out.length && out[out.length - 1].label === labels[i] && group[i] === group[i - 1] && run + (b - a) <= 8;
      if (same) run += b - a; else { out.push({ t: map.beats[F[a].s], label: labels[i] }); run = b - a; }
    });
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
      const score = off + 4 * checks.length + 25 * bad + (fadeAt != null ? 6 : 0) + (keep[0] !== 0 ? 10 : 0) + extra;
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
