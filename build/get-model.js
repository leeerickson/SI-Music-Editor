// Downloads the beat model (Beat This! as ONNX, made by .github/workflows/model.yml) into app/models.
// `node build/get-model.js --ref` also fetches the reference data the tests compare against (into test/ref).
// It also fetches transformers.js and its ONNX Runtime WebAssembly (for the lyrics transcriber) from npm into
// app/vendor/transformers: the packages' own files, unchanged, checked against npm's sha512. (They aren't kept in git: GitHub's secret scanning mistakes a
// string inside the minified library for an API key and refuses the push.)
const fs = require('fs'), path = require('path'), https = require('https');
const pkg = require('../package.json');
const withRef = process.argv.includes('--ref');
const base = `https://github.com/${pkg.model.github}/releases/download/${pkg.model.tag}/`;
function get(url, dest, tries = 4) {
  return new Promise((resolve, reject) => {
    const go = (u, left) => https.get(u, { headers: { 'User-Agent': 'si-music-editor-build' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return go(res.headers.location, left); }
      if (res.statusCode !== 200) { res.resume(); return retry(new Error(`${u}: HTTP ${res.statusCode}`), left); }
      const tmp = dest + '.part', f = fs.createWriteStream(tmp);
      res.pipe(f); f.on('finish', () => f.close(() => { fs.renameSync(tmp, dest); resolve(); }));
      res.on('error', e => retry(e, left));
    }).on('error', e => retry(e, left));
    const retry = (e, left) => left > 1 ? setTimeout(() => go(url, left - 1), 3000) : reject(e);
    go(url, tries);
  });
}
// transformers.js and the ONNX Runtime WebAssembly build it was made for (the package leaves the .wasm out), plus that
// ONNX Runtime's own ort.min.js, which runs the beat model on the graphics card (WebGPU) with the same .wasm
const TRANSFORMERS = { version: '4.3.2+ort-1.31.0-dev.20260914-8d85527a0+ort.min', packages: [
  { url: 'https://registry.npmjs.org/@huggingface/transformers/-/transformers-4.3.2.tgz',
    integrity: 'sha512-V3+dqf3iWlRYJ9I9GreM3zGQd0lAXnnoPeddmkOQYWAEE4l/+Fi6p7tx/qVUJlKQgLXGim2W76rTOzz+eC0i7g==',
    files: { 'package/dist/transformers.min.js': 'transformers.min.js', 'package/dist/ort-wasm-simd-threaded.jsep.mjs': 'ort-wasm-simd-threaded.jsep.mjs', 'package/LICENSE': 'LICENSE-transformers.txt' } },
  { url: 'https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.31.0-dev.20260914-8d85527a0.tgz',
    integrity: 'sha512-Iy7rtadoBgxS/LLvDr3QW38DB1PNXRnr0GJMcL0TAt7c9qjgVQl83UlGCVyeAnK2InpmW8Uc3PL8XIuqtDeF6g==',
    files: { 'package/dist/ort-wasm-simd-threaded.jsep.wasm': 'ort-wasm-simd-threaded.jsep.wasm', 'package/dist/ort.min.js': 'ort.min.js' } }] };
async function getTransformers() {
  const dir = path.join(__dirname, '..', 'app', 'vendor', 'transformers'), stamp = path.join(dir, '.version');
  const all = TRANSFORMERS.packages.flatMap(p => Object.values(p.files));
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === TRANSFORMERS.version && all.every(f => fs.existsSync(path.join(dir, f)))) { console.log('have transformers.js', TRANSFORMERS.version); return; }
  fs.mkdirSync(dir, { recursive: true });
  for (const pk of TRANSFORMERS.packages) {
    const tgz = path.join(require('os').tmpdir(), `sme-pkg-${process.pid}.tgz`);
    process.stdout.write(`downloading ${pk.url.split('/').pop()} ... `);
    await get(pk.url, tgz);
    const bytes = fs.readFileSync(tgz); fs.unlinkSync(tgz);
    const sum = 'sha512-' + require('crypto').createHash('sha512').update(bytes).digest('base64');
    if (sum !== pk.integrity) throw new Error(`${pk.url}: the download does not match npm's checksum`);
    // a .tgz is a gzipped tar: 512-byte headers (name, size in octal), each file padded to 512 bytes
    const tar = require('zlib').gunzipSync(bytes); let got = 0;
    for (let o = 0; o + 512 <= tar.length;) {
      const name = tar.toString('utf8', o, o + 100).replace(/\0.*$/s, ''); if (!name) break;
      const size = parseInt(tar.toString('utf8', o + 124, o + 136).replace(/\0.*$/s, '').trim() || '0', 8);
      const out = pk.files[name];
      if (out) { fs.writeFileSync(path.join(dir, out), tar.subarray(o + 512, o + 512 + size)); got++; }
      o += 512 + Math.ceil(size / 512) * 512;
    }
    if (got !== Object.keys(pk.files).length) throw new Error(`${pk.url}: files missing from the package`);
    console.log('ok');
  }
  fs.writeFileSync(stamp, TRANSFORMERS.version + '\n');
}
(async () => {
  await getTransformers();
  const jobs = pkg.model.files.map(f => [f, path.join(__dirname, '..', 'app', 'models', f)]);
  if (withRef) for (const f of ['ref.wav', 'ref-mel.bin', 'ref-final0-logits.bin', 'ref.json']) jobs.push([f, path.join(__dirname, '..', 'test', 'ref', f)]);
  for (const [f, dest] of jobs) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) { console.log('have', f); continue; }
    process.stdout.write(`downloading ${f} ... `); await get(base + f, dest); console.log(fs.statSync(dest).size, 'bytes');
  }
})().catch(e => { console.error(e.message); process.exit(1); });
