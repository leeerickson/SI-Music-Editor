/* SI Music Editor: how accurate is the whole analysis? Made-up songs with a known answer (test/synth-song.js) go
 * through the real pipeline (Beat This! beats, counts, chords, key, sections), and each part is scored:
 *   beats   F-measure, a beat counts if it is within 70 ms of a true one
 *   tempo   right, or half / double
 *   ones    of the true 1s (every 8 counts), how many the app calls 1
 *   chords  per beat, on the app's own beats
 *   key     the song's key named right (relative major / minor counts as half)
 *   sections  per eight, the section name right
 * Real songs have no answer key: run them with test/real-songs.js and compare songs that come in two versions.
 *   node tools/accuracy.js        (needs the beat model: node build/get-model.js) */
'use strict';
const path = require('path'), fs = require('fs'), { execFileSync } = require('child_process');
const R = path.join(__dirname, '..');
const { analyse } = require(path.join(R, 'analyser.js'));
const Counts = require(path.join(R, 'app/js/counts.js')), Keys = require(path.join(R, 'app/js/keys.js'));
const Sections = require(path.join(R, 'app/js/sections.js')), Theory = require(path.join(R, 'app/js/theory.js'));
const Syn = require(path.join(R, 'test/synth-song.js'));
const NOTE = { C: 0, 'C#': 1, D: 2, Eb: 3, E: 4, F: 5, 'F#': 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };
const modelDir = path.join(R, 'app/models');

function beatF(est, ref, tol = 0.07) {
  let hit = 0, j = 0; const used = new Uint8Array(est.length);
  for (const r of ref) { while (j < est.length && est[j] < r - tol) j++; for (let k = j; k < est.length && est[k] <= r + tol; k++) if (!used[k]) { used[k] = 1; hit++; break; } }
  const p = hit / Math.max(1, est.length), rc = hit / Math.max(1, ref.length);
  return p + rc ? 2 * p * rc / (p + rc) : 0;
}
/** Score one map against the truth of a made-up song. */
function score(s, form, map, ch) {
  const B = map.beats, lay = Counts.layout(map), t = Counts.tempo(map), trueBpm = 60 / (s.map.beats[1] - s.map.beats[0]);
  const ratio = t.bpm / trueBpm, tempo = Math.abs(ratio - 1) < 0.04 ? 'right' : Math.abs(ratio - 2) < 0.08 ? 'double' : Math.abs(ratio - 0.5) < 0.04 ? 'half' : 'wrong';
  const ones = s.map.beats.filter((_, i) => i % 8 === 0), near = tt => { const i = Counts.nearestBeat(map, tt); return Math.abs(B[i] - tt) < 0.07 ? i : -1; };
  const onesOk = ones.filter(tt => { const i = near(tt); return i >= 0 && lay.count[i] === 1; }).length / ones.length;
  // chords: the true chord on each of the app's beats
  const truth = []; for (const [, e, o] of form) for (let x = 0; x < e * 8; x++) { const m = o.chords[Math.floor(x / 4) % o.chords.length].match(/^([A-G][b#]?)(m?)$/); truth.push(NOTE[m[1]] + (m[2] ? 12 : 0)); }
  let cOk = 0, cN = 0; for (let i = 0; i < B.length; i++) { const k = s.map.beats.findIndex((b, q) => b <= B[i] + 0.07 && (q + 1 >= s.map.beats.length || s.map.beats[q + 1] > B[i] + 0.07)); if (k < 0 || k >= truth.length || B[i] < s.map.beats[0] - 0.07) continue; cN++; if (ch[i] === truth[k]) cOk++; }
  return { tempo, bpm: +t.bpm.toFixed(1), beats: +beatF(B, s.map.beats).toFixed(3), ones: +onesOk.toFixed(3), chords: +(cOk / Math.max(1, cN)).toFixed(3), meter: map.meter };
}
function sectionScore(s, map, cr, en) {
  const L = Sections.list(map, Sections.detect(map, cr, en)), lay = Counts.layout(map), got = new Map();
  for (const x of L) for (let i = x.a; i < x.b; i++) got.set(i, x.label);
  let ok = 0; const n = s.labelOfEight.length;
  for (let e = 0; e < n; e++) { const tt = s.map.beats[e * 8] + (s.map.beats[1] - s.map.beats[0]) * 4, i = Counts.nearestBeat(map, tt); if (got.get(i) === s.labelOfEight[e]) ok++; }
  return { sections: +(ok / n).toFixed(3), list: L.map(x => `${x.label}@${(x.a / 8).toFixed(0)}`).join(' ') };
}

async function synthetic() {
  const cases = [];
  for (const [name, form, key] of [['pop', Syn.POP, 'A minor'], ['rock', Syn.ROCK, 'G major']])
    for (const bpm of [78, 100, 124, 150, 172]) cases.push({ name, form, key, bpm });
  const rows = [];
  for (const c of cases) {
    const s = Syn.make(c.form, { bpm: c.bpm, sr: 22050 });
    const mono = s.ch.length > 1 ? s.ch[0].map((v, i) => (v + s.ch[1][i]) / 2) : s.ch[0];
    const r = await analyse(mono, { modelDir });
    const map = { beats: r.beats, strength: r.strength, isDown: r.isDown, meter: r.meter, anchors: r.anchors };
    const cr = Keys.chroma(s.ch, s.sr, map.beats), ch = Theory.chords(cr, map), keys = Theory.settleKeys(Keys.sections(map, cr), ch, map), en = Sections.energy(s.ch, s.sr, map.beats);
    const row = { song: `${c.name} ${c.bpm}`, ...score(s, c.form, map, ch), key: keys.song >= 0 ? Keys.keyName(keys.song) : 'unclear', ...sectionScore(s, map, cr, en) };
    row.keyOk = row.key === c.key ? 1 : 0;
    rows.push(row);
    console.log(`${row.song.padEnd(9)} tempo ${row.tempo.padEnd(6)} ${String(row.bpm).padStart(6)}  beats ${row.beats.toFixed(2)}  ones ${row.ones.toFixed(2)}  chords ${row.chords.toFixed(2)}  key ${row.keyOk ? 'ok' : row.key}  sections ${row.sections.toFixed(2)}`);
  }
  const avg = k => (rows.reduce((a, r) => a + r[k], 0) / rows.length).toFixed(3);
  console.log(`\nAVERAGE beats ${avg('beats')}  ones ${avg('ones')}  chords ${avg('chords')}  key ${avg('keyOk')}  sections ${avg('sections')}  tempo right ${rows.filter(r => r.tempo === 'right').length}/${rows.length}`);
  return rows;
}

if (require.main === module) synthetic().catch(e => { console.error(e); process.exit(1); });
module.exports = { beatF, score, synthetic };
