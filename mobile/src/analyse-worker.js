/* SI Music Editor on a phone: the beat mapper in a Web Worker (on the computer it runs in an Electron utility
 * process, analyser.js). The same analysis; the Beat This! model runs on onnxruntime-web's WebAssembly build. */
/* global importScripts, ort */
importScripts('../vendor/ort-web/ort.wasm.min.js');
const A = require('../../analyser.js');

let session = null;
A.setSessionLoader(async () => {
  if (session) return session;
  ort.env.wasm.wasmPaths = new URL('../vendor/ort-web/', self.location.href).href;
  // more than one thread needs a cross-origin isolated page, which an app's web view isn't
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;
  const res = await fetch(new URL('../models/beat_this_final0.onnx', self.location.href).href);
  if (!res.ok) throw new Error(`the beat model is missing (${res.status})`);
  session = await ort.InferenceSession.create(new Uint8Array(await res.arrayBuffer()), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  session._ort = ort;
  return session;
});

self.onmessage = async e => {
  const m = e.data;
  if (m.cmd !== 'analyse') return;
  try {
    const x = m.samples instanceof Float32Array ? m.samples : new Float32Array(m.samples);
    const result = await A.analyse(x, { ...m.opts, modelDir: 'phone' }, (p, stage) => self.postMessage({ id: m.id, progress: p, stage }));
    self.postMessage({ id: m.id, result });
  } catch (err) { self.postMessage({ id: m.id, error: err.message || String(err) }); }
};
