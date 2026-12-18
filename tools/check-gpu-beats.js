// Checks the beat model on the graphics card (app/js/beat-gpu-worker.js, WebGPU) against PyTorch's own output for the
// reference song (test/ref, from build/get-model.js --ref). Runs in Playwright's Chromium with a software WebGPU
// adapter (SwiftShader) when there's no graphics card, so it works on a plain Linux machine too.
//   node tools/check-gpu-beats.js            exit code 0 when the logits match within 0.01
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const R = path.join(__dirname, '..');
const files = {
  '/app/': path.join(R, 'app'),
  '/ref/': path.join(R, 'test', 'ref'),
};
const type = f => f.endsWith('.js') || f.endsWith('.mjs') ? 'text/javascript' : f.endsWith('.wasm') ? 'application/wasm' : f.endsWith('.html') ? 'text/html' : 'application/octet-stream';
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (u === '/') { res.writeHead(200, { 'Content-Type': 'text/html', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }); return res.end('<!doctype html><title>gpu check</title>'); }
  const pre = Object.keys(files).find(p => u.startsWith(p)); if (!pre) { res.writeHead(404); return res.end(); }
  const f = path.resolve(files[pre], u.slice(pre.length)); if (!f.startsWith(files[pre]) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': type(f), 'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
  fs.createReadStream(f).pipe(res);
});
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined,
    args: ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-angle=swiftshader', '--use-webgpu-adapter=swiftshader'] });
  const p = await b.newPage(); p.on('console', m => console.log('page:', m.text()));
  await p.goto(base + '/');
  const r = await p.evaluate(async ([base, OPT]) => {
    const wav = await (await fetch(base + '/ref/ref.wav')).arrayBuffer();
    const buf = await new OfflineAudioContext(1, 1, 22050).decodeAudioData(wav);
    const wk = new Worker(base + '/app/js/beat-gpu-worker.js');
    const call = m => new Promise((res, rej) => { wk.onmessage = ({ data }) => { if (data.type === 'progress') return; data.type === 'error' ? rej(new Error(data.error)) : res(data); }; wk.onerror = e => rej(new Error(e.message || 'worker error')); wk.postMessage(m); });
    const chk = await call({ type: 'check' });
    const out = await call({ type: 'run', opt: OPT, samples: buf.getChannelData(0), urls: { model: base + '/app/models/beat_this_final0.onnx', mjs: base + '/app/vendor/transformers/ort-wasm-simd-threaded.jsep.mjs', wasm: base + '/app/vendor/transformers/ort-wasm-simd-threaded.jsep.wasm' } });
    return { chk, rate: buf.sampleRate, frames: out.frames, ms: out.ms, beat: Array.from(out.beat), down: Array.from(out.down) };
  }, [base, process.env.OPT || 'all']).catch(e => ({ error: e.message }));
  await b.close(); server.close();
  if (r.error) { console.log('FAIL:', r.error); process.exit(1); }
  const L = new Float32Array(new Uint8Array(fs.readFileSync(path.join(R, 'test', 'ref', 'ref-final0-logits.bin'))).buffer), n = r.frames;
  if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify({ beat: r.beat, down: r.down }));
  const sig = v => 1 / (1 + Math.exp(-v));
  let md = 0, ms = 0, at = 0; for (let i = 0; i < n; i++) { const d = Math.max(Math.abs(r.beat[i] - L[i]), Math.abs(r.down[i] - L[n + i])); if (d > md) { md = d; at = i; } ms = Math.max(ms, Math.abs(sig(r.beat[i]) - sig(L[i])), Math.abs(sig(r.down[i]) - sig(L[n + i]))); }
  console.log(`largest difference at frame ${at}: gpu ${r.beat[at].toFixed(3)}/${r.down[at].toFixed(3)}, PyTorch ${L[at].toFixed(3)}/${L[n + at].toFixed(3)}; as a probability ${ms.toFixed(4)}`);
  console.log(`adapter: ${r.chk.adapter || '?'} (usable in the app: ${r.chk.ok}), song at ${r.rate} Hz, ${n} frames in ${(r.ms / 1000).toFixed(1)} s`);
  console.log(`largest difference from PyTorch: ${md.toFixed(5)}`);
  process.exit(md < 0.01 ? 0 : 1);
})();
