// Unit tests: the app's log-mel and model runner against Beat This!'s own PyTorch output (reference data from the
// model workflow, fetched by `node build/get-model.js --ref`), the beat tracker on the reference song, and the
// counts-of-8 fixes. Run: node test/unit-test.js
const fs = require('fs'), path = require('path'), assert = require('assert');
const R = path.join(__dirname, '..');
const BC = require(path.join(R, 'app', 'js', 'beatcore.js'));
const Counts = require(path.join(R, 'app', 'js', 'counts.js'));
const Edit = require(path.join(R, 'app', 'js', 'edit.js'));
const Keys = require(path.join(R, 'app', 'js', 'keys.js'));
const Sections = require(path.join(R, 'app', 'js', 'sections.js'));
const { analyse } = require(path.join(R, 'analyser.js'));
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { fail++; console.log('FAIL', name, '\n     ', e.message); if (process.env.GITHUB_ACTIONS) console.log(`::error title=${name.replace(/[:,\n]/g, ' ')}::${String(e.message).replace(/\r?\n/g, '%0A').slice(0, 900)}`); } }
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
    const r = new Float32Array(new Uint8Array(fs.readFileSync(path.join(refDir, 'ref-mel.bin'))).buffer);
    assert.strictEqual(mel.frames, ref.frames);
    let md = 0; for (let i = 0; i < r.length; i++) md = Math.max(md, Math.abs(r[i] - mel.data[i]));
    assert(md < 1e-3, 'max difference ' + md);
  });
  await t('model in the app gives the same logits as PyTorch (chunked, within 0.01)', async () => {
    const ort = require(path.join(R, 'analyser.js')).loadOrt();
    const s = await ort.InferenceSession.create(fs.readFileSync(path.join(R, 'app', 'models', 'beat_this_final0.onnx')));
    const L = await BC.runChunked(mel.data, mel.frames, async inp => { const o = await s.run({ spect: new ort.Tensor('float32', inp, [1, 1500, 128]) }); return { beat: o.beat.data, down: o.downbeat.data }; });
    const r = new Float32Array(new Uint8Array(fs.readFileSync(path.join(refDir, 'ref-final0-logits.bin'))).buffer), n = mel.frames;
    let md = 0; for (let i = 0; i < n; i++) md = Math.max(md, Math.abs(L.beat[i] - r[i]), Math.abs(L.down[i] - r[n + i]));
    assert(md < 0.01, 'max difference ' + md);
  });
  await t('beats follow a medley: a new tempo outright, a slow part, and a half-time breakdown keeps the count', () => {
    const fps = BC.FPS, parts = [[160, 40], [76, 40], [110, 40]], n = 120 * fps, act = new Float64Array(n), real = []; let at = 0.4;
    parts.forEach(([bpm, secs], k) => { const end = parts.slice(0, k + 1).reduce((s, p) => s + p[1], 0); for (; at < end; at += 60 / bpm) real.push(at); });
    for (const b of real) for (let f = Math.max(0, Math.floor(b * fps) - 3); f < Math.min(n, b * fps + 4); f++) act[f] = Math.max(act[f], Math.exp(-0.5 * (f - b * fps) ** 2));
    const got = BC.trackBeats(act).map(f => f / fps), near = real.filter(b => got.some(g => Math.abs(g - b) < 0.05)).length / real.length;
    assert(near > 0.96 && Math.abs(got.length - real.length) <= 6, `${(near * 100).toFixed(0)}% of the beats, ${got.length} for ${real.length}`);
    const a2 = new Float64Array(80 * fps), b2 = []; for (let k = 0; k * 60 / 128 < 79; k++) { const b = 0.3 + k * 60 / 128; b2.push(b); if (b > 25 && b < 45 && k % 2) continue; for (let f = Math.max(0, Math.floor(b * fps) - 3); f < Math.min(a2.length, b * fps + 4); f++) a2[f] = Math.exp(-0.5 * (f - b * fps) ** 2); }
    assert(Math.abs(BC.trackBeats(a2).length - b2.length) <= 2, 'the breakdown is counted at the same speed');
  });
  await t('graphics card results: used when they agree with the CPU on the first 30 s, else the CPU does the song', async () => {
    const Lr = new Float32Array(new Uint8Array(fs.readFileSync(path.join(refDir, 'ref-final0-logits.bin'))).buffer), n = mel.frames;
    const good = { beat: Lr.slice(0, n), down: Lr.slice(n, 2 * n), mel: mel.data, frames: n };
    const a = await analyse(x, { engine: 'auto', gpu: good });
    assert.strictEqual(a.device, 'gpu', JSON.stringify(a.gpuCheck)); assert.strictEqual(a.engine, 'beat-this');
    const bad = { ...good, beat: good.beat.map((v, i) => i % 50 < 10 ? -v : v) };   // a card that gets a fifth of it wrong
    const b = await analyse(x, { engine: 'auto', gpu: bad });
    assert.strictEqual(b.gpuCheck.ok, false); assert.strictEqual(b.device, 'cpu'); assert.strictEqual(b.engine, 'beat-this');
    assert(Math.abs(b.beats.length - a.beats.length) <= 1, `${b.beats.length} vs ${a.beats.length} beats`);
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

  // ---------- editing ----------
  const counted = (m) => { const lay = Counts.layout(m); return Array.from(lay.count); };
  const evenly = (b, lo = 0) => { for (let i = Math.max(1, lo); i < b.length; i++) assert(Math.abs(b[i] - b[i - 1] - 0.5) < 1e-9, `beat ${i}: ${b[i] - b[i - 1]}`); };
  const runOk = (c, from) => { for (let i = from + 1; i < c.length; i++) assert.strictEqual(c[i], c[i - 1] % 8 + 1, `count ${i}: ${c[i - 1]} then ${c[i]}`); };
  await t('edit: cutting a whole eight keeps the counts and the beat even', () => {
    const e = Edit.cut(Edit.whole(34), 6, 10);
    assert.deepStrictEqual(e.segs, [{ t0: 0, t1: 6 }, { t0: 10, t1: 34 }]);
    const d = Edit.deriveMap(base(), e, 34);
    assert.strictEqual(d.map.beats.length, 56); evenly(d.map.beats); runOk(counted(d.map), 2);
    assert.strictEqual(d.joins.length, 1); assert.strictEqual(d.joins[0].t, 6); assert.strictEqual(d.srcIndex[10], 18);
    assert.strictEqual(Counts.layout(d.map).phrase[10], 1);
  });
  await t('edit: moving, repeating, and cutting back to the original', () => {
    let e = Edit.move(Edit.whole(34), 2, 6, 14);
    assert.deepStrictEqual(e.segs, [{ t0: 0, t1: 2 }, { t0: 6, t1: 14 }, { t0: 2, t1: 6 }, { t0: 14, t1: 34 }]);
    let d = Edit.deriveMap(base(), e, 34); assert.strictEqual(d.map.beats.length, 64); evenly(d.map.beats); runOk(counted(d.map), 2);
    assert.strictEqual(d.joins.length, 3);
    e = Edit.move(e, 10, 14, 2); assert.deepStrictEqual(e.segs, [{ t0: 0, t1: 34 }], 'moved back = one piece again');
    e = Edit.repeat(Edit.whole(34), 2, 6); assert.strictEqual(Edit.length(e), 38);
    d = Edit.deriveMap(base(), e, 34); assert.strictEqual(d.map.beats.length, 72); evenly(d.map.beats); runOk(counted(d.map), 2);
    assert.strictEqual(Counts.layout(d.map).phrase[d.map.beats.length - 1], 8);
    e = Edit.fadeEnding(Edit.whole(34), 10, 14); assert.strictEqual(Edit.length(e), 14); assert.strictEqual(e.fadeOut, 4);
    assert(Math.abs(Edit.toSource(Edit.cut(Edit.whole(34), 6, 10), 7) - 11) < 1e-9);
  });
  await t('edit: a count fix still works after an edit (the map is re-derived from the song)', () => {
    const e = Edit.cut(Edit.whole(34), 6, 10), d = Edit.deriveMap(base(), e, 34);
    const fixed = Counts.setOne(base(), d.srcIndex[12]), d2 = Edit.deriveMap(fixed, e, 34);
    assert.strictEqual(Counts.layout(d2.map).count[12], 1);
  });
  await t('render: drum hits stay evenly spaced across every join, nothing doubled or lost', () => {
    const sr = 44100, dur = 34, n = sr * dur, L = new Float32Array(n), Rr = new Float32Array(n);
    for (let i = 0; i < n; i++) { const t = i / sr, sec = Math.floor((t - 2) / 4); L[i] = Rr[i] = 0.1 * Math.sin(2 * Math.PI * (220 + 30 * sec) * t); }
    let seed = 1; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
    for (let b = 0; b < 64; b++) { const s0 = Math.round((1 + b * 0.5) * sr); for (let i = 0; i < 0.04 * sr; i++) { const v = 0.8 * rnd() * Math.exp(-i / (0.006 * sr)); L[s0 + i] += v; Rr[s0 + i] += v; } }
    let e = Edit.cut(Edit.whole(dur), 6, 10); e = Edit.move(e, 2, 6, 14); e = Edit.repeat(e, 14, 18);
    const out = Edit.render([L, Rr], sr, e, 0.5);
    assert.strictEqual(out.channels[0].length, Math.round(Edit.length(e) * sr)); assert.strictEqual(out.joins.length, Edit.deriveMap(base(), e, dur).joins.length);
    assert(out.joins.every(j => j.attack), JSON.stringify(out.joins));
    const hits = [], x = out.channels[0];
    for (let i = 1; i < x.length; i++) if (Math.abs(x[i]) > 0.25 && (!hits.length || i - hits[hits.length - 1] > 0.2 * sr)) hits.push(i);
    assert.strictEqual(hits.length, 64 - 8 + 8, 'hits ' + hits.length);
    let worst = 0; for (let i = 1; i < hits.length; i++) worst = Math.max(worst, Math.abs((hits[i] - hits[i - 1]) / sr - 0.5));
    assert(worst < 0.001, 'beat spacing off by ' + (worst * 1000).toFixed(2) + ' ms');
    // no click at a join: between the hits the waveform moves no faster than the pad itself
    for (const j of out.joins) { const a = Math.round((j.t - 0.2) * sr), b = Math.round((j.t - 0.004) * sr); let md = 0; for (let i = a + 1; i < b; i++) md = Math.max(md, Math.abs(x[i] - x[i - 1])); assert(md < 0.01, 'jump ' + md + ' before join ' + j.t); }
  });
  await t('render: a WAV file of the edit', () => {
    const ch = [new Float32Array([0, 0.5, -0.5, 1]), new Float32Array([0, -1, 0.25, 0])];
    const w = Buffer.from(Edit.encodeWav(ch, 48000));
    assert.strictEqual(w.length, 44 + 4 * 2 * 3); assert.strictEqual(w.readUInt32LE(24), 48000); assert.strictEqual(w.readUInt16LE(34), 24);
    assert.strictEqual(w.readIntLE(44 + 3, 3), 0); assert.strictEqual(w.readIntLE(44 + 6, 3), 4194304); assert.strictEqual(w.readIntLE(44 + 9, 3), -8388607);
  });

  // ---------- keys ----------
  // 16 eights at 120 BPM: I IV V I in C major for 8 eights, then the same in D major
  const kSong = (() => {
    const sr = 22050, nb = 128, dur = 1 + nb * 0.5 + 1, x = new Float32Array(Math.round(dur * sr)), prog = [[0, 4, 7], [5, 9, 0], [7, 11, 2], [0, 4, 7]];
    for (let b = 0; b < nb; b++) {
      const chord = prog[Math.floor(b / 4) % 4].map(p => p + (b >= 64 ? 2 : 0)), s0 = Math.round((1 + b * 0.5) * sr);
      for (let i = 0; i < 0.5 * sr; i++) { let v = 0; for (const p of chord) { const f = 261.63 * Math.pow(2, p / 12); v += Math.sin(2 * Math.PI * f * (s0 + i) / sr) + 0.5 * Math.sin(Math.PI * f * (s0 + i) / sr); } x[s0 + i] += 0.08 * v * Math.exp(-i / sr * 2); }
    }
    const beats = Array.from({ length: nb }, (_, i) => 1 + i * 0.5);
    const map = { beats, strength: beats.map(() => 1), isDown: beats.map((_, i) => (i % 4 ? 0 : 1)), meter: 4, anchors: [0] };
    return { x, sr, dur, map, cr: Keys.chroma([x], sr, beats) };
  })();
  await t('keys: every eight gets its key, and the key change is found', () => {
    const sec = Keys.sections(kSong.map, kSong.cr);
    assert.strictEqual(sec.key.map(Keys.short).join(' '), 'C C C C C C C C D D D D D D D D');
    assert.strictEqual(Keys.keyName(0), 'C major'); assert.strictEqual(Keys.keyName(21), 'A minor');
  });
  await t('keys: a cut across the key change is flagged, a cut inside one key is not', () => {
    const B = kSong.map.beats;
    const bad = Edit.cut(Edit.whole(kSong.dur), B[40], B[80]), c = Keys.checkJoins(kSong.map, kSong.cr, bad)[0];
    assert(c.clash && c.keyA === 0 && c.keyB === 2, JSON.stringify(c));
    const ok = Keys.checkJoins(kSong.map, kSong.cr, Edit.cut(Edit.whole(kSong.dur), B[16], B[32]))[0];
    assert(!ok.clash && !ok.jump, JSON.stringify(ok));
  });
  await t('keys: "Try another spot" cuts the same amount where both sides match', () => {
    const B = kSong.map.beats, bad = Edit.cut(Edit.whole(kSong.dur), B[40], B[80]);
    const alt = Keys.anotherSpot(kSong.map, kSong.cr, bad, 1);
    assert(alt, 'found a spot'); assert(Math.abs(Edit.length(alt.edit) - Edit.length(bad)) < 1e-9);
    assert(!Keys.checkJoins(kSong.map, kSong.cr, alt.edit)[0].clash);
  });
  await t('tempo: a join into faster music is flagged', () => {
    const beats = []; let t0 = 1; for (let i = 0; i < 96; i++) { beats.push(t0); t0 += i < 48 ? 0.5 : 0.45; }
    const map = { beats, strength: beats.map(() => 1), isDown: beats.map((_, i) => (i % 4 ? 0 : 1)), meter: 4, anchors: [0] };
    const cr = new Float32Array(96 * 12).fill(1);
    const c = Keys.checkJoins(map, cr, Edit.cut(Edit.whole(t0 + 1), beats[24], beats[56]))[0];
    assert(c.jump && c.tempo < 1, JSON.stringify(c));
  });

  // ---------- sections and fit to a length ----------
  // intro (2 eights, quiet), verse (4, Am F C G), chorus (4, loud, F G C C), verse, chorus, outro (2, quiet)
  const sSong = (() => {
    const sr = 22050, plan = [['i', 2], ['v', 4], ['c', 4], ['v', 4], ['c', 4], ['o', 2]], nb = plan.reduce((s, p) => s + p[1], 0) * 8;
    const dur = 1 + nb * 0.5 + 1, x = new Float32Array(Math.round(dur * sr));
    const chords = { i: [[0, 4, 7]], v: [[9, 12, 16], [5, 9, 12], [0, 4, 7], [7, 11, 14]], c: [[5, 9, 12], [7, 11, 14], [0, 4, 7], [0, 4, 7]], o: [[0, 4, 7]] };
    const loud = { i: 0.03, v: 0.06, c: 0.12, o: 0.03 };
    let b = 0, seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
    for (const [k, n] of plan) for (let e = 0; e < n * 8; e++, b++) {
      const ch = chords[k][Math.floor(e / 4) % chords[k].length], s0 = Math.round((1 + b * 0.5) * sr);
      for (let i = 0; i < 0.5 * sr; i++) { let v = 0; for (const p of ch) v += Math.sin(2 * Math.PI * 220 * Math.pow(2, p / 12) * (s0 + i) / sr); x[s0 + i] += loud[k] * v; }
      if (k === 'c' || k === 'v') for (let i = 0; i < 0.1 * sr; i++) { const t = i / sr; x[s0 + i] += (k === 'c' ? 0.5 : 0.3) * Math.sin(2 * Math.PI * (50 + 70 * Math.exp(-t * 30)) * t) * Math.exp(-t * 25) + 0.05 * rnd() * Math.exp(-t * 80); }
    }
    const beats = Array.from({ length: nb }, (_, i) => 1 + i * 0.5);
    const map = { beats, strength: beats.map(() => 1), isDown: beats.map((_, i) => (i % 4 ? 0 : 1)), meter: 4, anchors: [0] };
    return { sr, dur, map, cr: Keys.chroma([x], sr, beats), en: Sections.energy([x], sr, beats) };
  })();
  await t('sections: intro, verse, chorus, verse, chorus, outro are found', () => {
    const secs = Sections.detect(sSong.map, sSong.cr, sSong.en), L = Sections.list(sSong.map, secs);
    const at = L.map(s => `${s.label}@${s.a / 8}`).join(' ');
    assert.strictEqual(at, 'Intro@0 Verse@2 Chorus@6 Verse@10 Chorus@14 Outro@18', at);
    assert.deepStrictEqual(L.map(s => s.name), ['Intro', 'Verse 1', 'Chorus 1', 'Verse 2', 'Chorus 2', 'Outro']);
  });
  await t('sections of a made-up pop song (intro, verse, pre-chorus, chorus x2, bridge, chorus x2, outro), with and without its lyrics', () => {
    const Syn = require('./synth-song.js');
    for (const [form, bpm, need, needWords] of [[Syn.POP, 120, 34, 36], [Syn.POP, 96, 30, 36], [Syn.ROCK, 100, 26, 32]]) {
      const s = Syn.make(form, { bpm }), cr = Keys.chroma(s.ch, s.sr, s.map.beats), en = Sections.energy(s.ch, s.sr, s.map.beats);
      // lyrics written down from the singing mishear words: every other line of each repeat gets one word wrong
      const seen = new Map(), misheard = s.lyrics.map(l => { const n = (seen.get(l.text) || 0) + 1; seen.set(l.text, n); const w = l.text.split(' ');
        if (n > 1 && w.length >= 4 && n % 2 === 0) w[w.length - 2] = 'mmm'; return { ...l, text: w.join(' ') }; });
      for (const lyrics of [null, s.lyrics, misheard]) {
        const L = Sections.list(s.map, Sections.detect(s.map, cr, en, { lyrics })), got = [];
        for (const x of L) for (let e = x.a / 8; e < x.b / 8; e++) got[e] = x.label;
        const ok = s.labelOfEight.filter((l, i) => l === got[i]).length, at = L.map(x => `${x.name}@${x.a / 8}`).join(' ');
        assert(ok >= (lyrics ? needWords : need), `${bpm} BPM ${lyrics ? 'with' : 'without'} lyrics: ${ok}/${s.labelOfEight.length} eights named right: ${at}`);
        if (lyrics) assert.strictEqual(L.filter(x => x.label === 'Chorus').length, 4, 'four choruses, the last two back to back: ' + at);
      }
    }
  });
  await t('one beat too many at the very end does not change the sections', () => {
    const Syn = require('./synth-song.js'), s = Syn.make(Syn.ROCK, { bpm: 124 }), B = s.map.beats, per = B[1] - B[0];
    const more = { ...s.map, beats: [...B, B[B.length - 1] + per], strength: [...s.map.strength, 1], isDown: [...s.map.isDown, true] };
    const names = m => { const cr = Keys.chroma(s.ch, s.sr, m.beats); return Sections.list(m, Sections.detect(m, cr, Sections.energy(s.ch, s.sr, m.beats))).map(x => `${x.label}@${x.a / 8}`).join(' '); };
    assert.strictEqual(names(more), names(s.map));
  });
  await t('a song that hardly changes is still cut into sections of at most 8 eights', () => {
    const Syn = require('./synth-song.js'), s = Syn.make([['Verse', 26, { chords: ['Am', 'F', 'C', 'G'], loud: 0.55, drums: 1 }]], { bpm: 120 });
    const cr = Keys.chroma(s.ch, s.sr, s.map.beats), L = Sections.list(s.map, Sections.detect(s.map, cr, Sections.energy(s.ch, s.sr, s.map.beats)));
    assert(L.length >= 4 && L.every(x => x.b - x.a <= 64), L.map(x => `${x.name} ${(x.b - x.a) / 8}`).join(', '));
  });
  await t('"sound already processed" notes in WAV and MP3 files, read back by the players\' reader', () => {
    const SIP = require('./si-processed.js'), Mp3 = require(path.join(R, 'app', 'js', 'mp3.js')), note = { fixer: 'OrbitalDebris Default', verb: true, by: 'si-music-editor', version: '0.31.0' };
    const ch = [new Float32Array(4410).fill(0.1), new Float32Array(4410).fill(-0.1)];
    const plain = new Uint8Array(Edit.encodeWav(ch, 44100, 24)), noted = new Uint8Array(Edit.encodeWav(ch, 44100, 24, { comment: 'SI_PROCESSED=' + JSON.stringify(note) }));
    assert.strictEqual(SIP.fromBytes(plain), null);
    assert.deepStrictEqual(SIP.fromBytes(noted), { fixer: 'OrbitalDebris Default', verb: true, by: 'si-music-editor' });
    assert.strictEqual(Edit.sampleRateOf(noted), 44100); assert.strictEqual(noted.length - plain.length, new DataView(noted.buffer).getUint32(40, true) + 8, 'only the LIST chunk was added');
    const dataAt = noted.length - 4410 * 2 * 3 - 8; assert.strictEqual(String.fromCharCode(...noted.subarray(dataAt, dataAt + 4)), 'data', 'the music comes after the note');
    // MP3: a fake one with LAME's ID3v2.3 tag, and one without any tag
    const tag = [0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 12, 0x54, 0x49, 0x54, 0x32, 0, 0, 0, 2, 0, 0, 0, 0x41], frame = [0xff, 0xfb, 0x90, 0x64, 1, 2, 3];
    for (const f of [new Uint8Array([...tag, ...frame]), new Uint8Array(frame)]) {
      const out = Mp3.addTxxx(f, 'SI_PROCESSED', JSON.stringify(note));
      assert.deepStrictEqual(SIP.fromBytes(out), { fixer: 'OrbitalDebris Default', verb: true, by: 'si-music-editor' });
      assert.deepStrictEqual(Array.from(out.subarray(Mp3.id3Size(out))), frame, 'the audio is untouched, right after the tag');
    }
  });
  await t('times never show 60 seconds (1:59.97 is 2:00.0)', () => {
    const Lyrics = require(path.join(R, 'app', 'js', 'lyrics.js'));
    assert.strictEqual(Lyrics.fmt(119.97), '2:00.0'); assert.strictEqual(Lyrics.fmt(59.96), '1:00.0'); assert.strictEqual(Lyrics.fmt(61.24), '1:01.2');
  });
  await t('music theory: chords on every beat of a made-up song, chord moves, 32-count phrases, cut words, endings', () => {
    const Theory = require(path.join(R, 'app', 'js', 'theory.js')), Syn = require('./synth-song.js');
    const NOTE = { C: 0, 'C#': 1, D: 2, Eb: 3, E: 4, F: 5, 'F#': 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };
    for (const [form, bpm] of [[Syn.POP, 120], [Syn.ROCK, 100]]) {
      const s = Syn.make(form, { bpm }), cr = Keys.chroma(s.ch, s.sr, s.map.beats), ch = Theory.chords(cr, s.map), truth = [];
      for (const [, e, o] of form) for (let x = 0; x < e * 8; x++) { const m = o.chords[Math.floor(x / 4) % o.chords.length].match(/^([A-G][b#]?)(m?)$/); truth.push(NOTE[m[1]] + (m[2] ? 12 : 0)); }
      const ok = truth.filter((c, i) => ch[i] === c).length;
      assert(ok >= 0.97 * truth.length, `${bpm} BPM: ${ok}/${truth.length} chords right (the bass note tells F from Am and C from Em)`);
      if (form === Syn.POP) {
        const keys = Keys.sections(s.map, cr), secs = Sections.list(s.map, Sections.detect(s.map, cr, Sections.energy(s.ch, s.sr, s.map.beats))), B = s.map.beats;
        // a cut of four whole 8s from a section start is on a phrase; one that starts on the 2nd 8 is not
        const a = secs[1].a, onP = { segs: [{ t0: 0, t1: B[a] }, { t0: B[a + 32], t1: s.duration }], fadeOut: 0 };
        const mid = { segs: [{ t0: 0, t1: B[a + 8] }, { t0: B[a + 40], t1: s.duration }], fadeOut: 0 };
        const j1 = Theory.joins(s.map, ch, keys, onP, secs, null)[0], j2 = Theory.joins(s.map, ch, keys, mid, secs, null)[0];
        assert(j1.phraseA && j1.phraseB && /on a 32-count phrase/.test(j1.text), j1.text);
        assert(!(j2.phraseA && j2.phraseB) && j2.penalty > j1.penalty - 4 * (1 - j1.motion.score) + 1, j2.text);
        // a cut in the middle of a sung line is flagged
        const L = s.lyrics, line = L.find(l => l.text && l.t > B[a + 8]), t = line.t + 1;
        const wordsCut = Theory.joins(s.map, ch, keys, { segs: [{ t0: 0, t1: t }, { t0: t + 8, t1: s.duration }], fadeOut: 0 }, secs, L)[0];
        assert(wordsCut.line && /cuts the sung line/.test(wordsCut.text), wordsCut.text);
      }
    }
    // chord names, numerals and moves
    assert.strictEqual(Theory.name(18), 'F♯m'); assert.strictEqual(Theory.roman(21, 0), 'vi'); assert.strictEqual(Theory.roman(10, 0), '♭VII');
    assert.strictEqual(Theory.roman(16, 21), 'v'); assert.strictEqual(Theory.roman(4, 21), 'V');
    assert(/resolves home/.test(Theory.motion(7, 0, 0).text) && Theory.motion(7, 0, 0).score === 1);
    assert(/amen/.test(Theory.motion(5, 0, 0).text));
    assert(Theory.motion(1, 6 + 12, 0).score < 0.4, 'two chords from outside the key');
    assert(Theory.motion(0, 21, 0).score >= 0.8, 'relative chords');
  });
  await t('fit to a length: close to the time, whole sections or eights, the ending kept, joins checked', () => {
    const secs = Sections.detect(sSong.map, sSong.cr, sSong.en);
    for (const target of [60, 50, 45, 100]) {
      const res = Sections.fit(sSong.map, sSong.cr, secs, sSong.dur, target);
      assert(res.length, 'answers for ' + target);
      const r = res[0]; assert(Math.abs(r.length - target) <= 4.5, `${target}: ${r.length} (${r.about})`);
      assert(!r.bad, r.about);
      const d = Edit.deriveMap(sSong.map, r.edit, sSong.dur); evenly(d.map.beats); runOk(counted(d.map), 0);
    }
    const r = Sections.fit(sSong.map, sSong.cr, secs, sSong.dur, 50)[0];
    assert(/takes out (Verse [12] and Chorus [12]|Chorus 1 and Verse 2)/.test(r.about) && /own ending/.test(r.about), r.about);
  });
  await t('find this song: from its words, its file name and tags; buy and stream links (canned answers)', async () => {
    const Links = require(path.join(R, 'songlinks.js')), fake = require('./fake-net.js'), Tags = require(path.join(R, 'tags.js'));
    Links.setFetch(fake);
    // the name in the file: ID3v2.3 title and artist
    const frame = (id, txt) => { const b = Buffer.from('\0' + txt, 'latin1'), h = Buffer.alloc(10); h.write(id, 0, 'latin1'); h.writeUInt32BE(b.length, 4); return Buffer.concat([h, b]); };
    const body = Buffer.concat([frame('TIT2', 'Rodeo In Space'), frame('TPE1', 'The Test Band')]), hd = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, body.length]);
    assert.deepStrictEqual(Tags.read(Buffer.concat([hd, body, Buffer.alloc(100)])), { title: 'Rodeo In Space', artist: 'The Test Band', album: '' });
    assert.deepStrictEqual(Tags.read(Buffer.alloc(200)), { title: '', artist: '', album: '' });
    // file names teachers use
    const names = n => Links.nameHints({ name: n }).map(h => h.title);
    assert.strictEqual(names('Disc 2 20 - New York, New York.mp3')[0], 'New York, New York');
    assert.strictEqual(names('JrTeenLargeGroup_FunkyTown.mp3')[0], 'Funky Town');
    assert.strictEqual(names('Mastered_PTDesignerMusic.mp3')[0], 'Designer Music');
    assert.strictEqual(names('BeautifulDreamer1212024.mp3')[0], 'Beautiful Dreamer');
    assert.strictEqual(names('eMastered_Rodeo In Space_HD.wav')[0], 'Rodeo In Space');
    assert.deepStrictEqual(Links.nameHints({ name: 'x.mp3', tags: { title: '06 - Under The Sea', artist: 'Alan Menken' } })[0], { artist: 'Alan Menken', title: 'Under The Sea' });
    // from the words: the lyrics that hold what was sung win; words that match nothing find nothing
    const sung = ['Hold on to the sky', 'We dance till the morning', 'Turn it around', 'Hold on to the sky'];
    assert.deepStrictEqual(Links.hookLines(sung)[0], 'hold on to the sky');
    let r = await Links.findByWords({ lines: sung, hints: [{ artist: '', title: 'learn test' }], seconds: 41 });
    assert.strictEqual(r.title, 'Hold On To The Sky'); assert.strictEqual(r.how, 'words'); assert(r.score > 0.9, r.score);
    assert(/Hold on to the sky/.test(r.lyrics.synced));
    // a medley (most of what's sung is from other songs): found from its sung title and a few whole lines
    const medley = ['Rolling thunder over distant water', 'Shiny neon night', 'Lights are flashing on the boulevard', 'Paper planes keep falling from the window',
      'Shiny neon night', 'Everybody moving with a beating heart', 'Golden river carry me away tonight', 'Shiny neon night', 'Silver trains are leaving early morning', 'Winter roses dancing quietly'];
    assert.strictEqual(Links.hookPhrases(medley)[0], 'shiny neon night');
    assert(Links.wordMatch(medley.join(' '), 'Lights are flashing on the boulevard Shiny neon night Everybody moving with a beating heart') < 0.4, 'most words are from elsewhere');
    r = await Links.findByWords({ lines: medley, hints: [{ artist: 'Madonna', title: 'Megamix Medley' }], seconds: 634 });
    assert.strictEqual(r.title, 'Shiny Neon Night', JSON.stringify(r)); assert.strictEqual(r.how, 'words');
    r = await Links.findByWords({ lines: ['Completely different words here', 'Nothing like that song at all'], hints: [], seconds: 41 });
    assert(r.none);
    // from the file name alone: the title must match, and the length
    r = await Links.findByWords({ hints: Links.nameHints({ name: 'eMastered_Rodeo In Space_HD.wav' }), seconds: 41 });
    assert.strictEqual(r.title, 'Rodeo In Space'); assert.strictEqual(r.how, 'name');
    assert((await Links.findByWords({ hints: Links.nameHints({ name: 'eMastered_Rodeo In Space_HD.wav' }), seconds: 120 })).none, 'a different length: not that song');
    assert(Links.isSpotify('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=x') && !Links.isSpotify('https://example.com/track/1'));
    const byLink = await Links.whereToBuy({ url: 'https://open.spotify.com/track/abc' });
    assert.strictEqual(byLink.title, 'Rodeo In Space');
    assert.deepStrictEqual(byLink.links.filter(l => !l.search).map(l => l.name), ['iTunes Store', 'Amazon', 'Apple Music', 'Spotify', 'YouTube']);
    const byName = await Links.whereToBuy({ artist: 'The Test Band', title: 'Rodeo in Space', seconds: 151 });
    assert.strictEqual(byName.price, '1.29 USD'); assert(byName.links.find(l => l.id === 'amazonStore' && !l.search), 'Amazon link from Odesli');
    const none = await Links.whereToBuy({ artist: 'Nobody', title: 'Nothing' });
    assert.deepStrictEqual(none.links.map(l => l.search), [true, true, true, true], 'falls back to store searches');
    assert(none.links[1].url.includes('amazon.com/s?k=Nobody%20Nothing'));
  });
  await t('effects: Audio Fixer and Mid Verb modules load, take the settings and change the sound', async () => {
    const Effects = require(path.join(R, 'app', 'js', 'effects.js'));
    const mods = await Effects.load(f => fs.readFileSync(path.join(R, 'app', 'modules', f)));
    assert.strictEqual(mods.fixer.params.length, 63); assert.strictEqual(mods.verb.params.length, 7);
    for (const p of Effects.FIXER_PRESETS) for (const k of Object.keys(p.v)) assert(k in mods.fixer.sym, 'Audio Fixer has no ' + k);
    for (const p of Effects.VERB_PRESETS) for (const k of Object.keys(p.v)) assert(k in mods.verb.sym, 'Mid Verb has no ' + k);
    // the plugin's own defaults, untouched
    const dv = Effects.valuesOf(mods.fixer, { v: {} });
    assert.deepStrictEqual([dv.glue, dv.b1_thr, dv.ceiling, dv.limiter, dv.hum, dv.lowcut, dv.b4_width], [50, -20, -0.3, 1, 2, 80, 130]);
    assert.strictEqual(Effects.presetOf('fixer', mods.fixer, { v: {} }), 'fresh');
    // a preset as the plugin applies it: unlisted settings back to default, Input and Volume kept
    let part = { on: false, v: { output: -3, b2_ratio: 6, glue: 10 } };
    part = Effects.applyPreset('fixer', part, 'youtube');
    const y = Effects.valuesOf(mods.fixer, part);
    assert.deepStrictEqual([part.on, y.glue, y.ceiling, y.output, y.b2_ratio], [true, 75, -1, -3, 2]);
    assert.strictEqual(Effects.presetOf('fixer', mods.fixer, part), 'youtube');
    assert.strictEqual(Effects.presetOf('verb', mods.verb, Effects.applyPreset('verb', { v: {} }, 'hall')), 'hall');
    assert.deepStrictEqual(Effects.tidy({ fixer: { on: true, weight: 0.2, glue: 0.5 } }).fixer, { on: true, v: {} }, 'old settings start from the defaults');
    // run each module as the worklet does: 128 samples at a time
    const WASI = { wasi_snapshot_preview1: { fd_close: () => 0, fd_seek: () => 0, fd_write: () => 0, proc_exit: () => 0 } };
    const sr = 44100, n = 128 * 690, x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = (i < sr ? 0.3 : 0) * Math.sin(2 * Math.PI * 110 * i / sr) * (1 + 0.5 * Math.sin(2 * Math.PI * 2 * i / sr));
    const run = (mod, vals) => {
      const e = new WebAssembly.Instance(mod.module, WASI).exports; if (e._initialize) e._initialize();
      e.si_init(sr); for (const [k, v] of Object.entries(vals)) if (k in mod.sym) e.si_set(mod.sym[k], v); e.si_init(sr);
      const y = new Float32Array(n);
      for (let at = 0; at < n; at += 128) {
        const m = e.memory.buffer, L = new Float32Array(m, e.si_in(0), 128), Rr = new Float32Array(m, e.si_in(1), 128);
        L.set(x.subarray(at, at + 128)); Rr.set(x.subarray(at, at + 128)); e.si_process(128);
        y.set(new Float32Array(e.memory.buffer, e.si_out(0), 128), at);
      }
      return y;
    };
    const fixed = run(mods.fixer, Effects.valuesOf(mods.fixer, Effects.applyPreset('fixer', { v: {} }, 'youtube'))), verbed = run(mods.verb, Effects.valuesOf(mods.verb, { v: { mix: 40, length: 2 } }));
    assert(fixed.every(Number.isFinite) && verbed.every(Number.isFinite), 'finite output');
    let d = 0; for (let i = 0; i < sr; i++) d += Math.abs(fixed[i] - x[i]); assert(d / sr > 1e-3, 'Audio Fixer changes the sound');
    let tail = 0; for (let i = sr + 2000; i < sr + 20000; i++) tail = Math.max(tail, Math.abs(verbed[i])); assert(tail > 1e-3, 'Mid Verb rings on after the music stops: ' + tail);
  });
  await t('lyrics: LRC parsed, lines placed on the counts and carried through a cut and a repeat; LRCLIB lookup', async () => {
    const Lyrics = require(path.join(R, 'app', 'js', 'lyrics.js'));
    const L = Lyrics.parse('[ar: Someone]\n[offset:+500]\n[00:04.50]Second\n[00:01.00][00:08.00]Chorus line\n[00:12.25]<00:12.25>Word <00:12.80>timed\nno stamp');
    assert.deepStrictEqual(L.map(l => [l.t, l.text]), [[0.5, 'Chorus line'], [4, 'Second'], [7.5, 'Chorus line'], [11.75, 'Word timed']]);
    // a steady 120 BPM song: beat every 0.5 s from 0, counts of 8 = 4 s
    const beats = []; for (let i = 0; i < 64; i++) beats.push(i * 0.5);
    const map = { meter: 4, beats, strength: beats.map(() => 1), isDown: beats.map((_, i) => i % 4 === 0), anchors: [0] };
    const whole = Edit.whole(32);
    let p = Lyrics.place(L, map, whole, 0, 32);
    assert.deepStrictEqual(p.map(q => [q.eight, q.count]), [[1, 2], [2, 1], [2, 8], [3, 8]]);
    // cut the 2nd eight (4..8 s): "Second" goes, later lines move 4 s earlier
    const cut = { segs: [{ t0: 0, t1: 4 }, { t0: 8, t1: 32 }], fadeOut: 0 };
    // as spans along the timeline: a cut through a line shows as a cut end and, after the join, a cut start
    const sp = Lyrics.spans([{ t: 1, text: 'one' }, { t: 5, text: 'two' }, { t: 9, text: 'three', end: 11 }], { beats: [] }, { segs: [{ t0: 0, t1: 6 }, { t0: 10, t1: 20 }], fadeOut: 0 }, 0, 20);
    assert.deepStrictEqual(sp.map(q => [q.text, q.t, q.end, q.cutStart, q.cutEnd]), [['one', 1, 5, false, false], ['two', 5, 6, false, true], ['three', 6, 7, true, false]]);
    p = Lyrics.place(L, map, cut, 0, 32);
    assert.deepStrictEqual(p.map(q => q.text), ['Chorus line', 'Word timed']); assert(Math.abs(p[1].t - 7.75) < 1e-9);
    // repeat the first eight: its line shows twice
    p = Lyrics.place(L, map, { segs: [{ t0: 0, t1: 4 }, { t0: 0, t1: 32 }], fadeOut: 0 }, 0, 32);
    assert.strictEqual(p.filter(q => q.text === 'Chorus line').length, 3);
    // shift: the recording starts 1 s later than the one the lyrics were timed to
    assert.strictEqual(Lyrics.place(L, map, whole, 1, 32)[1].t, 5);
    assert(/8 #2, count 1\s+Second/.test(Lyrics.asText(Lyrics.place(L, map, whole, 0, 32))));
    const Links = require(path.join(R, 'songlinks.js')); Links.setFetch(require('./fake-net.js'));
    const exact = await Links.lyrics({ artist: 'The Test Band', title: 'Rodeo In Space', seconds: 40 });
    assert.strictEqual(exact.id, 42); assert(/We ride tonight/.test(exact.synced));
    const searched = await Links.lyrics({ artist: '', title: 'Rodeo In Space', seconds: 41 });
    assert.strictEqual(searched.id, 42, 'the search result closest in length');
    assert.strictEqual((await Links.lyrics({ artist: 'X', title: 'Nothing like it', seconds: 100 })).none, true);
  });
  await t('transcriber: picks the files for this computer, downloads (stoppable, goes on where it was), serves only its own files; cleans Whisper\'s words', async () => {
    const Tx = require(path.join(R, 'transcriber.js')), Transcribe = require(path.join(R, 'app', 'js', 'transcribe.js'));
    const fake = require('./fake-net.js'), tree = fake.HF_TREE;
    const gpu = Tx.plan(tree, { f16: true }), cpu = Tx.plan(tree, { f16: false });
    assert.deepStrictEqual(gpu.dtype, { encoder_model: 'fp16', decoder_model_merged: 'q4' }); assert.strictEqual(gpu.device, 'webgpu');
    assert.deepStrictEqual(cpu.dtype, { encoder_model: 'q8', decoder_model_merged: 'q8' }); assert.strictEqual(cpu.device, 'wasm');
    assert(gpu.files.some(f => f.path === 'onnx/encoder_model_fp16.onnx_data'), 'the weights next to the graph');
    assert.deepStrictEqual(gpu.external, { 'encoder_model_fp16.onnx': 1, 'decoder_model_merged_q4.onnx': 0 });
    assert(!gpu.files.some(f => /README|merged\.onnx$|^onnx\/decoder_model\.onnx$/.test(f.path)), 'nothing it does not need');
    assert(gpu.files.some(f => f.path === 'tokenizer.json') && gpu.files.some(f => f.path === 'preprocessor_config.json'));
    assert.strictEqual(gpu.total, gpu.files.reduce((a, f) => a + f.size, 0));
    assert.throws(() => Tx.plan(tree.filter(f => !/decoder_model_merged/.test(f.path)), { f16: true }), /decoder/);
    assert.throws(() => Tx.plan([]), /empty/);
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sme-tx-'));
    try {
      // stopped part-way: nothing is installed, the finished files stay
      const sig = { cancelled: false }; let calls = 0;
      await assert.rejects(Tx.install(gpu, dir, { fetch: fake, signal: sig, onProgress: () => { if (++calls === 3) sig.cancelled = true; } }), /stopped/);
      assert.strictEqual(Tx.state(dir).installed, false);
      const before = fake.state.hf.length, prog = [];
      const st = await Tx.install(gpu, dir, { fetch: fake, onProgress: p => prog.push(p) });
      assert(st.installed && st.dtype.encoder_model === 'fp16');
      assert(fake.state.hf.length - before < gpu.files.length, 'the files already there were not fetched again');
      assert.strictEqual(prog[prog.length - 1].got, gpu.total);
      const enc = Tx.serve(dir, '/v', 'sme-model://local/models/onnx-community/whisper-large-v3-turbo/onnx/encoder_model_fp16.onnx');
      assert.strictEqual(fs.statSync(enc).size, 3000);
      assert.strictEqual(Tx.serve(dir, '/v', 'sme-model://local/models/../settings.json'), null);
      assert.strictEqual(Tx.serve(dir, '/v', 'sme-model://local/models/%2e%2e/%2e%2e/x'), null);
      assert.strictEqual(Tx.serve(dir, '/v', 'sme-model://local/ort/../../main.js'), null);
      assert.strictEqual(Tx.serve(dir, '/v', 'sme-model://local/ort/ort-wasm-simd-threaded.jsep.wasm'), path.resolve('/v', 'ort-wasm-simd-threaded.jsep.wasm'));
      assert.strictEqual(Tx.serve(dir, '/v', 'sme-model://other/models/x'), null);
      // a file changed on disk means it isn't installed any more
      fs.writeFileSync(enc, 'x'); assert.strictEqual(Tx.state(dir).installed, false);
      await Tx.remove(dir); assert(!fs.existsSync(path.join(dir, 'models')));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    const lines = Transcribe.lines([
      { text: ' ♪', timestamp: [0, 2] }, { text: ' (upbeat music)', timestamp: [2, 3] }, { text: ' Hello there ♪', timestamp: [3.004, 5] },
      { text: ' Hello there', timestamp: [3.5, 5] }, { text: ' Thank you for watching.', timestamp: [9, 12] },
      { text: ' la la la la la la la la la la la la la la', timestamp: [12, 20] }, { text: ' Late', timestamp: [70, null] }, { text: 'Second', timestamp: [6, 8] }], 60);
    assert.deepStrictEqual(lines.map(l => [l.t, l.text]), [[3, 'Hello there'], [6, 'Second']]);
    assert.strictEqual(Transcribe.chunkCount(25), 1); assert.strictEqual(Transcribe.chunkCount(180), 9);
  });
  await t('reviewing and fixing audio: broken samples, offset, out of phase, a missing side, clipping, the peak at 98%', () => {
    const AF = require(path.join(R, 'app', 'js', 'audiofix.js')), sr = 8000, n = sr * 2;
    const L = new Float32Array(n), Rr = new Float32Array(n);
    for (let i = 0; i < n; i++) { L[i] = 0.4 * Math.sin(2 * Math.PI * 220 * i / sr) + 0.05; Rr[i] = -L[i] + 0.1; }
    L[100] = NaN; L[200] = Infinity;
    for (let i = 4000; i < 4010; i++) L[i] = 1;   // a clipped spot
    let r = AF.fix([L, Rr], sr);
    assert.strictEqual(r.bad, 2); assert(r.dc && r.flipped && r.clipped === 1, JSON.stringify(r));
    let pk = 0, c = 0, ll = 0, rr = 0; for (let i = 0; i < n; i++) { pk = Math.max(pk, Math.abs(L[i]), Math.abs(Rr[i])); c += L[i] * Rr[i]; ll += L[i] * L[i]; rr += Rr[i] * Rr[i]; }
    assert(Math.abs(pk - 0.98) < 1e-4, 'peak ' + pk); assert(c / Math.sqrt(ll * rr) > 0.9, 'in phase now');
    assert(r.notes.some(x => /out of phase/.test(x)) && r.notes.some(x => /98%/.test(x)));
    // a stereo file with one side missing plays the other side on both
    const A = new Float32Array(n).map((_, i) => 0.2 * Math.sin(i / 7)), B = new Float32Array(n);
    r = AF.fix([A, B], sr); assert.strictEqual(r.filled, 'right'); assert(Math.abs(B[123] - A[123]) < 1e-9);
    // bass out of phase between the sides gets centred; the highs keep their stereo
    const BL = new Float32Array(n), BR = new Float32Array(n);
    for (let i = 0; i < n; i++) { const lo = 0.15 * Math.sin(2 * Math.PI * 50 * i / sr), hi = 0.3 * Math.sin(2 * Math.PI * 2000 * i / sr); BL[i] = lo + hi; BR[i] = -lo + 0.3 * Math.sin(2 * Math.PI * 2000 * i / sr + 1); }
    r = AF.fix([BL, BR], sr); assert(r.bassCentred && !r.flipped, JSON.stringify(r));
    let s50 = 0; for (let i = sr / 2; i < n - sr / 2; i++) s50 += (BL[i] - BR[i]) * Math.sin(2 * Math.PI * 50 * i / sr);
    assert(Math.abs(s50 / (n - sr)) < 0.05, 'the 50 Hz is the same on both sides now: ' + s50 / (n - sr));
    // clicks go, the music stays; drum hits are not clicks
    { const sr2 = 44100, m = sr2 * 2, hit = i => (i % 22050 < 4000 ? 0.7 * Math.exp(-(i % 22050) / 900) * Math.sin(i * 0.9 + 1) : 0), clean = new Float32Array(m).map((_, i) => 0.25 * Math.sin(i / 30) + hit(i)), x = clean.slice();
      assert.strictEqual(AF.declick(clean.slice(), sr2), 0, 'a drum hit is left alone');
      for (const i of [9000, 33000, 60000]) { x[i] += 0.6; x[i + 1] += 0.55; }
      assert.strictEqual(AF.declick(x, sr2), 3); let d = 0; for (let i = 0; i < m; i++) d = Math.max(d, Math.abs(x[i] - clean[i])); assert(d < 0.01, 'the wave is back: ' + d); }
    // a clipped sine gets its tops back
    { const sr2 = 44100, full = new Float32Array(sr2).map((_, i) => 1.15 * Math.sin(2 * Math.PI * 440 * i / sr2)), x = full.map(v => Math.max(-1, Math.min(1, v))), err = y => { let e = 0; for (let i = 0; i < y.length; i++) e += (y[i] - full[i]) ** 2; return e; };
      const was = err(x); assert(AF.declip(x, sr2) > 800); assert(err(x) < was * 0.3, `closer to the real wave: ${err(x)} of ${was}`); }
    // one side 6 dB down is brought up
    { const a = new Float32Array(sr * 14).map((_, i) => 0.5 * Math.sin(i / 9)), b = a.map(v => v * 0.5); r = AF.fix([a, b], sr); assert.strictEqual(r.balanced, 'right'); assert(Math.abs(a[777] - b[777]) < 0.01); }
    // already right: only levelled
    const M = new Float32Array(n).map((_, i) => 0.98 * Math.sin(i / 5));
    r = AF.fix([M], sr); assert(!r.gainDb && !r.dc && !r.flipped, JSON.stringify(r));
  });

  await t('transitions: every kind keeps the length and the counts, singing gets a dissolve, endings ring on, volume and fade in', () => {
    const sr = 22050, dur = 16, n = sr * dur, bl = 0.5;
    const ch = [new Float32Array(n), new Float32Array(n)];
    for (let i = 0; i < n; i++) { const tt = i / sr, v = 0.3 * Math.sin(2 * Math.PI * 220 * tt) + ((tt % bl) < 0.03 ? 0.4 * Math.sin(2 * Math.PI * 70 * tt) : 0); ch[0][i] = v; ch[1][i] = v; }
    const base = Edit.cut(Edit.whole(dur), 4, 8);
    const plain = Edit.render(ch, sr, base, bl).channels[0];
    const diff = (x, a, b) => { let d = 0; for (let i = Math.round(a * sr); i < Math.round(b * sr); i++) d = Math.max(d, Math.abs(x[i] - plain[i])); return d; };
    for (const type of Object.keys(Edit.TX)) {
      const e = Edit.setTx(base, 1, type), r = Edit.render(ch, sr, e, bl), o = r.channels[0];
      assert.strictEqual(o.length, plain.length, type + ' keeps the length');
      assert(o.every(Number.isFinite), type + ' has no broken samples');
      assert.strictEqual(r.joins[0].type, type);
      assert(diff(o, 0, 3.7 - Edit.TX[type].beats * bl) < 1e-6, type + ' leaves the music well before the join alone');
      if (type !== 'cut' && type !== 'dissolve') assert(diff(o, 3, 4) > 0.05, type + ' changes the last beats');
      // the map (the counts) never moves
      assert.deepStrictEqual(Edit.deriveMap({ beats: [0.5, 1, 1.5], strength: [1, 1, 1], isDown: [1, 0, 0], anchors: [0], meter: 4 }, e, dur).joins.length, 1);
    }
    // a clean cut where singing carries over becomes a dissolve of about half a beat
    const r = Edit.render(ch, sr, base, bl, { carry: [true] });
    assert(r.joins[0].auto && r.joins[0].type === 'dissolve' && r.joins[0].xfade >= 0.12, JSON.stringify(r.joins[0]));
    // a set transition wins over the automatic dissolve
    assert.strictEqual(Edit.render(ch, sr, Edit.setTx(base, 1, 'stutter'), bl, { carry: [true] }).joins[0].type, 'stutter');
    // the transition stays with its join through another edit
    const moved = Edit.cut(Edit.setTx(base, 1, 'echo'), 10, 12);
    assert.strictEqual(Edit.txOf(moved, 1).type, 'echo');
    // back to a clean cut clears it
    assert.strictEqual(Edit.setTx(Edit.setTx(base, 1, 'echo'), 1, 'cut').tx, undefined);
    // endings: echo and reverb ring on past the last count, the others keep the length
    const echoEnd = Edit.render(ch, sr, Edit.setTx(base, 2, 'echo'), bl);
    assert(echoEnd.channels[0].length > plain.length && echoEnd.ending === 'echo');
    let tail = 0; for (let i = plain.length + sr * 0.2; i < plain.length + sr; i++) tail = Math.max(tail, Math.abs(echoEnd.channels[0][i]));
    assert(tail > 0.01, 'the echo rings on: ' + tail);
    assert.strictEqual(Edit.render(ch, sr, Edit.setTx(base, 2, 'tapestop'), bl).channels[0].length, plain.length);
    assert(!Edit.isWhole(Edit.setTx(Edit.whole(dur), 1, 'tapestop'), dur), 'an ending on the whole song is an edit');
    // louder / quieter by song time, ramped
    const v = Edit.setVolume(base, 1, 3, -6);
    assert.deepStrictEqual(v.vol, [{ s0: 1, s1: 3, db: -6 }]);
    const vo = Edit.render(ch, sr, v, bl).channels[0];
    let pa = 0, pb = 0; for (let i = 1.5 * sr; i < 2.5 * sr; i++) { pa += vo[i] ** 2; pb += plain[i] ** 2; }
    assert(Math.abs(10 * Math.log10(pa / pb) + 6) < 0.2, 'quieter by 6 dB');
    assert.strictEqual(Edit.setVolume(v, 0, 4, 0).vol, undefined, 'back to 0 dB clears it');
    // fade in: starts at the selection, silent at the start
    const f = Edit.fadeStart(base, 2, 4), fo = Edit.render(ch, sr, f, bl).channels[0];
    assert.strictEqual(f.fadeIn, 2); assert(Math.abs(fo[5]) < 0.001 && Edit.length(f) === Edit.length(base) - 2);
  });
  await t('lyrics: singing at a time (start-only lines last about as long as their words)', () => {
    const Lyrics = require(path.join(R, 'app', 'js', 'lyrics.js'));
    const L = [{ t: 10, text: 'hold on to the sky' }, { t: 20, text: 'we dance' }];
    assert(Lyrics.singingAt(L, 11.5) && !Lyrics.singingAt(L, 15) && Lyrics.singingAt(L, 20.6) && !Lyrics.singingAt(L, 9));
    assert(Lyrics.singingAt([{ t: 10, end: 16, text: 'la' }], 15));
  });
  await t('MP3: a true-peak limit at -1 dBTP before LAME (between-sample peaks too); quiet music untouched', () => {
    const M = require(path.join(R, 'app', 'js', 'mp3.js')), sr = 44100, n = sr * 2, a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = 0.98 * Math.sin(2 * Math.PI * 11025 * i / sr + Math.PI / 4) * (i > sr ? 1 : 0.3);
    const peak = ch => Math.max(...M.truePeaks(ch).slice(100, n - 100));
    assert(20 * Math.log10(peak([a])) > 0, 'the tone peaks over 0 dB between its samples');
    const r = M.truePeak([a, a.slice()], sr, -1);
    assert(20 * Math.log10(peak(r.channels)) <= -0.98, 'held at -1 dBTP: ' + 20 * Math.log10(peak(r.channels)));
    assert(Math.abs(r.channels[0][1000] - a[1000]) < 1e-7, 'the quiet part is untouched');
  });
  await t('blur out a word: each way covers just that spot, crossing in and out; patch takes the eight before', () => {
    const sr = 22050, n = sr * 10, L = new Float32Array(n), Rr = new Float32Array(n);
    for (let i = 0; i < n; i++) { const side = 0.3 * Math.sin(2 * Math.PI * 440 * i / sr), mid = 0.2 * Math.sin(2 * Math.PI * 900 * i / sr); L[i] = side + mid; Rr[i] = -side + mid; }
    const rms = (o, a, b, f) => { let q = 0; for (let i = a * sr; i < b * sr; i++) q += f(i) ** 2; return Math.sqrt(q / ((b - a) * sr)); };
    for (const type of Object.keys(Edit.BLUR)) {
      const e = Edit.setBlur(Edit.whole(10), 4, 5, type), o = Edit.render([L, Rr], sr, e, 0.5).channels;
      assert(o[0].every(Number.isFinite) && o[0].length === n, type);
      let d = 0; for (let i = 0; i < 3.9 * sr; i++) d = Math.max(d, Math.abs(o[0][i] - L[i])); assert(d < 1e-6, type + ' leaves the rest alone');
      const mid = rms(o, 4.2, 4.8, i => (o[0][i] + o[1][i]) / 2);
      if (type === 'voice' || type === 'mute' || type === 'muffle') assert(mid < 0.05, type + ' takes the middle (the voice) out: ' + mid);
      if (type === 'voice') assert(rms(o, 4.2, 4.8, i => (o[0][i] - o[1][i]) / 2) > 0.2, 'the music at the sides plays on');
    }
    const p = Edit.setBlur(Edit.whole(10), 4, 5, 'patch', 2); assert.strictEqual(p.blur[0].from, 2);
    assert.strictEqual(Edit.setBlur(p, 4, 5, null).blur, undefined, 'uncovered');
    assert(!Edit.isWhole(p, 10));
  });
  await t('main.js reads nothing from package.json "build" (the installed app\'s package.json has no build block)', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'main.js'), 'utf8');
    assert(!/pkg\.build\b/.test(src));
  });
  await t('every file main.js and preload.js require is packed into the installer', () => {
    const fs = require('fs'), path = require('path'), root = path.join(__dirname, '..');
    const files = require(path.join(root, 'package.json')).build.files;
    for (const f of ['main.js', 'preload.js']) for (const m of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/require\('\.\/([^']+)'\)/g))
      assert(files.includes(/\.\w+$/.test(m[1]) ? m[1] : m[1] + '.js'), m[1] + ' is not in build.files');
  });
  await t('SI Dance Files: the shared .dance folder (SI_DANCE_DIR in tests), listed newest first, one level down', () => {
    const fs = require('fs'), os = require('os'), path = require('path'), SD = require('../si-dance-folder.js');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sidance-')), was = process.env.SI_DANCE_DIR;
    try {
      process.env.SI_DANCE_DIR = path.join(d, 'SI Dance Files');
      assert.strictEqual(SD.dir({ getPath: () => '/nowhere' }), process.env.SI_DANCE_DIR); assert(fs.existsSync(process.env.SI_DANCE_DIR));
      delete process.env.SI_DANCE_DIR;
      assert.strictEqual(SD.dir({ getPath: k => (assert.strictEqual(k, 'documents'), d) }), path.join(d, 'SI Dance Files'));
      const dir = path.join(d, 'SI Dance Files'); fs.mkdirSync(path.join(dir, 'Tuesday'));
      fs.writeFileSync(path.join(dir, 'a.dance'), 'x'); fs.writeFileSync(path.join(dir, 'Tuesday', 'b.dance'), 'y'); fs.writeFileSync(path.join(dir, 'c.mp3'), 'z');
      fs.utimesSync(path.join(dir, 'a.dance'), 1000, 1000);
      const l = SD.list(dir); assert.deepStrictEqual(l.map(x => [x.name, x.folder]), [['b', 'Tuesday'], ['a', '']]);
      assert(SD.inside(dir, path.join(dir, 'Tuesday', 'b.dance')) && !SD.inside(dir, path.join(d, 'x.dance')) && !SD.inside(dir, path.join(dir, 'c.mp3')));
    } finally { if (was === undefined) delete process.env.SI_DANCE_DIR; else process.env.SI_DANCE_DIR = was; fs.rmSync(d, { recursive: true, force: true }); }
  });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
