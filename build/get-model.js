// Downloads the beat model (Beat This! as ONNX, made by .github/workflows/model.yml) into app/models.
// `node build/get-model.js --ref` also fetches the reference data the tests compare against (into test/ref).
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
(async () => {
  const jobs = pkg.model.files.map(f => [f, path.join(__dirname, '..', 'app', 'models', f)]);
  if (withRef) for (const f of ['ref.wav', 'ref-mel.bin', 'ref-final0-logits.bin', 'ref.json']) jobs.push([f, path.join(__dirname, '..', 'test', 'ref', f)]);
  for (const [f, dest] of jobs) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) { console.log('have', f); continue; }
    process.stdout.write(`downloading ${f} ... `); await get(base + f, dest); console.log(fs.statSync(dest).size, 'bytes');
  }
})().catch(e => { console.error(e.message); process.exit(1); });
