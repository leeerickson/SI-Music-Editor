/* SI Music Editor: the Beat This! model on the graphics card (WebGPU), away from the page.
 * When the computer has a graphics card the browser can use, the beat model runs here instead of on the CPU in the
 * beat mapping process: the same model, the same input, the same chunks. ONNX Runtime is the one that came with the
 * transcriber (app/vendor/transformers: ort.min.js and its .wasm, served by the app as sme-model://).
 *  in:  { type: 'check' }                                  out: { type: 'check', ok, adapter }
 *  in:  { type: 'run', samples: Float32Array (22050 Hz mono) }
 *  out: { type: 'progress', p } per chunk, then { type: 'done', beat, down, mel, frames, ms } or { type: 'error', error } */
importScripts('../vendor/transformers/ort.min.js', 'beatcore.js');
const BC = self.BeatCore;
ort.env.wasm.wasmPaths = {
  mjs: new URL('../vendor/transformers/ort-wasm-simd-threaded.jsep.mjs', self.location.href).href,
  wasm: 'sme-model://local/ort/ort-wasm-simd-threaded.jsep.wasm',
};
ort.env.wasm.numThreads = 1;   // the work is on the graphics card; the CPU only feeds it
let session = null;

async function adapter() {
  if (!self.navigator.gpu) return null;
  try { return await self.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); } catch (_) { return null; }
}
let modelUrl = 'sme-model://local/beat/beat_this_final0.onnx', optLevel = 'all';
async function getSession() {
  if (session) return session;
  const bytes = new Uint8Array(await (await fetch(modelUrl)).arrayBuffer());
  session = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'], graphOptimizationLevel: optLevel });
  return session;
}

self.onmessage = async ({ data }) => {
  if (!data) return;
  if (data.type === 'check') {
    const a = await adapter();
    let name = '';
    try { name = a && a.info ? [a.info.vendor, a.info.architecture, a.info.description].filter(Boolean).join(' ') : ''; } catch (_) {}
    self.postMessage({ type: 'check', ok: !!a && !(a.info && a.info.isFallbackAdapter), adapter: name });
    return;
  }
  if (data.type !== 'run') return;
  // a check outside the app (tools/check-gpu-beats.js) gives the files' addresses
  if (data.opt) optLevel = data.opt;
  if (data.urls) { modelUrl = data.urls.model; ort.env.wasm.wasmPaths = { mjs: data.urls.mjs, wasm: data.urls.wasm }; }
  try {
    const t0 = performance.now();
    const s = await getSession();
    const mel = BC.logMel(data.samples);
    const L = await BC.runChunked(mel.data, mel.frames, async inp => {
      const o = await s.run({ spect: new ort.Tensor('float32', inp, [1, 1500, 128]) });
      return { beat: o.beat.data, down: o.downbeat.data };
    }, p => self.postMessage({ type: 'progress', p }));
    self.postMessage({ type: 'done', beat: L.beat, down: L.down, mel: mel.data, frames: mel.frames, ms: performance.now() - t0 }, [L.beat.buffer, L.down.buffer, mel.data.buffer]);
  } catch (e) {
    session = null;
    self.postMessage({ type: 'error', error: String(e && e.message || e) });
  }
};
