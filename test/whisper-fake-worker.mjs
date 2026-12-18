/* SI Music Editor tests: stands in for app/js/whisper-worker.mjs (the real Whisper can't be downloaded in the tests).
 * It reads the downloaded files the way transformers.js would (through sme-model://), checks them, and answers with
 * made-up timed pieces, Whisper's inventions among them. */
self.onmessage = async ({ data }) => {
  if (!data || data.type !== 'run') return;
  try {
    const base = `sme-model://local/models/${data.model}/`;
    const cfg = await (await fetch(base + 'config.json')).json();
    if (cfg.file !== 'config.json') throw new Error('config.json came back wrong');
    const enc = `onnx/encoder_model${data.dtype.encoder_model === 'fp16' ? '_fp16' : '_quantized'}.onnx`;
    const r = await fetch(base + enc); if (!r.ok) throw new Error(enc + ' ' + r.status);
    const n = (await r.arrayBuffer()).byteLength;
    const wasm = new Uint8Array(await (await fetch('sme-model://local/ort/ort-wasm-simd-threaded.jsep.wasm')).arrayBuffer());
    if (wasm[1] !== 0x61 || wasm[2] !== 0x73 || wasm[3] !== 0x6d) throw new Error('the ONNX Runtime wasm came back wrong');
    if ((await fetch('sme-model://local/models/../settings.json')).ok) throw new Error('served a file outside the models folder');
    if (!(data.audio instanceof Float32Array) || Math.abs(data.audio.length / 16000 - data.seconds) > 0.01) throw new Error('audio is not 16 kHz');
    self.postMessage({ type: 'load', file: enc, progress: 50 }); self.postMessage({ type: 'load', file: enc, progress: 100 });
    const said = ['Hold on', 'to the sky', 'we dance', 'till the morning', 'turn it around'];
    for (let i = 0; i < data.chunks; i++) { self.postMessage({ type: 'listen', done: i, total: data.chunks }); self.postMessage({ type: 'words', text: said[i % said.length] }); await new Promise(r => setTimeout(r, 300)); }
    self.postMessage({ type: 'done', info: { encoderBytes: n, device: data.device, external: data.external }, chunks: [
      { text: ' ♪♪', timestamp: [0, 1.5] },
      { text: ' Hold on to the sky', timestamp: [2.1, 5.4] },
      { text: ' Hold on to the sky', timestamp: [2.3, 5.4] },
      { text: ' [Music]', timestamp: [5.5, 6] },
      { text: ' We dance till the morning', timestamp: [6.2, 9.8] },
      { text: ' Turn it around', timestamp: [20.4, 24] },
      { text: ' Thank you for watching!', timestamp: [36, 39] },
      { text: ' Past the end', timestamp: [400, null] },
    ] });
  } catch (e) { self.postMessage({ type: 'error', error: e.message }); }
};
