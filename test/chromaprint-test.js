/* SI Music Editor: the app's own Chromaprint (app/js/chromaprint.js) against the real one.
 *  1. compress() of fpcalc's raw fingerprint gives fpcalc's text exactly (fixture from fpcalc 1.5.1).
 *  2. When fpcalc is installed (CI installs libchromaprint-tools; CHROMAPRINT_REQUIRED=1 makes it a must), a made-up
 *     song is fingerprinted by both and must match value for value.
 */
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const CP = require('../app/js/chromaprint.js');

const ref = require('./fixtures/chromaprint-ref.json');
assert.strictEqual(CP.compress(Uint32Array.from(ref.raw.map(v => v >>> 0))), ref.compressed, 'compressed text differs from fpcalc');
console.log('ok   compress() matches fpcalc');

// A made-up 40 s song: chords that change every 2 s, a bass line, a beat and a little noise. Same every run.
const sr = 11025, n = sr * 40, x = new Float64Array(n);
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const chords = [[60, 64, 67], [57, 60, 64], [65, 69, 72], [67, 71, 74], [62, 65, 69], [64, 67, 71]];
const hz = m => 440 * Math.pow(2, (m - 69) / 12);
for (let i = 0; i < n; i++) {
  const t = i / sr, c = chords[Math.floor(t / 2) % chords.length], beat = t % 0.5;
  let v = 0;
  for (const m of c) v += 0.12 * Math.sin(2 * Math.PI * hz(m) * t);
  v += 0.2 * Math.sin(2 * Math.PI * hz(c[0] - 24) * t);
  v += 0.3 * Math.exp(-beat * 30) * Math.sin(2 * Math.PI * 60 * t);
  v += 0.02 * (rnd() * 2 - 1);
  x[i] = v * 0.8;
}
const s = CP.toInt16(x), mine = CP.raw(s);

let fpcalc = null;
try { execFileSync('fpcalc', ['-version'], { stdio: 'ignore' }); fpcalc = 'fpcalc'; } catch (e) { /* not installed */ }
if (!fpcalc) {
  if (process.env.CHROMAPRINT_REQUIRED) { console.error('FAIL fpcalc is not installed'); process.exit(1); }
  console.log('skip fpcalc is not installed here (CI checks it)');
  process.exit(0);
}
const wav = Buffer.alloc(44 + s.length * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + s.length * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(sr, 24); wav.writeUInt32LE(sr * 2, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(s.length * 2, 40);
for (let i = 0; i < s.length; i++) wav.writeInt16LE(s[i], 44 + i * 2);
const file = path.join(os.tmpdir(), 'sme-chromaprint-test.wav');
fs.writeFileSync(file, wav);
const theirs = JSON.parse(execFileSync(fpcalc, ['-raw', '-json', file]).toString()).fingerprint.map(v => v >>> 0);
const text = JSON.parse(execFileSync(fpcalc, ['-json', file]).toString()).fingerprint;
assert.strictEqual(mine.length, theirs.length, `length ${mine.length} vs fpcalc ${theirs.length}`);
let diff = 0; for (let i = 0; i < mine.length; i++) if (mine[i] !== theirs[i]) diff++;
assert.strictEqual(diff, 0, `${diff} of ${mine.length} sub-fingerprints differ from fpcalc`);
assert.strictEqual(CP.compress(mine), text);
console.log(`ok   ${mine.length} sub-fingerprints match fpcalc exactly`);
