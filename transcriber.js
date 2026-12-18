/* SI Music Editor: the "Large" transcriber, downloaded only when the teacher asks for it.
 * Whisper large-v3-turbo (OpenAI, MIT) in the ONNX form made for transformers.js (onnx-community on Hugging Face).
 * It writes down the words of a song on this computer when the song isn't found or has no lyrics online.
 *
 *  plan(tree, { f16 })       which files to download for this computer, from the model's file list
 *  install(plan, dir, opts)  downloads them (with progress) into dir/<model id>/ and writes a manifest
 *  state(dir)                what is installed
 *  remove(dir)               deletes it
 *  serve(dir, url)           the file an sme-model:// address points at (models and the ONNX Runtime wasm)
 */
'use strict';
const path = require('path'), fs = require('fs');

const MODEL = 'onnx-community/whisper-large-v3-turbo';
const HOST = 'https://huggingface.co';
const treeUrl = (id = MODEL) => `${HOST}/api/models/${id}/tree/main?recursive=true`;
const fileUrl = (p, id = MODEL) => `${HOST}/${id}/resolve/main/${p.split('/').map(encodeURIComponent).join('/')}`;
// transformers.js file name endings for each kind of weights
const SUFFIX = { fp32: '', fp16: '_fp16', q8: '_quantized', q4: '_q4', q4f16: '_q4f16' };
// With a graphics card that does 16-bit maths (WebGPU shader-f16): the encoder in fp16 and the decoder in 4 bits,
// as the transformers.js Whisper WebGPU demo runs it. Otherwise the CPU (WebAssembly) with 8-bit weights.
const CHOICES = {
  gpu: { device: 'webgpu', encoder_model: ['fp16', 'fp32'], decoder_model_merged: ['q4', 'q4f16', 'fp16', 'q8'] },
  cpu: { device: 'wasm', encoder_model: ['q8', 'fp32'], decoder_model_merged: ['q8', 'fp32'] },
};
// the setup files transformers.js reads (whichever of them the model has)
const SETUP = /^(config|generation_config|preprocessor_config|tokenizer|tokenizer_config|special_tokens_map|added_tokens|normalizer|vocab)\.json$|^merges\.txt$/;

/** Which files to download. tree = Hugging Face's file list ([{ type, path, size, lfs: { size } }]). */
function plan(tree, { f16 = false, model = MODEL } = {}) {
  const files = new Map();
  for (const f of Array.isArray(tree) ? tree : []) if (f && f.type === 'file') files.set(f.path, f.lfs && f.lfs.size || f.size || 0);
  if (!files.size) throw new Error('The transcriber\'s file list came back empty.');
  const ch = f16 ? CHOICES.gpu : CHOICES.cpu, pick = [], dtype = {};
  for (const [p, size] of files) if (!p.includes('/') && SETUP.test(p)) pick.push({ path: p, size });
  for (const part of ['encoder_model', 'decoder_model_merged']) {
    const dt = ch[part].find(d => files.has(`onnx/${part}${SUFFIX[d]}.onnx`));
    if (!dt) throw new Error(`The transcriber has no ${part.replace(/_/g, ' ')} this computer can run.`);
    dtype[part] = dt;
    const onnx = `onnx/${part}${SUFFIX[dt]}.onnx`;
    pick.push({ path: onnx, size: files.get(onnx) });
    // big weights sit next to the graph as <file>.onnx_data, <file>.onnx_data_1, ...
    for (const [p, size] of files) if (p.startsWith(onnx + '_data')) pick.push({ path: p, size });
  }
  if (!pick.some(f => f.path === 'config.json')) throw new Error('The transcriber has no config.json.');
  if (!pick.some(f => /^tokenizer(_config)?\.json$/.test(f.path))) throw new Error('The transcriber has no tokenizer.');
  // how many weight files each graph has, for transformers.js (it can't list a folder)
  const external = {};
  for (const part of Object.keys(dtype)) {
    const onnx = `${part}${SUFFIX[dtype[part]]}.onnx`, n = pick.filter(f => f.path.startsWith(`onnx/${onnx}_data`)).length;
    external[onnx] = n;
  }
  return { model, device: ch.device, dtype, external, files: pick, total: pick.reduce((a, f) => a + f.size, 0) };
}

