/* SI Music Editor: editing. Pure functions shared by the app and the tests.
 *
 * The original song is never changed. An edit is a list of pieces of it, played one after the other:
 *   edit = { segs: [{ t0, t1 }], fadeOut: seconds }   (source seconds; piece ends are always beat times)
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
  const cloneEdit = e => ({ segs: e.segs.map(s => ({ t0: s.t0, t1: s.t1 })), fadeOut: e.fadeOut || 0 });
  const length = e => e.segs.reduce((s, g) => s + g.t1 - g.t0, 0);
  const isWhole = (e, duration) => e.segs.length === 1 && e.segs[0].t0 < EPS && Math.abs(e.segs[0].t1 - duration) < EPS && !e.fadeOut;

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
  function render(ch, sr, edit, beatLen = 0.5) {
    const segs = edit.segs, o = offsets(edit), total = Math.round(length(edit) * sr), nc = ch.length;
    const out = []; for (let c = 0; c < nc; c++) out.push(new Float32Array(total));
    const PRE = 0.003, joins = [];
    // plan each boundary: cut time relative to the join, crossfade length, gain for the piece that comes in
    const plan = segs.map(() => ({ inCut: 0, inFade: 0, outCut: 0, outFade: 0, gain: 1 }));
    for (let k = 1; k < segs.length; k++) {
      const A = segs[k - 1], Bs = segs[k];
      const dA = attackNear(ch, sr, A.t1), dB = attackNear(ch, sr, Bs.t0);
      const clear = dB != null;
      const cutAt = Math.min(dA ?? 0, dB ?? 0, 0.012) - PRE;        // just before the earlier of the two hits
      const xf = clear ? 0.012 : 0.05;                              // short over a drum hit, longer for soft music
      const ra = rms(ch, (A.t1 - 2 * beatLen) * sr, A.t1 * sr), rb = rms(ch, (Bs.t0 - 2 * beatLen) * sr, Bs.t0 * sr);
      let gdb = ra > 1e-5 && rb > 1e-5 ? 20 * Math.log10(ra / rb) : 0;
      gdb = Math.abs(gdb) > 9 ? 0 : gdb / 2;                         // a big change is the music's own; smooth half of a small one
      plan[k - 1].outCut = cutAt; plan[k - 1].outFade = xf;
      Object.assign(plan[k], { inCut: cutAt, inFade: xf, gain: Math.pow(10, gdb / 20) });
      joins.push({ t: o[k], xfade: xf, gainDb: +gdb.toFixed(2), attack: clear });
    }
    for (let k = 0; k < segs.length; k++) {
      const s = segs[k], p = plan[k], len = s.t1 - s.t0;
      // this piece sounds from (its start + inCut - inFade) to (its end + outCut), in its own time
      const a = k === 0 ? 0 : p.inCut - p.inFade, b = k === segs.length - 1 ? len : len + p.outCut;
      const ia = Math.round((o[k] + a) * sr), ib = Math.min(total, Math.round((o[k] + b) * sr));
      const shift = Math.round((s.t0 - o[k]) * sr);                  // source sample = out sample + shift
      const fadeIn0 = k === 0 ? ia : ia, fadeInN = k === 0 ? (s.t0 > EPS ? Math.round(0.004 * sr) : 0) : Math.round(p.inFade * sr);
      const fadeOutN = k === segs.length - 1 ? (s.t1 < ch[0].length / sr - EPS ? Math.round(0.006 * sr) : 0) : Math.round(p.outFade * sr);
      const rampN = Math.round(beatLen * sr), g0 = p.gain;
      for (let i = Math.max(0, ia); i < ib; i++) {
        const si = i + shift; if (si < 0 || si >= ch[0].length) continue;
        let g = 1;
        const fi = i - fadeIn0; if (fi < fadeInN) g *= Math.sin(Math.PI / 2 * (fi + 0.5) / fadeInN);
        const fo = ib - 1 - i; if (fo < fadeOutN) g *= Math.sin(Math.PI / 2 * (fo + 0.5) / fadeOutN);
        if (g0 !== 1) { const r = i - (ia + fadeInN); g *= r <= 0 ? g0 : r >= rampN ? 1 : g0 + (1 - g0) * (0.5 - 0.5 * Math.cos(Math.PI * r / rampN)); }
        for (let c = 0; c < nc; c++) out[c][i] += ch[c][si] * g;
      }
    }
    if (edit.fadeOut > 0) {
      const n = Math.min(total, Math.round(edit.fadeOut * sr));
      for (let i = 0; i < n; i++) { const g = Math.pow(1 - (i + 1) / n, 2); for (let c = 0; c < nc; c++) out[c][total - n + i] *= g; }
    }
    return { channels: out, joins };
  }

  /** A WAV file (24-bit PCM) of the channels. */
  function encodeWav(channels, sr, bits = 24) {
    const nc = channels.length, n = channels[0].length, bps = bits / 8, data = n * nc * bps;
    const buf = new ArrayBuffer(44 + data), v = new DataView(buf);
    const str = (p, s) => { for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + data, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true); v.setUint32(24, sr, true);
    v.setUint32(28, sr * nc * bps, true); v.setUint16(32, nc * bps, true); v.setUint16(34, bits, true);
    str(36, 'data'); v.setUint32(40, data, true);
    const max = Math.pow(2, bits - 1) - 1; let p = 44;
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

  return { sampleRateOf, whole, cloneEdit, length, isWhole, tidy, copyRange, cut, insert, move, repeat, fadeEnding, offsets, toSource, deriveMap, attackNear, render, encodeWav };
}));
