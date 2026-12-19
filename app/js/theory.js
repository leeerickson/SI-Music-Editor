/* SI Music Editor: music theory for edits that make musical sense.
 *
 *  chords(chroma, map)              the chord on every beat (major / minor triads, or none), from the beat chroma,
 *                                   smoothed so chords change on strong beats: Int16Array (0-11 major, 12-23 minor, -1)
 *  name(c), roman(c, key)           "F♯m", and its place in the key: "vi"
 *  motion(a, b, key)                how the chord before a join leads into the chord after it:
 *                                   { score 0..1, text } (V → I resolves, the same chord is seamless, an unrelated
 *                                   chromatic chord is a jolt)
 *  phrases(map, sections)           which 8-counts start a phrase (32 counts: four 8s from the start of a section)
 *  cutLine(lyrics, t)               the sung line a cut at song time t would stop in the middle of, or null
 *  joins(src, chords, keys, edit, sections, lyrics)  the theory of every join of an edit: [{ chordA, chordB, motion,
 *                                   phraseA, phraseB, line, penalty, text }]
 *  ending(src, chords, keys, t)     does the music at song time t sound finished (the home chord)?
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./counts.js'), require('./edit.js'), require('./keys.js'));
  else root.Theory = factory(root.Counts, root.Edit, root.Keys);
}(typeof self !== 'undefined' ? self : this, function (Counts, Edit, Keys) {
  'use strict';
  const N = Keys.NAMES;
  const name = c => (c < 0 ? '' : Keys.short(c));   // D♭, C♯m, G♯m: spelt the usual way
  const root = c => c % 12, minor = c => c >= 12, BASS_W = 0.3;

  // chord templates: root 1, third 0.8, fifth 0.8 (a little of the 7th is common, so it isn't punished)
  const TPL = [];
  for (let c = 0; c < 24; c++) {
    const r = c % 12, t = new Float64Array(12);
    t[r] = 1; t[(r + (c >= 12 ? 3 : 4)) % 12] = 0.8; t[(r + 7) % 12] = 0.8;
    TPL.push(t);
  }
  const corr = Keys.corr;

  /** The chord on every beat: template match, then a Viterbi path that only changes chord where it pays, and
   *  more readily on the 1 and the 5 (where chords change in most songs). */
  function chords(cr, map) {
    const n = map.beats.length, lay = Counts.layout(map), S = 25, NONE = 24;
    const em = new Float64Array(n * S);
    for (let i = 0; i < n; i++) {
      const v = cr.subarray ? cr.subarray(i * 12, i * 12 + 12) : cr.slice(i * 12, i * 12 + 12);
      let tot = 0; for (let q = 0; q < 12; q++) tot += v[q] || 0;
      for (let c = 0; c < 24; c++) em[i * S + c] = tot > 0 ? corr(v, TPL[c]) : -1;
      // the bass note: a chord whose root is in the bass gains, one whose root isn't loses a little (only where the bass is clear)
      const bs = cr.bass; let bt = 0; if (bs) for (let q = 0; q < 12; q++) bt += bs[i * 12 + q];
      if (bt > 0 && tot > 0) for (let c = 0; c < 24; c++) { const b = bs[i * 12 + root(c)]; em[i * S + c] += BASS_W * (b - 0.5); }
      em[i * S + NONE] = tot > 0 ? 0.25 : 1;
    }
    const score = new Float64Array(S), next = new Float64Array(S), back = new Int8Array(n * S);
    for (let c = 0; c < S; c++) score[c] = em[c];
    for (let i = 1; i < n; i++) {
      const strong = lay.count[i] === 1 || lay.count[i] === Math.floor(lay.P / 2) + 1, pen = strong ? 0.25 : 0.6;
      let best = 0; for (let c = 1; c < S; c++) if (score[c] > score[best]) best = c;
      for (let c = 0; c < S; c++) {
        let from = c, v = score[c];
        if (score[best] - pen > v) { v = score[best] - pen; from = best; }
        next[c] = v + em[i * S + c]; back[i * S + c] = from;
      }
      score.set(next);
    }
    const out = new Int16Array(n); let c = 0; for (let q = 1; q < S; q++) if (score[q] > score[c]) c = q;
    for (let i = n - 1; i >= 0; i--) { out[i] = c === NONE ? -1 : c; c = back[i * S + c]; }
    return out;
  }

  const MAJ_STEPS = [0, 2, 4, 5, 7, 9, 11], NUM = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
  /** Roman numeral of chord c in key k (Keys numbering: 0-11 major, 12-23 minor). Minor keys count from their own
   *  tonic (i, ii°, III, iv, v/V, VI, VII). Chords outside the key get a ♭ or ♯ in front. */
  function roman(c, k) {
    if (c < 0 || k < 0) return '';
    const tonic = k % 12, steps = k >= 12 ? [0, 2, 3, 5, 7, 8, 10] : MAJ_STEPS, iv = ((root(c) - tonic) % 12 + 12) % 12;
    let deg = steps.indexOf(iv), acc = '';
    if (deg < 0) { deg = steps.indexOf((iv + 1) % 12); acc = '♭'; if (deg < 0) { deg = steps.indexOf((iv + 11) % 12); acc = '♯'; } }
    if (deg < 0) return '?';
    const r = NUM[deg];
    return acc + (minor(c) ? r.toLowerCase() : r);
  }
  /** Is the chord one of the key's own (the key's scale has all three notes)? Minor keys also allow V. */
  function inKey(c, k) {
    if (c < 0 || k < 0) return true;
    const tonic = k % 12, steps = k >= 12 ? [0, 2, 3, 5, 7, 8, 10, 11] : MAJ_STEPS, r = root(c);
    const notes = [r, (r + (minor(c) ? 3 : 4)) % 12, (r + 7) % 12];
    return notes.every(x => steps.includes(((x - tonic) % 12 + 12) % 12));
  }
  /** How chord a leading into chord b sounds in key k. */
  function motion(a, b, k) {
    if (a < 0 || b < 0) return { score: 0.6, text: 'no clear chord on one side' };
    const ra = roman(a, k), rb = roman(b, k), pair = k >= 0 ? `${name(a)} → ${name(b)} (${ra} → ${rb})` : `${name(a)} → ${name(b)}`;
    if (a === b) return { score: 1, text: `${pair}: the same chord on both sides, seamless` };
    const up = ((root(b) - root(a)) % 12 + 12) % 12, tonic = k >= 0 ? k % 12 : -1;
    const home = tonic >= 0 && root(b) === tonic && minor(b) === (k >= 12);
    if (home && up === 5) return { score: 1, text: `${pair}: resolves home, the strongest move in music` };
    if (home && up === 7) return { score: 0.85, text: `${pair}: settles home gently (an "amen" ending)` };
    if (home && (up === 1 || up === 11)) return { score: 0.75, text: `${pair}: steps home` };
    const ka = inKey(a, k), kb = inKey(b, k);
    if (root(a) === root(b)) return { score: 0.8, text: `${pair}: the same root, major and minor swap` };
    if ((up === 9 && !minor(a) && minor(b)) || (up === 3 && minor(a) && !minor(b))) return { score: 0.85, text: `${pair}: relative chords, they share two notes` };
    if (up === 5 && ka && kb) return { score: 0.9, text: `${pair}: moves round the circle of fifths, it pulls forward` };
    if (up === 7 && ka && kb) return { score: 0.8, text: `${pair}: a fifth up, a natural move` };
    if (home && ka) return { score: 0.8, text: `${pair}: lands on the home chord` };
    if (ka && kb) return { score: 0.7, text: `${pair}: both chords belong to the key` };
    if (ka !== kb) return { score: 0.45, text: `${pair}: one chord is outside the key, it will stand out` };
    return { score: 0.25, text: `${pair}: neither chord is in the key, it may sound like a jolt` };
  }

  /** 8-counts (by their first beat) that start a 32-count phrase: every fourth 8 from the start of a section. */
  function phrases(map, secList) {
    const lay = Counts.layout(map), set = new Set(), starts = [];
    for (let i = 0; i < map.beats.length; i++) if (lay.count[i] === 1 && lay.phrase[i] >= 0) starts.push(i);
    const secStarts = (secList || []).map(s => s.a).sort((a, b) => a - b);
    let si = 0, n = 0;
    for (const s of starts) {
      while (si < secStarts.length && secStarts[si] <= s) { si++; n = 0; }
      if (n % 4 === 0) set.add(s);
      n++;
    }
    return set;
  }

  /** A sung line that a cut at song time t would stop in the middle of: lines run from their time to the next line
   *  (at most 8 s), and a cut within 0.35 s of either end doesn't count. */
  function cutLine(lyrics, t) {
    if (!lyrics || !lyrics.length) return null;
    for (let i = 0; i < lyrics.length; i++) {
      const l = lyrics[i]; if (!l.text) continue;
      const end = Math.min(i + 1 < lyrics.length ? lyrics[i + 1].t : l.t + 6, l.t + 8);
      if (t > l.t + 0.35 && t < end - 0.35) return l;
    }
    return null;
  }

  const beatAt = (B, t) => { let lo = 0, hi = B.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (B[m] <= t + 1e-4) lo = m; else hi = m - 1; } return lo; };
  /** The key at beat i (the 8-count's key from Keys.sections, or the song's). */
  const keyAt = (keys, i) => { if (!keys) return -1; let j = 0; while (j + 1 < keys.starts.length && keys.starts[j + 1] <= i) j++; const k = keys.key[j]; return k >= 0 ? k : keys.song; };

  /** The theory of every join: chord before and after, how they move, phrase starts, sung lines cut. */
  function joins(src, ch, keys, edit, secList, lyrics) {
    const B = src.beats, ph = phrases(src, secList), o = Edit.offsets(edit), out = [];
    for (let k = 1; k < edit.segs.length; k++) {
      const tA = edit.segs[k - 1].t1, tB = edit.segs[k].t0, ia = Math.max(0, beatAt(B, tA) - 1), ib = beatAt(B, tB);
      const ea = beatAt(B, tA), key = keyAt(keys, ib);
      const m = motion(ch[ia], ch[ib], key);
      const phraseA = ph.has(ea) || tA >= B[B.length - 1], phraseB = ph.has(ib) || tB <= B[0] + 1e-3;
      const line = cutLine(lyrics, tA) || cutLine(lyrics, tB);
      const penalty = 4 * (1 - m.score) + (phraseA && phraseB ? 0 : 2) + (line ? 6 : 0);
      const bits = [m.text];
      bits.push(phraseA && phraseB ? 'on a 32-count phrase' : 'not on a 32-count phrase (a whole 8, but mid-phrase)');
      if (line) bits.push(`cuts the sung line "${line.text}"`);
      out.push({ t: o[k], index: k, chordA: ch[ia], chordB: ch[ib], key, motion: m, phraseA, phraseB, line, penalty, text: bits.join('; ') });
    }
    return out;
  }

  /** Does the music just before song time t end on the home chord? { home, chord, text } */
  function ending(src, ch, keys, t) {
    const B = src.beats, i = Math.max(0, beatAt(B, t) - 1), c = ch[i], k = keyAt(keys, i);
    if (c < 0 || k < 0) return { home: false, chord: c, text: '' };
    const home = root(c) === k % 12 && minor(c) === (k >= 12);
    return { home, chord: c, text: home ? `ends on ${name(c)}, the home chord: it sounds finished` : `ends on ${name(c)} (${roman(c, k)}), not the home chord ${N[k % 12]}${k >= 12 ? 'm' : ''}: it may sound unfinished` };
  }

  /** A major key and its relative minor share every note (C major, A minor), so the notes alone can't tell them
   *  apart; the chords can. The key whose home chord the song leans on (on the 1s and 5s, and where it starts and
   *  ends) is the song's key. Returns the key to use (Keys numbering), changing only between the two relatives. */
  function homeKey(song, ch, map) {
    if (song < 0 || !ch || !ch.length) return song;
    const rel = song < 12 ? ((song + 9) % 12) + 12 : (song - 12 + 3) % 12;   // C major <-> A minor
    const lay = Counts.layout(map); let a = 0, b = 0;
    for (let i = 0; i < ch.length; i++) { const w = lay.count[i] === 1 ? 2 : lay.count[i] === Math.floor(lay.P / 2) + 1 ? 1.2 : 0.5; if (ch[i] === song) a += w; else if (ch[i] === rel) b += w; }
    const sure = []; for (let i = 0; i < ch.length; i++) if (ch[i] >= 0) sure.push(ch[i]);
    const ends = [sure.slice(0, 8), sure.slice(-8)];                         // songs mostly start and end at home
    for (const e of ends) for (const c of e) { if (c === song) a += 1.5; else if (c === rel) b += 1.5; }
    return b > 1.25 * a + 4 ? rel : song;
  }
  /** Keys.sections' answer with the song's key settled by homeKey (the 8s in that key move with it). */
  function settleKeys(keys, ch, map) {
    const k = homeKey(keys.song, ch, map); if (k === keys.song) return keys;
    return { ...keys, key: keys.key.map(x => x === keys.song ? k : x), song: k };
  }
  return { chords, name, roman, inKey, motion, phrases, cutLine, joins, ending, homeKey, settleKeys };
}));
