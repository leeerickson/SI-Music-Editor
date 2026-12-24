/* SI Music Editor on a phone: window.sme, the one door the editor (app/js/app.js) uses to reach the outside, made
 * for an Android or iPhone app (Capacitor) or a plain web page instead of Electron's main process (main.js).
 *
 *  - Songs come from the phone's file picker; each is kept as a File under a made-up path ("phone:<n>/<name>").
 *  - The analysis cache lives in IndexedDB; the beat model runs in a Web Worker (analyse-worker.js).
 *  - Saving writes the file into the app's Documents folder (on an iPhone: the Files app, "On My iPhone") and opens
 *    the phone's share sheet, so the teacher can keep it in Drive or Files, mail it, or open it in another app.
 *    In a web page, the file is downloaded instead.
 *  - A .dance file is saved in SI Dance Files, the one folder every SI app saves .dance files in and looks in first.
 *  - Finding the song online goes through the phone (Capacitor's HTTP), because the stores don't answer web pages.
 *  - The "Large" transcriber (Whisper) is too big for a phone: it says so, and lyrics come from LRCLIB only.
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Browser } from '@capacitor/browser';
import { Buffer } from 'buffer';

globalThis.Buffer = globalThis.Buffer || Buffer;
const Tags = require('../../tags.js');
const Links = require('../../songlinks.js');
const Zip = require('../../zipfile.js');

const native = Capacitor.isNativePlatform();
const platform = Capacitor.getPlatform();           // 'android' | 'ios' | 'web'
const AUDIO_EXT = ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'aif', 'aiff', 'wma', 'webm', 'mp4'];
const listeners = {};                                // channel -> [fn]
const emit = (ch, ...a) => (listeners[ch] || []).slice().forEach(fn => { try { fn(...a); } catch (e) { console.error(e); } });
const on = (ch, fn) => { (listeners[ch] = listeners[ch] || []).push(fn); return () => { listeners[ch] = listeners[ch].filter(f => f !== fn); }; };

// ---------- files the teacher picked ----------
const files = new Map(); let fileSeq = 0;
const keep = f => { const p = `phone:${++fileSeq}/${f.name}`; files.set(p, f); return p; };
const baseName = p => String(p || '').split(/[\\/]/).pop();
/** The phone's file picker. Must be called straight from a tap (an iPhone refuses it otherwise). */
function pick(accept) {
  return new Promise(resolve => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = accept; inp.style.display = 'none';
    let done = false; const finish = v => { if (done) return; done = true; inp.remove(); resolve(v); };
    inp.addEventListener('change', () => finish(inp.files && inp.files[0] ? keep(inp.files[0]) : null));
    inp.addEventListener('cancel', () => finish(null));
    document.body.appendChild(inp);
    inp.click();
  });
}
// iPhones only offer files whose kind they know: audio/* plus the project's own ending
const SONG_ACCEPT = 'audio/*,video/mp4,.mp3,.wav,.flac,.m4a,.aac,.ogg,.opus,.aif,.aiff,.simusic,application/json';

// ---------- SHA-1 (crypto.subtle where the page has it; a small one where it doesn't) ----------
async function sha1(buf) {
  if (globalThis.crypto && crypto.subtle) {
    try { return [...new Uint8Array(await crypto.subtle.digest('SHA-1', buf))].map(b => b.toString(16).padStart(2, '0')).join(''); } catch (_) {}
  }
  const b = new Uint8Array(buf), n = b.length, words = new Uint32Array((((n + 8) >> 6) + 1) * 16);
  for (let i = 0; i < n; i++) words[i >> 2] |= b[i] << (24 - (i & 3) * 8);
  words[n >> 2] |= 0x80 << (24 - (n & 3) * 8);
  words[words.length - 1] = n * 8; words[words.length - 2] = Math.floor(n / 0x20000000);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80), rol = (x, k) => (x << k) | (x >>> (32 - k));
  for (let o = 0; o < words.length; o += 16) {
    for (let i = 0; i < 16; i++) w[i] = words[o + i];
    for (let i = 16; i < 80; i++) w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let a = h0, bb = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      const f = i < 20 ? (bb & c) | (~bb & d) : i < 40 ? bb ^ c ^ d : i < 60 ? (bb & c) | (bb & d) | (c & d) : bb ^ c ^ d;
      const k = i < 20 ? 0x5a827999 : i < 40 ? 0x6ed9eba1 : i < 60 ? 0x8f1bbcdc : 0xca62c1d6;
      const t = (rol(a, 5) + f + e + k + w[i]) >>> 0; e = d; d = c; c = rol(bb, 30); bb = a; a = t;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + bb) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].map(v => v.toString(16).padStart(8, '0')).join('');
}

