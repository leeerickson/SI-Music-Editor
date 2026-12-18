/* SI Music Editor: the transcriber at work, away from the page so the app keeps moving.
 * transformers.js 4.3.2 runs Whisper (the files the app downloaded, served by the app as sme-model://) on the graphics
 * card (WebGPU) or the CPU (WebAssembly). Nothing goes online from here.
 *  in:  { type: 'run', model, device, dtype, external, audio: Float32Array (16 kHz mono), seconds, chunks }
 *  out: { type: 'load', file, progress } while the model loads, { type: 'listen', done, total } per 30 s window,
 *       then { type: 'done', chunks: [{ text, timestamp: [start, end] }] } or { type: 'error', error } */
import { env, pipeline, WhisperTextStreamer } from '../vendor/transformers/transformers.min.js';

env.allowLocalModels = true;
env.allowRemoteModels = false;
env.localModelPath = 'sme-model://local/models/';
env.useBrowserCache = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL('../vendor/transformers/ort-wasm-simd-threaded.jsep.mjs', import.meta.url).href,
  wasm: 'sme-model://local/ort/ort-wasm-simd-threaded.jsep.wasm',
};
env.backends.onnx.wasm.numThreads = Math.max(1, Math.min(8, (self.navigator.hardwareConcurrency || 2) - 1));

/** How many 30 s windows the pipeline cuts n samples into (30 s windows, 5 s overlap on each side: a step of 20 s). */
function windows(n, sr) { let v = 0, k = 0; for (;;) { k++; if (v + 30 * sr >= n) return k; v += 20 * sr; } }

self.onmessage = async ({ data }) => {
  if (!data || data.type !== 'run') return;
  try {
    const seen = new Map();
    const asr = await pipeline('automatic-speech-recognition', data.model, {
      device: data.device, dtype: data.dtype, use_external_data_format: data.external,
      progress_callback: p => {
        if (p.status !== 'progress' || !p.file) return;
        const v = Math.round(p.progress || 0);
        if (seen.get(p.file) !== v) { seen.set(p.file, v); self.postMessage({ type: 'load', file: p.file, progress: v }); }
      },
    });
    // progress: one step per 30 s window the model listens to. Counted where the pipeline asks the model for each
    // window (the streamer's finish call can come more than once a window, which ran the count past 100%)
    let done = 0;
    const total = windows(data.audio.length, 16000);
    self.postMessage({ type: 'listen', done, total });
    const gen = asr.model.generate.bind(asr.model);
    asr.model.generate = async (...a) => { const r = await gen(...a); done = Math.min(total, done + 1); self.postMessage({ type: 'listen', done, total }); return r; };
    let streamer = null;
    try { streamer = new WhisperTextStreamer(asr.tokenizer, { skip_prompt: true, callback_function: t => { const w = String(t || '').replace(/<\|[^|]*\|>/g, '').trim(); if (w) self.postMessage({ type: 'words', text: w }); } }); } catch (_) {}
    const out = await asr(data.audio, {
      return_timestamps: true, chunk_length_s: 30, stride_length_s: 5, task: 'transcribe',
      // a 30 s window of singing is well under 200 words; this stops a model stuck repeating itself from running on
      max_new_tokens: 220,
      ...(streamer ? { streamer } : {}),
    });
    self.postMessage({ type: 'done', chunks: out.chunks || (out.text ? [{ text: out.text, timestamp: [0, data.seconds] }] : []) });
  } catch (e) {
    self.postMessage({ type: 'error', error: (e && e.message) || String(e) });
  }
};
self.postMessage({ type: 'ready' });
