// Builds app/vendor from npm packages (npm run vendor). The app has no bundler; third-party code is kept here as
// built files with their licences listed in app/vendor/THIRD-PARTY-NOTICES.txt.
//  - onnxruntime-web (MIT): runs the Beat This! model in the analysis process. Bundled with its onnxruntime-common
//    dependency into one CommonJS file, plus its WebAssembly runtime.
// Not made here: app/vendor/transformers (transformers.js 4.3.2 and its ONNX Runtime wasm, for the lyrics
// transcriber), which build/get-model.js fetches from npm; and Signalsmith
// Stretch and LAME (see THIRD-PARTY-NOTICES.txt, which this script would overwrite: add their notices back).
const fs = require('fs'), path = require('path');
const esbuild = require('esbuild');
const root = path.join(__dirname, '..'), out = path.join(root, 'app', 'vendor', 'ort');
fs.mkdirSync(out, { recursive: true });
const ortDir = path.join(root, 'node_modules', 'onnxruntime-web');
esbuild.buildSync({ entryPoints: [path.join(ortDir, 'dist', 'ort.node.min.js')], bundle: true, platform: 'node', format: 'cjs', minify: true, outfile: path.join(out, 'ort.node.js'), logLevel: 'warning' });
for (const f of ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs']) fs.copyFileSync(path.join(ortDir, 'dist', f), path.join(out, f));
const ver = require(path.join(ortDir, 'package.json')).version;
// the npm package has no LICENSE file; this is onnxruntime's MIT licence as published in its repository
const lic = `MIT License

Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;
fs.writeFileSync(path.join(root, 'app', 'vendor', 'THIRD-PARTY-NOTICES.txt'),
`SI Music Editor bundles the following third-party software.

onnxruntime-web ${ver} (app/vendor/ort) - https://github.com/microsoft/onnxruntime
${lic.trim()}

Beat This! beat tracker model (app/models, downloaded at build time) - https://github.com/CPJKU/beat_this
Foscarin, Schlüter and Widmer, "Beat This! Accurate Beat Tracking Without DBN Postprocessing", ISMIR 2024.
Code and model weights: MIT licence, see app/models/LICENSE-beat-this.txt.
`);
console.log('vendor: onnxruntime-web', ver);
