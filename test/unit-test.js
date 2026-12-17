// Unit tests: the app's log-mel and model runner against Beat This!'s own PyTorch output (reference data from the
// model workflow, fetched by `node build/get-model.js --ref`), the beat tracker on the reference song, and the
// counts-of-8 fixes. Run: node test/unit-test.js
const fs = require('fs'), path = require('path'), assert = require('assert');
const R = path.join(__dirname, '..');
const BC = require(path.join(R, 'app', 'js', 'beatcore.js'));
const Counts = require(path.join(R, 'app', 'js', 'counts.js'));
const { analyse } = require(path.join(R, 'analyser.js'));
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { fail++; console.log('FAIL', name, '\n     ', e.message); } }
function wav(f) {
  const b = fs.readFileSync(f); let o = 12, data;
  while (o < b.length) { const id = b.toString('ascii', o, o + 4), sz = b.readUInt32LE(o + 4); if (id === 'data') data = b.subarray(o + 8, o + 8 + sz); o += 8 + sz + (sz & 1); }
  return new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.length));
}
const refDir = path.join(R, 'test', 'ref');
(async () => {
  if (!fs.existsSync(path.join(refDir, 'ref.json'))) require('child_process').execFileSync(process.execPath, [path.join(R, 'build', 'get-model.js'), '--ref'], { stdio: 'inherit' });
  const ref = JSON.parse(fs.readFileSync(path.join(refDir, 'ref.json'), 'utf8'));
  const x = wav(path.join(refDir, 'ref.wav'));
  const mel = BC.logMel(x);
  await t('log-mel matches Beat This! (PyTorch) within 0.001', () => {
    const r = new Float32Array(fs.readFileSync(path.join(refDir, 'ref-mel.bin')).buffer.slice(0));
    assert.strictEqual(mel.frames, ref.frames);
    let md = 0; for (let i = 0; i < r.length; i++) md = Math.max(md, Math.abs(r[i] - mel.data[i]));
    assert(md < 1e-3, 'max difference ' + md);
  });
  await t('model in the app gives the same logits as PyTorch (chunked, within 0.01)', async () => {
    const ort = require(path.join(R, 'analyser.js')).loadOrt();
    const s = await ort.InferenceSession.create(fs.readFileSync(path.join(R, 'app', 'models', 'beat_this_final0.onnx')));
    const L = await BC.runChunked(mel.data, mel.frames, async inp => { const o = await s.run({ spect: new ort.Tensor('float32', inp, [1, 1500, 128]) }); return { beat: o.beat.data, down: o.downbeat.data }; });
    const r = new Float32Array(fs.readFileSync(path.join(refDir, 'ref-final0-logits.bin')).buffer.slice(0)), n = mel.frames;
    let md = 0; for (let i = 0; i < n; i++) md = Math.max(md, Math.abs(L.beat[i] - r[i]), Math.abs(L.down[i] - r[n + i]));
    assert(md < 0.01, 'max difference ' + md);
  });
  const truth = k => 0.5 + k * 60 / 124; // the reference song: 124 BPM, first downbeat at 0.5 s, drums from bar 3
  for (const engine of ['auto', 'classic']) {
    const res = await analyse(x, { engine });
    await t(`${engine}: finds every beat of the reference song within 15 ms once the drums are in`, () => {
      if (engine === 'auto') assert.strictEqual(res.engine, 'beat-this', res.note);
      assert(Math.abs(Counts.tempo(res).bpm - 124) < 0.5, 'bpm ' + Counts.tempo(res).bpm);
      let worst = 0; for (const b of res.beats) if (b > 4.3) { const k = Math.round((b - 0.5) / (60 / 124)); worst = Math.max(worst, Math.abs(b - truth(k))); }
      assert(worst < 0.015, 'worst ' + (worst * 1000).toFixed(1) + ' ms');
      const expect = Math.floor((40 - 0.5) / (60 / 124)) + 1; assert(Math.abs(res.beats.length - expect) <= 2, `${res.beats.length} beats, expected ~${expect}`);
    });
    await t(`${engine}: 4/4, and the first 1 is the first chord (0.5 s)`, () => {
      assert.strictEqual(res.meter, 4);
      const one = res.beats[res.anchors[0]]; assert(Math.abs(one - 0.5) < 0.04, 'first 1 at ' + one);
      const lay = Counts.layout(res);
      for (let i = 0; i < res.beats.length; i++) if (res.beats[i] > 0.4) { const k = Math.round((res.beats[i] - 0.5) / (60 / 124)); assert.strictEqual(lay.count[i], (k % 8) + 1, `beat at ${res.beats[i]} counted ${lay.count[i]}`); }
    });
  }
  await t('beats that sit 40 ms after the drums are moved back onto them', () => {
    const late = []; for (let k = 0; k < 82; k++) late.push(0.5 + k * 60 / 124 + 0.04 + (k % 3 - 1) * 0.004);
    const a = BC.alignToAttacks(late, BC.attackCurve(x)).beats;
    let worst = 0; a.forEach((b, k) => { if (b > 4.3) worst = Math.max(worst, Math.abs(b - truth(k))); });
    assert(worst < 0.012, 'worst ' + (worst * 1000).toFixed(1) + ' ms');
  });
  // counts fixes on a plain map: 64 beats at 120 BPM, bars every 4 from beat 2
  const base = () => ({ beats: Array.from({ length: 64 }, (_, i) => 1 + i * 0.5), strength: Array(64).fill(0.9), isDown: Array.from({ length: 64 }, (_, i) => ((i - 2) % 4 === 0 ? 1 : 0)), meter: 4, anchors: Counts.anchorsFromBars(Array.from({ length: 64 }, (_, i) => ((i - 2) % 4 === 0 ? 1 : 0)), 4, 0) });
  await t('counts: pickup before the first 1, then 1..8', () => {
    const m = base(), lay = Counts.layout(m);
    assert.deepStrictEqual(m.anchors, [2]);
    assert.deepStrictEqual(Array.from(lay.count.slice(0, 12)), [7, 8, 1, 2, 3, 4, 5, 6, 7, 8, 1, 2]);
    assert.strictEqual(lay.phrase[0], -1); assert.strictEqual(lay.phrase[2], 0); assert.strictEqual(lay.phrase[10], 1);
  });
  await t('"This is the 1" shifts every count', () => {
    const m = Counts.setOne(base(), 6), lay = Counts.layout(m);
    assert.strictEqual(lay.count[6], 1); assert.strictEqual(lay.count[14], 1); assert.strictEqual(lay.count[62], 1); assert.strictEqual(lay.count[2], 5);
  });
  await t('"Restart the count here" keeps earlier counts', () => {
    const m = Counts.restartHere(base(), 13), lay = Counts.layout(m);
    assert.strictEqual(lay.count[10], 1); assert.strictEqual(lay.count[12], 3); assert.strictEqual(lay.count[13], 1); assert.strictEqual(lay.count[21], 1);
  });
  await t('double time and half time are inverse', () => {
    const d = Counts.doubleTime(base()); assert.strictEqual(d.beats.length, 127); assert.strictEqual(Counts.layout(d).count[4], 1);
    assert(Math.abs(Counts.tempo(d).bpm - 240) < 0.01);
    const h = Counts.halfTime(d); assert.strictEqual(h.beats.length, 64); assert(Math.abs(Counts.tempo(h).bpm - 120) < 0.01);
    assert.strictEqual(Counts.layout(h).count[2], 1);
  });
  await t('steady tempo evens out jitter', () => {
    const m = base(); m.beats = m.beats.map((b, i) => b + (i % 3 - 1) * 0.02);
    const s = Counts.steadyTempo(m); for (let i = 1; i < s.beats.length; i++) assert(Math.abs(s.beats[i] - s.beats[i - 1] - 0.5) < 0.002);
  });
  await t('a short bar restarts the count at the next bar', () => {
    const isDown = Array(40).fill(0); [0, 4, 8, 12, 14, 18, 22, 26, 30].forEach(i => (isDown[i] = 1)); // a 2-beat bar at 12
    const a = Counts.anchorsFromBars(isDown, 4, 0); assert.deepStrictEqual(a, [0, 14]);
  });
  await t('counts as text lists every eight', () => {
    const txt = Counts.asText(base(), 'Song.mp3'); assert(/Eight 1\t0:02.00/.test(txt), txt.slice(0, 200)); assert(/120 BPM/.test(txt));
  });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
