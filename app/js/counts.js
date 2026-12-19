/* SI Music Editor: counts of 8 from beats. Pure functions on a "map" object, shared by the app and the tests.
 *
 * A map is { beats: [seconds], strength: [0..1], isDown: [0|1], meter: 4|3, anchors: [beat index] }.
 * An anchor is a beat where the count starts again at 1. Counts run from the nearest anchor on the left (or are
 * counted backwards from the first anchor, for a pickup). A phrase is two bars: 8 counts in 4/4, 6 in 3/4.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Counts = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const phraseLen = map => (map.meter === 3 ? 6 : 8);
  const clone = map => ({ ...map, beats: map.beats.slice(), strength: map.strength.slice(), isDown: map.isDown.slice(), anchors: map.anchors.slice() });

  /** Anchors from the bar starts: the first count of 8 begins at bar `firstBar` (0 or 1: which of the first two bars),
   *  and the count starts again at 1 wherever a bar arrives off the beat grid (a short bar in a pop song). */
  function anchorsFromBars(isDown, meter, firstBar) {
    const downs = []; for (let i = 0; i < isDown.length; i++) if (isDown[i]) downs.push(i);
    if (!downs.length) return [0];
    const P = meter === 3 ? 6 : 8;
    const anchors = [downs[Math.min(firstBar, downs.length - 1)]];
    for (const d of downs) {
      const a = anchors[anchors.length - 1]; if (d <= a) continue;
      if ((d - a) % meter !== 0) anchors.push(d);          // the bar grid jumped: restart the count here
      else if ((d - a) % P !== 0 && (d - a) % P !== meter) anchors.push(d);
    }
    return anchors;
  }

  /** For every beat: count (1..P), phrase number (0 = first full phrase; negative for a pickup before it). */
  function layout(map) {
    const n = map.beats.length, P = phraseLen(map), anchors = map.anchors.slice().sort((a, b) => a - b);
    const count = new Int8Array(n), phrase = new Int32Array(n);
    let ai = -1, ph = -1;
    for (let i = 0; i < n; i++) {
      while (ai + 1 < anchors.length && anchors[ai + 1] <= i) { ai++; if (i === anchors[ai]) ph++; }
      const a = ai >= 0 ? anchors[ai] : anchors[0];
      const off = i - a, c = ((off % P) + P) % P;
      if (ai >= 0 && c === 0 && i !== a) ph++;
      count[i] = c + 1;
      phrase[i] = ai >= 0 ? ph : -1 - Math.floor((a - i - 1) / P);
    }
    return { count, phrase, P };
  }

  /** "This is the 1": shift every count in the song so beat i is a 1. */
  function setOne(map, i) {
    const m = clone(map), lay = layout(map), P = lay.P;
    const delta = (lay.count[i] - 1) % P;
    if (!delta) return m;
    m.anchors = map.anchors.map(a => a + delta).filter(a => a < m.beats.length);
    // a pickup before the first anchor can now hold a whole phrase: put the first anchor back as early as possible
    while (m.anchors[0] - P >= 0) m.anchors.unshift(m.anchors[0] - P);
    m.anchors = [...new Set(m.anchors)].sort((a, b) => a - b);
    return m;
  }

  /** "Restart the count here": beat i is a 1, and counting carries on from it; earlier counts don't move. */
  function restartHere(map, i) {
    const m = clone(map), P = phraseLen(map);
    // anchors within a phrase after this one are superseded by it
    m.anchors = map.anchors.filter(a => a < i || a >= i + P);
    m.anchors.push(i);
    m.anchors = [...new Set(m.anchors)].sort((a, b) => a - b);
    return m;
  }

  /** Double time: a beat between every two beats (the music was counted too slowly). */
  function doubleTime(map) {
    const m = clone(map), n = map.beats.length;
    const beats = [], strength = [], isDown = [];
    for (let i = 0; i < n; i++) {
      beats.push(map.beats[i]); strength.push(map.strength[i]); isDown.push(map.isDown[i]);
      if (i + 1 < n) { beats.push((map.beats[i] + map.beats[i + 1]) / 2); strength.push(Math.min(map.strength[i], map.strength[i + 1]) * 0.5); isDown.push(0); }
    }
    // bars twice as long in beats: keep every other bar start
    let k = 0; for (let i = 0; i < isDown.length; i++) if (isDown[i]) { if (k % 2) isDown[i] = 0; k++; }
    Object.assign(m, { beats, strength, isDown, anchors: map.anchors.map(a => a * 2) });
    return m;
  }

  /** Half time: every other beat (the music was counted too fast). Keeps the stronger half. */
  function halfTime(map) {
    const m = clone(map), n = map.beats.length;
    let s0 = 0, s1 = 0; for (let i = 0; i < n; i++) (i % 2 ? (s1 += map.strength[i]) : (s0 += map.strength[i]));
    // the anchors' side wins if the strengths are close: a 1 should stay a 1
    const anchorPhase = map.anchors.length ? map.anchors[0] % 2 : 0;
    const phase = Math.abs(s0 - s1) < 0.05 * (s0 + s1) ? anchorPhase : (s1 > s0 ? 1 : 0);
    const keep = []; for (let i = phase; i < n; i += 2) keep.push(i);
    const idx = new Map(keep.map((v, j) => [v, j]));
    m.beats = keep.map(i => map.beats[i]); m.strength = keep.map(i => map.strength[i]);
    m.isDown = keep.map(i => map.isDown[i] || (i + 1 < n && map.isDown[i + 1]) ? 1 : 0);
    // bars are now twice as short in beats: mark a bar start every meter beats from each old bar start
    const anchors = []; for (const a of map.anchors) { const j = idx.has(a) ? idx.get(a) : idx.get(a + 1) ?? idx.get(a - 1); if (j != null) anchors.push(j); }
    m.anchors = anchors.length ? [...new Set(anchors)].sort((a, b) => a - b) : [0];
    return m;
  }

  /** Steady tempo: replace the beats from beat a to beat b (default: the whole song) with an even grid fitted to them. */
  function steadyTempo(map, a = 0, b = map.beats.length - 1) {
    const m = clone(map), xs = [], ys = [];
    for (let i = a; i <= b; i++) { xs.push(i); ys.push(map.beats[i]); }
    const n = xs.length; if (n < 3) return m;
    const mx = xs.reduce((s, v) => s + v, 0) / n, my = ys.reduce((s, v) => s + v, 0) / n;
    let sxy = 0, sxx = 0; for (let k = 0; k < n; k++) { sxy += (xs[k] - mx) * (ys[k] - my); sxx += (xs[k] - mx) ** 2; }
    const slope = sxy / sxx, icpt = my - slope * mx;
    for (let i = a; i <= b; i++) m.beats[i] = icpt + slope * i;
    return m;
  }

  /** BPM over the whole song (median beat interval), and how much it moves (seconds-per-beat spread, %). */
  function tempo(map) {
    const d = []; for (let i = 1; i < map.beats.length; i++) d.push(map.beats[i] - map.beats[i - 1]);
    if (!d.length) return { bpm: 0, drift: 0 };
    const s = d.slice().sort((x, y) => x - y), med = s[s.length >> 1];
    // drift: how far the tempo of 8-beat stretches moves (beat-to-beat jitter doesn't count)
    const loc = []; for (let i = 8; i < map.beats.length; i += 4) loc.push((map.beats[i] - map.beats[i - 8]) / 8);
    loc.sort((x, y) => x - y);
    const drift = loc.length > 4 ? (loc[Math.floor(loc.length * 0.9)] - loc[Math.floor(loc.length * 0.1)]) / med * 100 : 0;
    return { bpm: 60 / med, drift };
  }

  /** Index of the beat nearest time t (seconds). */
  function nearestBeat(map, t) {
    const b = map.beats; let lo = 0, hi = b.length - 1;
    if (hi < 0) return -1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (b[mid] <= t) lo = mid; else hi = mid; }
    return Math.abs(b[lo] - t) <= Math.abs(b[hi] - t) ? lo : hi;
  }

  /** The counts as text: one line per phrase, "1  0:12.34" style, for teachers to print or paste. */
  function asText(map, name) {
    const lay = layout(map), lines = [`${name}`, `Counts of ${lay.P}, ${Math.round(tempo(map).bpm)} BPM`, ''];
    const fmt = t => { t = Math.round(t * 100) / 100; return `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`; };
    for (let i = 0; i < map.beats.length; i++) if (lay.count[i] === 1) lines.push(`${lay.phrase[i] < 0 ? 'pickup' : 'Eight ' + (lay.phrase[i] + 1)}\t${fmt(map.beats[i])}`);
    return lines.join('\n') + '\n';
  }

  return { phraseLen, anchorsFromBars, layout, setOne, restartHere, doubleTime, halfTime, steadyTempo, tempo, nearestBeat, asText, clone };
}));
