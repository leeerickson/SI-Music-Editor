// SI Music Editor: beat mapping in an Electron utility process (or plain Node for tests: require('./analyser').analyse).
// Input: mono samples at 22050 Hz. Output: beats, bar starts and the first count of 8.
const path = require('path'), fs = require('fs');
const BC = require('./app/js/beatcore.js');
const Counts = require('./app/js/counts.js');

let session = null, sessionFile = null, ortLib = null;
/** The ONNX runtime (onnxruntime-web, vendored in app/vendor/ort). Its loader script is imported by file URL and the
 *  WebAssembly is handed over in memory, which works the same on Windows, macOS and Linux and from inside the app. */
function loadOrt() {
  if (ortLib) return ortLib;
  const { pathToFileURL } = require('url');
  const vendor = path.join(__dirname, 'app', 'vendor', 'ort').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
  const ort = require(path.join(vendor, 'ort.node.js'));
  const mjs = path.join(vendor, 'ort-wasm-simd-threaded.mjs'), wasm = path.join(vendor, 'ort-wasm-simd-threaded.wasm');
  ort.env.wasm.wasmPaths = { mjs: pathToFileURL(mjs).href, wasm: pathToFileURL(wasm).href };
  ort.env.wasm.wasmBinary = fs.readFileSync(wasm);
  ort.env.wasm.numThreads = Math.max(1, Math.min(8, require('os').availableParallelism?.() || require('os').cpus().length));
  return (ortLib = ort);
}
/** Another way to load the model (the phone app's worker, mobile/src/analyse-worker.js): fn() -> a session with ._ort. */
let loader = null;
const setSessionLoader = fn => { loader = fn; };
async function getSession(modelDir) {
  if (loader) return loader();
  const file = path.join(modelDir, 'beat_this_final0.onnx');
  if (session && sessionFile === file) return session;
  const ort = loadOrt();
  session = await ort.InferenceSession.create(fs.readFileSync(file), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  session._ort = ort; sessionFile = file;
  return session;
}

/** Full analysis. opts: { modelDir, engine: 'auto'|'classic', gpu }. progress(fraction, stage).
 *  gpu: the model's output already worked out on the graphics card ({ beat, down, mel, frames, adapter }), so only
 *  the counting is done here. */
async function analyse(x, opts = {}, progress = () => {}) {
  const t0 = Date.now(), gpu = opts.engine !== 'classic' && opts.gpu && opts.gpu.beat ? opts.gpu : null;
  if (!gpu) progress(0, 'Listening to the song');   // with the card's answer, listening is already done
  const mel = gpu ? { data: Float32Array.from(gpu.mel), frames: gpu.frames } : BC.logMel(x, p => progress(0.1 * p, 'Listening to the song'));
  let act, dact, engine = 'classic', note = '';
  let gpuCheck = null;
  if (gpu) {
    // a graphics card's arithmetic isn't always the CPU's: the first 30 s are worked out here as well, and the card's
    // answer is used only when it agrees (else the whole song is done here, and the app stops using the card)
    try {
      progress(0.12, 'Checking the beats from the graphics card');
      const s = await getSession(opts.modelDir || path.join(__dirname, 'app', 'models')), ort = s._ort;
      const f = Math.min(mel.frames, 1500 - 12), part = mel.data.subarray(0, f * 128);
      const L = await BC.runChunked(part, f, async inp => { const o = await s.run({ spect: new ort.Tensor('float32', inp, [1, 1500, 128]) }); return { beat: o.beat.data, down: o.downbeat.data }; });
      let off = 0, worst = 0;
      for (let i = 0; i < f; i++) { const d = Math.max(Math.abs(BC.sigmoid(L.beat[i]) - BC.sigmoid(gpu.beat[i])), Math.abs(BC.sigmoid(L.down[i]) - BC.sigmoid(gpu.down[i]))); worst = Math.max(worst, d); if (d > 0.2) off++; }
      gpuCheck = { frames: f, off, worst: +worst.toFixed(3), ok: off <= Math.max(2, f * 0.01) };
    } catch (e) { gpuCheck = { ok: true, error: e.message }; }   // the CPU model can't run: the card's answer is all there is
    if (gpuCheck.ok) { act = Float64Array.from(gpu.beat, BC.sigmoid); dact = Float64Array.from(gpu.down, BC.sigmoid); engine = 'beat-this'; }
  }
  if (!act && opts.engine !== 'classic') {
    try {
      const s = await getSession(opts.modelDir || path.join(__dirname, 'app', 'models'));
      const ort = s._ort;
      const L = await BC.runChunked(mel.data, mel.frames, async inp => {
        const o = await s.run({ spect: new ort.Tensor('float32', inp, [1, 1500, 128]) });
        return { beat: o.beat.data, down: o.downbeat.data };
      }, p => progress(0.1 + 0.8 * p, 'Finding the beats'));
      act = Float64Array.from(L.beat, BC.sigmoid); dact = Float64Array.from(L.down, BC.sigmoid); engine = 'beat-this';
    } catch (e) { note = 'The beat model could not run (' + e.message + '), so the simpler beat finder was used. Check the counts.'; }
  }
  if (!act) { const c = BC.classicActivations(mel.data, mel.frames); act = c.beat; dact = c.down; }
  progress(0.92, 'Counting');
  // loudness per frame (to trim beats in silence at the start and end)
  const rms = new Float64Array(mel.frames);
  for (let t = 0; t < mel.frames; t++) { let s = 0; const a = t * BC.HOP, b = Math.min(x.length, a + BC.HOP); for (let i = a; i < b; i++) s += x[i] * x[i]; rms[t] = Math.sqrt(s / Math.max(1, b - a)); }
  // the classic onset curve has a peak on every hi-hat, so its tempo comes from autocorrelation with a firm pull to dance tempos
  let beatsF = BC.trackBeats(act, engine === 'classic' ? { period: BC.estimatePeriod(act, BC.FPS, 55, 215, 115, 0.45), tightness: 400 } : {});
  const period = beatsF.length > 2 ? (beatsF[beatsF.length - 1] - beatsF[0]) / (beatsF.length - 1) : 25;
  beatsF = BC.trimSilence(beatsF, act, rms, period);
  // The model is accurate to about +-10 ms per beat; a local straight-line fit over +-4 beats takes most of that
  // jitter out while still following songs that speed up or slow down. (Snapping to attacks was tried and made it
  // worse on drum loops: it catches hi-hats.)
  const smooth = b => BC.smoothBeats(b, b.map(() => 0), 4, 0.03);
  // The model can also sit a steady 20-50 ms after the drum hits on some mixes (Lee's "Rodeo In Space": 40 ms), so
  // the beats are then moved onto the real attacks by the median distance over 17 beats, and evened out again.
  const curve = BC.attackCurve(x);
  let beats = smooth(beatsF.map(f => f / BC.FPS));
  for (let pass = 0; pass < 2; pass++) beats = smooth(BC.alignToAttacks(beats, curve).beats); // a second pass takes up what the first smoothing pulled back
  const strength = beatsF.map(f => act[Math.max(0, Math.min(act.length - 1, Math.round(f)))]);
  const bars = BC.findBars(beatsF, dact);
  const isDown = Array.from(bars.isDown);
  // which of the first two bars starts the first count of 8: the parity with more musical change at its bar starts
  const barStarts = []; for (let i = 0; i < isDown.length; i++) if (isDown[i]) barStarts.push(i);
  const feat = b => {
    const f0 = Math.round(beatsF[barStarts[b]]), f1 = b + 1 < barStarts.length ? Math.round(beatsF[barStarts[b + 1]]) : mel.frames;
    const v = new Float64Array(17); let k = 0;
    for (let t = f0; t < f1; t++, k++) { for (let m = 0; m < 128; m++) v[m >> 3] += mel.data[t * 128 + m]; v[16] += rms[t] * 40; }
    if (k) for (let i = 0; i < 17; i++) v[i] /= k;
    return v;
  };
  const parity = BC.phraseParity(barStarts, feat);
  const anchors = Counts.anchorsFromBars(isDown, bars.meter, parity);
  progress(1, 'Done');
  const keep = opts.keepAct ? { act, dact } : {};   // for tools/accuracy.js
  return { ...keep, engine, device: gpu && gpuCheck && gpuCheck.ok ? 'gpu' : engine === 'beat-this' ? 'cpu' : '', gpuCheck, note, meter: bars.meter, beats: beats.map(v => +Math.max(0, v).toFixed(4)), strength: strength.map(v => +v.toFixed(3)), isDown, anchors, seconds: (Date.now() - t0) / 1000 };
}
module.exports = { analyse, loadOrt, setSessionLoader };

if (process.parentPort) {
  process.parentPort.on('message', async e => {
    const m = e.data;
    if (m.cmd !== 'analyse') return;
    try {
      const samples = m.samples instanceof Float32Array ? m.samples : new Float32Array(m.samples);
      const result = await analyse(samples, m.opts, (p, stage) => process.parentPort.postMessage({ id: m.id, progress: p, stage }));
      process.parentPort.postMessage({ id: m.id, result });
    } catch (err) { process.parentPort.postMessage({ id: m.id, error: err.message }); }
  });
}
