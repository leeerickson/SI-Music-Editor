// Makes mobile/www, the phone app's web folder, from the desktop editor's app/ folder (npm run www).
// The editor itself is not changed: phone/sme-phone.js stands in for Electron's main process (window.sme),
// phone/phone.css and phone/phone-ui.js fit it to a phone screen and fingers.
const fs = require('fs'), path = require('path');
const esbuild = require('esbuild');
const M = (...p) => path.join(__dirname, '..', ...p), R = (...p) => M('..', ...p), W = (...p) => M('www', ...p);
const pkg = require(R('package.json'));

fs.rmSync(W(), { recursive: true, force: true });
// everything in app/ except what only the computer version uses: the Whisper transcriber's runtime, the
// Node build of ONNX Runtime and the GPU beat worker
const SKIP = new Set(['vendor/transformers', 'vendor/ort', 'splash.html', 'models', 'build-info.json']);
fs.cpSync(R('app'), W(), { recursive: true, filter: src => !SKIP.has(path.relative(R('app'), src).split(path.sep).join('/')) });
fs.mkdirSync(W('models'), { recursive: true });
const model = R('app', 'models', 'beat_this_final0.onnx');
if (!fs.existsSync(model)) throw new Error('The beat model is missing: run node build/get-model.js in the repository first.');
fs.copyFileSync(model, W('models', 'beat_this_final0.onnx'));
fs.copyFileSync(R('app', 'models', 'LICENSE-beat-this.txt'), W('models', 'LICENSE-beat-this.txt'));
// onnxruntime-web for the browser (the same version as the computer version)
const ort = M('node_modules', 'onnxruntime-web', 'dist');
fs.mkdirSync(W('vendor', 'ort-web'), { recursive: true });
for (const f of ['ort.wasm.min.js', 'ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs']) fs.copyFileSync(path.join(ort, f), W('vendor', 'ort-web', f));

// the phone layer
const stub = M('src', 'node-stub.js');
const common = { bundle: true, platform: 'browser', format: 'iife', target: ['chrome89', 'safari15'], minify: false, logLevel: 'warning',
  alias: { fs: stub, path: stub, zlib: stub, os: stub, url: stub, crypto: stub },
  define: { 'process.parentPort': 'undefined', 'process.env.SME_FAKE_NET': 'undefined', global: 'globalThis' } };
fs.mkdirSync(W('phone'), { recursive: true });
esbuild.buildSync({ ...common, entryPoints: [M('src', 'sme-phone.js')], outfile: W('phone', 'sme-phone.js') });
esbuild.buildSync({ ...common, entryPoints: [M('src', 'analyse-worker.js')], outfile: W('phone', 'analyse-worker.js') });
for (const f of ['phone.css', 'phone-ui.js', 'si-files.js']) fs.copyFileSync(M('src', f), W('phone', f));

fs.writeFileSync(W('build-info.json'), JSON.stringify({ version: pkg.version, build: +process.env.BUILD_NUMBER || 0, commit: (process.env.GITHUB_SHA || '').slice(0, 7), platform: process.env.SME_PLATFORM || '' }));

let html = fs.readFileSync(W('index.html'), 'utf8');
const swap = (a, b) => { if (!html.includes(a)) throw new Error('index.html changed: no ' + a); html = html.replace(a, b); };
swap('<meta name="viewport" content="width=device-width, initial-scale=1">', '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">');
// the phone's web requests (GitHub for updates, the song lookups in a web page) and Capacitor's own address
html = html.replace(/connect-src ([^;"]*)/, (m, v) => `connect-src ${v} https: capacitor: http://localhost https://localhost`);
swap('<link rel="stylesheet" href="si-studio.css">', '<link rel="stylesheet" href="si-studio.css">\n<link rel="stylesheet" href="phone/phone.css">');
swap('<script src="vendor/signalsmith/SignalsmithStretch.js"></script>', '<script src="phone/sme-phone.js"></script>\n<script src="phone/si-files.js"></script>\n<script src="vendor/signalsmith/SignalsmithStretch.js"></script>');
swap('<script src="js/app.js"></script>', '<script src="js/app.js"></script>\n<script src="phone/phone-ui.js"></script>');
fs.writeFileSync(W('index.html'), html);
const size = d => fs.readdirSync(d, { withFileTypes: true }).reduce((a, e) => a + (e.isDirectory() ? size(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size), 0);
console.log(`www: SI Music Editor ${pkg.version}, ${(size(W()) / 1048576).toFixed(1)} MB`);