const modelDir = (dir, model = MODEL) => path.join(dir, 'models', ...model.split('/'));
const manifestFile = (dir, model = MODEL) => path.join(modelDir(dir, model), 'sme-manifest.json');

function state(dir, model = MODEL) {
  try {
    const m = JSON.parse(fs.readFileSync(manifestFile(dir, model), 'utf8'));
    for (const f of m.files) if (fs.statSync(path.join(modelDir(dir, model), f.path)).size !== f.size) return { installed: false, broken: true };
    return { installed: true, ...m };
  } catch (_) { return { installed: false }; }
}

/** Downloads the plan's files. opts: fetch, onProgress({ got, total, file }), signal ({ cancelled }). Files already
 *  there at the right size are kept, so a download that was stopped goes on where it was. */
async function install(p, dir, { fetch, onProgress = () => {}, signal = {} } = {}) {
  const base = modelDir(dir, p.model);
  await fs.promises.mkdir(base, { recursive: true });
  try { await fs.promises.unlink(manifestFile(dir, p.model)); } catch (_) {}
  let done = 0; const total = p.total;
  for (const f of p.files) {
    const to = path.join(base, ...f.path.split('/'));
    if (!to.startsWith(base + path.sep)) throw new Error('bad file name');
    try { if (fs.statSync(to).size === f.size) { done += f.size; onProgress({ got: done, total, file: f.path }); continue; } } catch (_) {}
    await fs.promises.mkdir(path.dirname(to), { recursive: true });
    const res = await fetch(fileUrl(f.path, p.model), { headers: { 'User-Agent': 'SI-Music-Editor' } });
    if (!res.ok || !res.body) throw new Error(`Hugging Face answered ${res.status} for ${f.path}.`);
    const tmp = to + '.part', out = fs.createWriteStream(tmp), reader = res.body.getReader();
    let got = 0, last = 0;
    try {
      for (;;) {
        if (signal.cancelled) throw Object.assign(new Error('Download stopped.'), { cancelled: true });
        const { done: end, value } = await reader.read(); if (end) break;
        got += value.length;
        if (!out.write(Buffer.from(value))) await new Promise(r => out.once('drain', r));
        if (Date.now() - last > 250) { last = Date.now(); onProgress({ got: done + got, total, file: f.path }); }
      }
      await new Promise((r, j) => { out.on('error', j); out.end(r); });
    } catch (e) { out.destroy(); try { reader.cancel(); } catch (_) {} try { fs.unlinkSync(tmp); } catch (_) {} throw e; }
    if (f.size && got !== f.size) { try { fs.unlinkSync(tmp); } catch (_) {} throw new Error(`${f.path} came down cut short; try again.`); }
    await fs.promises.rename(tmp, to);
    done += f.size; onProgress({ got: done, total, file: f.path });
  }
  const m = { model: p.model, device: p.device, dtype: p.dtype, external: p.external, files: p.files, total, at: new Date().toISOString() };
  await fs.promises.writeFile(manifestFile(dir, p.model), JSON.stringify(m, null, 1));
  return state(dir, p.model);
}

async function remove(dir) { await fs.promises.rm(path.join(dir, 'models'), { recursive: true, force: true }); }

/** sme-model://local/models/<model id>/<file> -> the downloaded file; sme-model://local/ort/<file> -> the bundled
 *  ONNX Runtime. Returns a full path or null (anything else, or anything outside those folders). */
function serve(dir, vendorDir, url) {
  let u; try { u = new URL(url); } catch (_) { return null; }
  if (u.host !== 'local') return null;
  const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  let base, rest;
  if (rel.startsWith('models/')) { base = path.join(dir, 'models'); rest = rel.slice(7); }
  else if (rel.startsWith('ort/')) { base = vendorDir; rest = rel.slice(4); if (!/^[\w.-]+\.(wasm|mjs)$/.test(rest)) return null; }
  else return null;
  const full = path.resolve(base, ...rest.split('/'));
  return full.startsWith(path.resolve(base) + path.sep) ? full : null;
}

module.exports = { MODEL, treeUrl, fileUrl, plan, state, install, remove, serve, modelDir };