// ---------- the analysis cache (IndexedDB) ----------
let dbP = null;
function db() {
  return dbP || (dbP = new Promise((res, rej) => {
    const r = indexedDB.open('si-music-editor', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('songs'); r.result.createObjectStore('settings'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
}
async function idb(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction(store, mode), q = fn(t.objectStore(store)); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); });
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});   // keep the counts and edits

// ---------- the beat mapper (a worker) ----------
let worker = null; const pending = new Map(); let seq = 0;
function getWorker() {
  if (worker) return worker;
  worker = new Worker('phone/analyse-worker.js');
  worker.onmessage = e => {
    const m = e.data, p = pending.get(m.id); if (!p) return;
    if (m.progress != null) { emit('analyse:progress', m.progress, m.stage); return; }
    pending.delete(m.id); m.error ? p.reject(new Error(m.error)) : p.resolve(m.result);
  };
  worker.onerror = e => { for (const p of pending.values()) p.reject(new Error(e.message || 'The beat mapper stopped.')); pending.clear(); worker = null; };
  return worker;
}

// ---------- writing files out ----------
const OUT = 'SI Music Editor';
const cleanName = n => String(n).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'song';
function bytesOf(f) {
  if (f.kind === 'text') return new TextEncoder().encode(f.text);
  if (f.kind === 'project') return new TextEncoder().encode(JSON.stringify(f.data, null, 1));
  if (f.kind === 'dance') {   // the project is stored, not deflated: a phone has no zlib, and project.json is small
    return new Uint8Array(Zip.zip([{ name: 'project.json', data: Buffer.from(JSON.stringify(f.data, null, 1), 'utf8'), store: true },
      ...(f.audio ? [{ name: `media/audio.${f.audio.ext}`, data: Buffer.from(f.audio.bytes), store: true }] : [])]));
  }
  return new Uint8Array(f.bytes);
}
const MIME = { mp3: 'audio/mpeg', wav: 'audio/wav', txt: 'text/plain', simusic: 'application/json', dance: 'application/zip' };
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const written = new Map();   // path we hand back -> { uri, name, bytes }
/** Writes bytes into Documents/SI Music Editor/<sub>/<name> (cache if that fails). Returns the path for the editor. */
async function writeOut(sub, name, u8, dirs = [Directory.Documents, Directory.Cache]) {
  name = cleanName(name);
  if (!native) { const p = `${OUT}/${sub ? sub + '/' : ''}${name}`; written.set(p, { name, bytes: u8 }); return p; }
  return writeRel([OUT, ...(sub ? sub.split('/').map(cleanName) : []), name].join('/'), u8, dirs);
}
/** Writes bytes at this path, in the first of these folders that takes it. */
async function writeRel(rel, u8, dirs) {
  const name = rel.split('/').pop();
  for (const directory of dirs) {
    try {
      // big files go over in pieces, so a 60 MB WAV never sits in memory as one huge string
      const CH = 3 * 1024 * 1024;
      await Filesystem.writeFile({ path: rel, directory, data: b64(u8.subarray(0, CH)), recursive: true });
      for (let o = CH; o < u8.length; o += CH) await Filesystem.appendFile({ path: rel, directory, data: b64(u8.subarray(o, o + CH)) });
      const { uri } = await Filesystem.getUri({ path: rel, directory });
      written.set(rel, { uri, name, bytes: null });
      return rel;
    } catch (e) { if (directory === dirs[dirs.length - 1]) throw e; }
  }
}

// ---------- SI Dance Files: the one folder where every SI app saves .dance files (DANCE-FORMAT.md) ----------
const DANCE_DIR = 'SI Dance Files';
const danceWhere = platform === 'ios' ? `Files › On My iPhone › Music Editor › ${DANCE_DIR}` : `Documents › ${DANCE_DIR}`;
let danceNotNow = false;   // "Not now" on Android: don't ask again until the app starts again
/** Saves a .dance in SI Dance Files and returns the path to hand to the share sheet, or null (then it goes where
 *  the other files go). Android: Documents › SI Dance Files, through the SIDanceFolder plugin; the phone asks once.
 *  iPhone: SI Dance Files in this app's folder in the Files app (iPhone apps can't share one folder without a paid
 *  Apple developer account). */
async function keepDance(name, u8) {
  name = cleanName(name);
  if (!native) return null;
  if (platform === 'ios') return writeRel(`${DANCE_DIR}/${name}`, u8, [Directory.Documents]);
  const A = window.SIFiles && window.SIFiles.android();
  if (!A || danceNotNow) return null;
  const st = await A.status();
  if (!st || !st.allowed) {
    const ask = window.smePhoneUI && window.smePhoneUI.askSheet;
    const go = !ask || await ask(`<b>Keep your .dance files in SI Dance Files?</b><p class="muted">Every SI app saves its .dance files in your phone's Documents › SI Dance Files and looks there first, so the Choreography Workbook finds this one straight away. The phone asks once: tap <b>Use this folder</b>, then <b>Allow</b>.</p>`,
      [{ label: 'Not now', fn: () => false }, { label: 'Use SI Dance Files', primary: true, fn: () => true }]);
    if (!go) { danceNotNow = true; return null; }
  }
  if (!await A.save(name, new Blob([u8], { type: 'application/zip' }))) { danceNotNow = true; return null; }
  // the share sheet takes a copy from the app's own cache (the folder's copy is the one that stays)
  const p = await writeRel(`${DANCE_DIR}/${name}`, u8, [Directory.Cache]);
  return p;
}
/** A .dance goes into SI Dance Files; if that can't be done, where the other files go. */
async function writeDance(sub, name, u8) {
  try { const p = await keepDance(name, u8); if (p) return { path: p, kept: true }; }
  catch (e) { console.warn('SI Dance Files:', e); }
  return { path: await writeOut(sub, name, u8), kept: false };
}
/** The share sheet with these files (a web page downloads them instead). */
async function share(paths, opts = {}) {
  const list = paths.map(p => written.get(p)).filter(Boolean);
  if (!list.length) return false;
  if (!native) {
    for (const f of list) {
      const a = document.createElement('a'), ext = f.name.split('.').pop().toLowerCase();
      a.href = URL.createObjectURL(new Blob([f.bytes], { type: MIME[ext] || 'application/octet-stream' })); a.download = f.name;
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
    }
    return true;
  }
  try { await Share.share({ title: opts.title || list[0].name, text: opts.text, files: list.map(f => f.uri), dialogTitle: opts.dialogTitle || 'Save or send' }); }
  catch (e) { if (!/cancel/i.test(e.message || '')) throw e; }
  return true;
}
async function saveAndShare(name, u8, title) {
  const p = /\.dance$/i.test(name) ? (await writeDance('', name, u8)).path : await writeOut('', name, u8);
  await share([p], { title });
  return p;
}

// ---------- the web, through the phone (no CORS) ----------
async function phoneFetch(url, opts = {}) {
  if (!native) return fetch(url, { ...opts, headers: { Accept: 'application/json' } });
  const r = await CapacitorHttp.request({ url, method: opts.method || 'GET', headers: opts.headers || {}, data: opts.body, responseType: 'text', connectTimeout: 15000, readTimeout: 15000 });
  const text = typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
  return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => text, json: async () => JSON.parse(text) };
}
Links.setFetch(phoneFetch);
const safe = fn => async (...a) => { try { return await fn(...a); } catch (e) { return { error: e.name === 'AbortError' ? 'No answer (are you online?)' : e.message }; } };
const openUrl = url => { if (!/^https:\/\//.test(String(url))) return; native ? Browser.open({ url }) : window.open(url, '_blank', 'noopener'); };

// ---------- version and updates ----------
let info = null;
async function buildInfo() {
  if (info) return info;
  try { info = await (await fetch('build-info.json')).json(); } catch (_) { info = { version: '0.0.0', build: 0 }; }
  return info;
}
const verNum = v => String(v).split('.').map(n => parseInt(n, 10) || 0).reduce((a, n) => a * 1000 + n, 0);
let updFound = null;
async function updateCheck() {
  const me = await buildInfo(), prefix = platform === 'ios' ? 'ios-v' : 'android-v';
  const current = `${me.version}${me.build ? ` (build ${me.build})` : ''}`;
  if (!native) return { ok: true, available: false, current };
  try {
    const r = await phoneFetch('https://api.github.com/repos/leeerickson/SI-Music-Editor/releases?per_page=40', { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'SI-Music-Editor' } });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    let best = null;
    for (const rel of JSON.parse(await r.text())) {
      const m = new RegExp(`^${prefix}(\\d+\\.\\d+\\.\\d+)(?:-build(\\d+))?$`).exec(rel.tag_name || '');
      if (!m || rel.draft) continue;
      const c = { version: m[1], build: +(m[2] || 0), v: verNum(m[1]), page: rel.html_url, test: !!rel.prerelease };
      if (!best || c.v > best.v || (c.v === best.v && c.build > best.build)) best = c;
    }
    if (!best) return { ok: true, available: false, current };
    const mine = verNum(me.version), newer = best.v > mine || (best.v === mine && me.build > 0 && best.build > me.build);
    updFound = newer ? best : null;
    return { ok: true, available: newer, version: best.version, build: best.build, test: best.test, page: best.page, canDownload: false, current };
  } catch (e) { return { ok: false, error: `Couldn't reach GitHub (${e.message || e}).` }; }
}

// ---------- window.sme ----------
window.sme = {
  phone: { platform, native, pick, share, files, written, openUrl, danceWhere },
  pickSong: () => pick(SONG_ACCEPT),
  async readSong(file) {
    const f = files.get(file); if (!f) throw new Error(`${baseName(file)} isn't open any more: pick it again.`);
    const bytes = await f.arrayBuffer();
    let tags = { title: '', artist: '', album: '' }; try { tags = Tags.read(Buffer.from(bytes)); } catch (_) {}
    return { name: f.name, path: file, hash: await sha1(bytes), tags, bytes };
  },
  cacheGet: async hash => { if (!/^[0-9a-f]{40}$/.test(hash)) return null; try { return (await idb('songs', 'readonly', s => s.get(hash))) || null; } catch (_) { return null; } },
  cachePut: async (hash, data) => { if (!/^[0-9a-f]{40}$/.test(hash)) return false; await idb('songs', 'readwrite', s => s.put(JSON.parse(JSON.stringify(data)), hash)); return true; },
  analyse(samples, opts) {
    const id = ++seq, w = getWorker(), x = samples instanceof Float32Array ? samples : new Float32Array(samples);
    return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); w.postMessage({ id, cmd: 'analyse', samples: x, opts: { ...(opts || {}), gpu: null } }); });
  },
  saveText: async (name, text) => saveAndShare(name, new TextEncoder().encode(text), 'Counts'),
  saveWav: async (name, bytes) => saveAndShare(name, new Uint8Array(bytes), 'Song (WAV)'),
  async saveFile(kind, name, payload) {
    const u8 = kind === 'mp3' ? new Uint8Array(payload.bytes) : kind === 'project' ? bytesOf({ kind, data: payload.data }) : bytesOf({ kind: 'dance', data: payload.data, audio: payload.audio });
    const p = await saveAndShare(baseName(name), u8, kind === 'dance' ? '.dance file' : kind === 'project' ? 'Project' : 'Song (MP3)');
    return { path: p, size: u8.length, ...(native && p.startsWith(DANCE_DIR + '/') ? { where: danceWhere } : {}) };
  },
  async outWrite(sub, list) {
    const out = [];
    for (const f of list) { const u8 = bytesOf(f), p = await writeOut(sub, f.name, u8); out.push({ path: p, size: u8.length }); }
    return { dir: `${platform === 'ios' ? 'Files › On My iPhone › Music Editor' : 'Documents'} › ${OUT}${sub ? ' › ' + sub.replace(/\//g, ' › ') : ''}`, files: out };
  },
  // "Save and send to Workbook": the .dance goes into SI Dance Files (where the other files go if that can't be done)
  async danceWrite(f) {
    if (!f || f.kind !== 'dance') throw new Error('not a .dance file');
    const u8 = bytesOf(f), r = await writeDance('', f.name, u8);
    return { dir: r.kept ? danceWhere : `${platform === 'ios' ? 'Files › On My iPhone › Music Editor' : 'Documents'} › ${OUT}`, files: [{ path: r.path, size: u8.length }] };
  },
  // "Open in the Choreography Workbook": the share sheet, where the Workbook Player (or any app) can take it
  async outOpen(file) { try { await share([file], { title: baseName(file), dialogTitle: 'Open with' }); return ''; } catch (e) { return e.message || 'Could not share it.'; } },
  outShow: async file => { await share([file]); return true; },
  async outMail({ subject, body, files: list }) { await share(list, { title: subject, text: body, dialogTitle: 'Send' }); return { how: 'share' }; },
  async readProject(file) {
    const f = files.get(file); if (!f) throw new Error('Pick the project again.');
    const data = JSON.parse(await f.text());
    if (!data || data.app !== 'si-music-editor' || data.kind !== 'project') throw new Error("This isn't an SI Music Editor project.");
    return { ...data, file, dir: '' };
  },
  // a phone can't look for the song next to the project: the teacher picks it (on a tap, see phone-ui.js)
  findProjectSong: (was) => window.smePhoneUI ? window.smePhoneUI.askForSong(baseName(String(was || '').replace(/\\/g, '/'))) : pick(SONG_ACCEPT),
  info: async () => { const i = await buildInfo(); return { version: i.version, build: i.build ? `Build ${i.build}` : 'Development build', platform }; },
  updateCheck: () => updateCheck(),
  updateDownload: async () => ({ ok: false, error: 'Get the new version from its page.' }),
  updateInstall: async () => ({ ok: false, error: 'Get the new version from its page.' }),
  updatePage: () => { if (updFound) openUrl(updFound.page); },
  onUpdateProgress: fn => on('update:progress', fn),
  findSong: safe(q => Links.findByWords(q || {})),
  songHints: async q => Links.nameHints(q || {}),
  findLinks: safe(q => Links.whereToBuy(q || {})),
  findLyrics: safe(q => Links.lyrics(q || {})),
  openLink: url => openUrl(url),
  txState: async () => ({ installed: false, noAuto: true, phone: true }),
  txPlan: async () => ({ error: 'Learning a song from its singing needs the computer version of SI Music Editor.' }),
  txInstall: async () => ({ error: 'Learning a song from its singing needs the computer version of SI Music Editor.' }),
  txCancel: async () => {},
  txRemove: async () => ({ ok: true }),
  onTxProgress: fn => on('tx:progress', fn),
  fxModule: async file => { if (!/^si-[a-z0-9-]+\.wasm$/.test(String(file))) throw new Error('not a module'); return new Uint8Array(await (await fetch('modules/' + file)).arrayBuffer()); },
  bootStep: (id, detail) => emit('boot', id, detail),
  bootDone: () => { emit('boot', 'done'); const s = document.getElementById('phoneSplash'); if (s) { s.classList.add('gone'); setTimeout(() => s.remove(), 500); } },
  onMenu: fn => on('menu', fn),
  onOpenFile: fn => on('open-file', fn),
  onProgress: fn => on('analyse:progress', fn),
  fileFromDrop: f => keep(f),
  // phone-ui.js: the menu sheet sends the same commands as the desktop menu bar
  menu: cmd => emit('menu', cmd),
  openFile: file => emit('open-file', file),
};
document.documentElement.classList.add('sme-phone', 'sme-' + platform);
// an iPhone mutes web audio with the ring/silent switch unless the page says it plays music
try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (_) {}
