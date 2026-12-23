// SI Music Editor: Electron main process. Window, menus, file dialogs, the analysis cache, and the beat model
// (run in a utility process so a 20-second analysis never freezes the window).
const { app, BrowserWindow, Menu, dialog, ipcMain, shell, utilityProcess, net, protocol, ShareMenu, screen } = require('electron');
const path = require('path'), fs = require('fs'), crypto = require('crypto');
const pkg = require('./package.json');
const Links = require('./songlinks.js');
const Tags = require('./tags.js');

const AUDIO_EXT = ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'aif', 'aiff', 'wma', 'webm'];
const PROJECT_EXT = 'simusic';   // an SI Music Editor project: the song's place and everything done to it, never the music
const Zip = require('./zipfile.js');
const SIDance = require('./si-dance-folder.js');
const Tx = require('./transcriber.js');
// sme-model:// serves the transcriber's downloaded files and its WebAssembly to the page (fetch can't read file://)
protocol.registerSchemesAsPrivileged([{ scheme: 'sme-model', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
// lets the transcriber use more than one CPU core when there's no suitable graphics card
app.commandLine.appendSwitch('enable-features', 'SharedArrayBuffer');
let win = null, analyser = null;
const cacheDir = () => { const d = path.join(app.getPath('userData'), 'songs'); fs.mkdirSync(d, { recursive: true }); return d; };

// Startup splash, as in Recital Show Player: a small window that says the app is opening and which part it's on,
// until the editor says it's ready (25 seconds at most, so a problem can never leave the app invisible).
let splash = null, mainShown = false, splashAt = null;
function createSplash() {
  if (process.env.SME_NO_SPLASH === '1' || process.env.SME_HIDDEN) return;
  splash = new BrowserWindow({ width: 560, height: 280, frame: false, resizable: false, maximizable: false, fullscreenable: false, center: true, show: false,
    backgroundColor: '#0E1119', title: pkg.productName, icon: path.join(__dirname, 'app', 'icon.png'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  splash.once('ready-to-show', () => { if (splash && !mainShown) splash.show(); });
  splash.webContents.once('did-finish-load', () => {
    if (!splash || splash.isDestroyed()) return;
    splash.webContents.executeJavaScript(`window.version(${JSON.stringify(`${pkg.version} · ${buildInfo()}`)})`).catch(() => {});
    if (splashAt) splashStep(splashAt.id, splashAt.detail, true);
  });
  splash.on('closed', () => { splash = null; });
  splash.loadFile(path.join(__dirname, 'app', 'splash.html')).catch(() => {});
}
function splashStep(id, detail, again) {
  if (!again) splashAt = { id, detail };
  if (!splash || splash.isDestroyed() || splash.webContents.isLoading()) return;
  splash.webContents.executeJavaScript(`window.step(${JSON.stringify(String(id))}, ${JSON.stringify(detail ? String(detail).slice(0, 80) : '')})`).catch(() => {});
}
function showMain() {
  if (mainShown || !win || win.isDestroyed()) return;
  mainShown = true;
  if (!process.env.SME_HIDDEN) { if (win.smeMaximise) win.maximize(); win.show(); }
  const s = splash; splash = null;
  if (s && !s.isDestroyed()) setTimeout(() => { if (!s.isDestroyed()) s.close(); }, 350); // a moment, so it doesn't flicker
}
ipcMain.on('boot:step', (e, id, detail) => { if (win && e.sender === win.webContents) splashStep(id, detail); });
ipcMain.on('boot:done', e => {
  if (!win || e.sender !== win.webContents) return;
  splashStep('beat'); getAnalyser(); // start the beat finder's process now, so the first song opens sooner
  setTimeout(() => { splashStep('ready'); setTimeout(showMain, 250); }, 150);
});

function createWindow() {
  // never taller or wider than the screen minus the taskbar (on a laptop at 150% the bottom of the Sound tab was
  // under the taskbar), and a screen smaller than the usual size opens the window maximised
  const wa = screen.getPrimaryDisplay().workAreaSize, small = wa.width < 1360 || wa.height < 860;
  win = new BrowserWindow({
    width: Math.min(1360, wa.width), height: Math.min(860, wa.height), minWidth: Math.min(980, wa.width), minHeight: Math.min(560, wa.height), center: true, backgroundColor: '#0E1119', show: false,
    title: pkg.productName, icon: path.join(__dirname, 'app', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.smeMaximise = small;
  createSplash();
  mainShown = false;
  const fallback = setTimeout(showMain, 25000);
  win.webContents.once('did-start-loading', () => splashStep('ui'));
  win.webContents.on('render-process-gone', () => showMain());
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
  // without a splash (tests, or a window opened again on macOS) the window shows as soon as it can
  win.once('ready-to-show', () => { if (!splash) showMain(); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('closed', () => { clearTimeout(fallback); win = null; });
}

const send = (ch, ...a) => { if (win && !win.isDestroyed()) win.webContents.send(ch, ...a); };
function buildMenu() {
  const isMac = process.platform === 'darwin';
  const t = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [
      { label: 'Open Song…', accelerator: 'CmdOrCtrl+O', click: () => send('menu', 'open') },
      { label: 'Save Project…', accelerator: 'CmdOrCtrl+S', click: () => send('menu', 'save-project') },
      { label: 'Save as MP3…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('menu', 'save-mp3') },
      { label: 'Save as .dance…', accelerator: 'CmdOrCtrl+Shift+D', click: () => send('menu', 'save-dance') },
      { label: 'Save as WAV…', click: () => send('menu', 'save-song') },
      { label: 'Save Counts As Text…', accelerator: 'CmdOrCtrl+Shift+E', click: () => send('menu', 'export-counts') },
      { type: 'separator' }, isMac ? { role: 'close' } : { role: 'quit' },
    ] },
    { label: 'Edit', submenu: [
      { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => send('menu', 'undo') },
      { label: 'Redo', accelerator: isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y', click: () => send('menu', 'redo') },
      { type: 'separator' },
      // the song edits; the keys are handled in the window (shown here so they can be found)
      { label: 'Cut the Selection', accelerator: 'Delete', registerAccelerator: false, click: () => send('menu', 'cut') },
      { label: 'Move the Selection…', accelerator: 'M', registerAccelerator: false, click: () => send('menu', 'move') },
      { label: 'Repeat the Selection', accelerator: 'CmdOrCtrl+D', registerAccelerator: false, click: () => send('menu', 'repeat') },
      { label: 'Fade Out over the Selection', click: () => send('menu', 'fade-out') },
      { label: 'Hear the Next Join', accelerator: 'J', registerAccelerator: false, click: () => send('menu', 'hear-join') },
      { label: 'Try Another Spot for the Join', accelerator: 'T', registerAccelerator: false, click: () => send('menu', 'another-spot') },
      { label: 'Back to the Original Song', click: () => send('menu', 'original') },
      { type: 'separator' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
    ] },
    { label: 'Counts', submenu: [
      { label: 'Make the Selected Beat the 1', accelerator: '1', registerAccelerator: false, click: () => send('menu', 'set-one') },
      { label: 'Restart the Count Here', click: () => send('menu', 'restart-here') },
      { label: 'Double Time', click: () => send('menu', 'double') },
      { label: 'Half Time', click: () => send('menu', 'half') },
      { label: 'Steady Tempo', click: () => send('menu', 'steady') },
      { type: 'separator' },
      { label: 'Map the Beats Again', click: () => send('menu', 'reanalyse') },
    ] },
    { label: 'View', submenu: [
      { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => send('menu', 'zoom-in') },
      { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => send('menu', 'zoom-out') },
      { label: 'Show the Whole Song', accelerator: 'CmdOrCtrl+0', click: () => send('menu', 'zoom-all') },
      { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' },
    ] },
    { label: 'Help', submenu: [
      { label: 'Check for Updates…', click: () => send('menu', 'check-updates') },
      { type: 'separator' },
      { label: 'About SI Music Editor', click: () => dialog.showMessageBox(win, { type: 'info', title: 'About', message: `${pkg.productName} ${pkg.version}`, detail: `${buildInfo()}\n\nBeat mapping: Beat This! (Foscarin, Schlüter, Widmer, ISMIR 2024), MIT licence.\nGPL-3.0.` }) },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(t));
}
function buildInfo() {
  try { const b = JSON.parse(fs.readFileSync(path.join(__dirname, 'app', 'build-info.json'), 'utf8')); return `Build ${b.build} (${b.commit})`; } catch (_) { return 'Development build'; }
}

// ---------- the beat model, in a utility process ----------
function getAnalyser() {
  if (analyser) return analyser;
  const child = utilityProcess.fork(path.join(__dirname, 'analyser.js'), [], { serviceName: 'SI Music Editor beat mapping' });
  const pending = new Map(); let seq = 0;
  child.on('message', m => {
    const p = pending.get(m.id); if (!p) return;
    if (m.progress != null) { p.onProgress && p.onProgress(m.progress, m.stage); return; }
    pending.delete(m.id); m.error ? p.reject(new Error(m.error)) : p.resolve(m.result);
  });
  child.on('exit', () => { for (const p of pending.values()) p.reject(new Error('The beat mapper stopped.')); pending.clear(); analyser = null; });
  analyser = {
    run(samples, opts, onProgress) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject, onProgress });
        child.postMessage({ id, cmd: 'analyse', samples, opts: { ...opts, modelDir: modelDir() } });
      });
    },
  };
  return analyser;
}
function modelDir() {
  const d = path.join(__dirname, 'app', 'models');
  return d.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}

ipcMain.handle('song:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Open a song', properties: ['openFile'], filters: [{ name: 'Music and projects', extensions: [...AUDIO_EXT, PROJECT_EXT] }, { name: 'SI Music Editor project', extensions: [PROJECT_EXT] }, { name: 'All files', extensions: ['*'] }] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('song:read', async (_e, file) => {
  const buf = await fs.promises.readFile(file);
  const hash = crypto.createHash('sha1').update(buf).digest('hex');
  return { name: path.basename(file), path: file, hash, tags: Tags.read(buf), bytes: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
});
ipcMain.handle('cache:get', async (_e, hash) => {
  if (!/^[0-9a-f]{40}$/.test(hash)) return null;
  try { return JSON.parse(await fs.promises.readFile(path.join(cacheDir(), hash + '.json'), 'utf8')); } catch (_) { return null; }
});
ipcMain.handle('cache:put', async (_e, hash, data) => {
  if (!/^[0-9a-f]{40}$/.test(hash)) return false;
  await fs.promises.writeFile(path.join(cacheDir(), hash + '.json'), JSON.stringify(data));
  return true;
});
ipcMain.handle('analyse', async (e, samples, opts) => {
  return getAnalyser().run(samples, opts || {}, (p, stage) => { if (!e.sender.isDestroyed()) e.sender.send('analyse:progress', p, stage); });
});
ipcMain.handle('save:text', async (_e, suggested, text) => {
  const r = await dialog.showSaveDialog(win, { title: 'Save counts', defaultPath: suggested, filters: [{ name: 'Text', extensions: ['txt'] }] });
  if (r.canceled || !r.filePath) return null;
  await fs.promises.writeFile(r.filePath, text);
  return r.filePath;
});
ipcMain.handle('save:wav', async (_e, suggested, bytes) => {
  const r = await dialog.showSaveDialog(win, { title: 'Save the edited song', defaultPath: suggested, filters: [{ name: 'WAV audio', extensions: ['wav'] }] });
  if (r.canceled || !r.filePath) return null;
  await fs.promises.writeFile(r.filePath, Buffer.from(bytes));
  return r.filePath;
});
// The other ways to save: an MP3, a .dance file (a zip: project.json the way the Choreography Workbook writes it,
// plus media/audio.<ext>), or a project (JSON; the music file itself is never touched).
const SAVE_KINDS = {
  mp3: { title: 'Save the song as an MP3', filters: [{ name: 'MP3 audio', extensions: ['mp3'] }] },
  dance: { title: 'Save a .dance file', filters: [{ name: '.dance file (Choreography Workbook, Recital Show Player)', extensions: ['dance'] }] },
  project: { title: 'Save the project', filters: [{ name: 'SI Music Editor project', extensions: [PROJECT_EXT] }] },
};
ipcMain.handle('save:file', async (_e, kind, suggested, payload) => {
  const k = SAVE_KINDS[kind]; if (!k) throw new Error('unknown kind ' + kind);
  // .dance files go to the shared SI Dance Files folder (Documents/SI Dance Files) unless the teacher picks another place.
  const defaultPath = kind === 'dance' ? path.join(SIDance.dir(app), path.basename(String(suggested || 'song.dance'))) : suggested;
  const r = await dialog.showSaveDialog(win, { title: k.title, defaultPath, filters: k.filters });
  if (r.canceled || !r.filePath) return null;
  let bytes;
  if (kind === 'mp3') bytes = Buffer.from(payload.bytes);
  else if (kind === 'project') bytes = Buffer.from(JSON.stringify(payload.data, null, 1), 'utf8');
  else bytes = Zip.zip([{ name: 'project.json', data: Buffer.from(JSON.stringify(payload.data, null, 1), 'utf8') },
    ...(payload.audio ? [{ name: `media/audio.${payload.audio.ext}`, data: Buffer.from(payload.audio.bytes), store: true }] : [])]);
  await fs.promises.writeFile(r.filePath, bytes);
  return { path: r.filePath, size: bytes.length };
});
// ---------- sending: to the Choreography Workbook, or by email ----------
// Files to send are written (no save dialog) under Documents/SI Music Editor/<folder>. Tests write under SME_OUT_DIR.
const outDir = sub => path.join(process.env.SME_OUT_DIR || path.join(app.getPath('documents'), 'SI Music Editor'), ...(sub ? [sub] : []));
const cleanName = n => String(n).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'song';
function fileBytes(f) {
  if (f.kind === 'text') return Buffer.from(f.text, 'utf8');
  if (f.kind === 'project') return Buffer.from(JSON.stringify(f.data, null, 1), 'utf8');
  if (f.kind === 'dance') return Zip.zip([{ name: 'project.json', data: Buffer.from(JSON.stringify(f.data, null, 1), 'utf8') },
    ...(f.audio ? [{ name: `media/audio.${f.audio.ext}`, data: Buffer.from(f.audio.bytes), store: true }] : [])]);
  return Buffer.from(f.bytes);
}
ipcMain.handle('out:write', async (_e, sub, files) => {
  const dir = outDir(sub && cleanName(sub)); await fs.promises.mkdir(dir, { recursive: true });
  const out = [];
  for (const f of files) { const p = path.join(dir, cleanName(f.name)), b = fileBytes(f); await fs.promises.writeFile(p, b); out.push({ path: p, size: b.length }); }
  return { dir, files: out };
});
// "Save and send to Workbook": the .dance file is written (no save dialog) to the shared SI Dance Files folder,
// where every studio app looks first. Tests point it elsewhere with SI_DANCE_DIR.
ipcMain.handle('dance:write', async (_e, f) => {
  if (!f || f.kind !== 'dance') throw new Error('not a .dance file');
  const dir = SIDance.dir(app); await fs.promises.mkdir(dir, { recursive: true });
  const p = path.join(dir, cleanName(f.name)), b = fileBytes(f); await fs.promises.writeFile(p, b);
  return { dir, files: [{ path: p, size: b.length }] };
});
// Open a file with the app the computer uses for it (a .dance file: the Choreography Workbook). '' when it opened.
ipcMain.handle('out:open', async (_e, file) => {
  if (process.env.SME_FAKE_NET) { (global.smeOpened = global.smeOpened || []).push('file:' + file); return ''; }
  return shell.openPath(file);
});
ipcMain.handle('out:show', (_e, file) => { if (!process.env.SME_FAKE_NET) shell.showItemInFolder(file); return true; });
// Email: on a Mac the share menu (Mail, Messages, AirDrop) takes the files themselves; elsewhere the email app opens
// with the message written and the folder with the files opens beside it, to drag them in.
ipcMain.handle('out:mail', async (_e, { to, subject, body, files }) => {
  if (process.platform === 'darwin' && ShareMenu && !process.env.SME_FAKE_NET) {
    new ShareMenu({ filePaths: files, texts: [body] }).popup({ window: win });
    return { how: 'share' };
  }
  const url = `mailto:${encodeURIComponent(to || '').replace(/%40/g, '@').replace(/%2C/gi, ',')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  openOut(url);
  if (files[0] && !process.env.SME_FAKE_NET) shell.showItemInFolder(files[0]);
  return { how: 'mailto' };
});
ipcMain.handle('project:read', async (_e, file) => {
  const data = JSON.parse(await fs.promises.readFile(file, 'utf8'));
  if (!data || data.app !== 'si-music-editor' || data.kind !== 'project') throw new Error("This isn't an SI Music Editor project.");
  return { ...data, file, dir: path.dirname(file) };
});
// A project's song when it isn't where it was: the same name next to the project, or the teacher finds it.
ipcMain.handle('project:findSong', async (_e, wasPath, projectDir) => {
  const name = path.basename(String(wasPath || '').replace(/\\/g, '/'));
  for (const p of [wasPath, path.join(projectDir || '', name)]) if (p && fs.existsSync(p)) return p;
  const r = await dialog.showOpenDialog(win, { title: `Where is ${name}?`, properties: ['openFile'], filters: [{ name: 'Music', extensions: AUDIO_EXT }, { name: 'All files', extensions: ['*'] }] });
  return r.canceled ? null : r.filePaths[0];
});
// ---------- finding the song online (songlinks.js) ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function settings() { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch (_) { return {}; } }
function saveSettings(s) { fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); }
if (process.env.SME_FAKE_NET) Links.setFetch(require(process.env.SME_FAKE_NET));
// Opens a web page in the teacher's browser (tests just note it).
const openOut = url => { if (process.env.SME_FAKE_NET) (global.smeOpened = global.smeOpened || []).push(url); else shell.openExternal(url); };
const safe = fn => async (_e, ...a) => { try { return await fn(...a); } catch (e) { return { error: e.name === 'AbortError' ? 'No answer (are you online?)' : e.message } } };
// Which song is this: from the words written down from the singing, its file name and tags (songlinks.js)
ipcMain.handle('song:find', safe(q => Links.findByWords(q || {})));
ipcMain.handle('song:hints', (_e, q) => Links.nameHints(q || {}));
ipcMain.handle('links:find', safe(q => Links.whereToBuy(q || {})));
ipcMain.handle('lyrics:find', safe(q => Links.lyrics(q || {})));
ipcMain.handle('links:open', (_e, url) => { if (/^https:\/\//.test(String(url))) openOut(url); });
// The effect modules (SI-VST-Plugins WebAssembly builds) shipped in app/modules
ipcMain.handle('fx:module', (_e, file) => { if (!/^si-[a-z0-9-]+\.wasm$/.test(String(file))) throw new Error('not a module'); return fs.readFileSync(path.join(__dirname, 'app', 'modules', file)); });
/* ---------- updates ----------
   Like Recital Show Player: looks at the GitHub releases for a newer version (v<version> or v<version>-build<n>),
   downloads the installer for this computer when the teacher asks, and opens it when asked. */
const UPD = pkg.updates || {};
const verNum = v => String(v || '').split('.').map(n => +n || 0).reduce((a, n) => a * 1000 + n, 0);
const buildNo = () => { try { return +JSON.parse(fs.readFileSync(path.join(__dirname, 'app', 'build-info.json'), 'utf8')).build || 0; } catch (_) { return 0; } };
const update = { found: null, file: '', downloading: false };
const webFetch = (url, opts) => process.env.SME_FAKE_NET ? require(process.env.SME_FAKE_NET)(url, opts) : net.fetch(url, opts);
ipcMain.handle('update:check', async (_e, auto) => {
  if (auto && process.env.SME_NO_AUTO_UPDATE) return { ok: true, available: false, current: pkg.version };   // tests
  if (!UPD.github) return { ok: false, error: 'No update address is set.' };
  const mine = { v: verNum(pkg.version), b: buildNo() }, current = pkg.version + (mine.b ? ` (build ${mine.b})` : '');
  try {
    const res = await webFetch(`https://api.github.com/repos/${UPD.github}/releases?per_page=20`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'SI-Music-Editor' } });
    if (res.status === 403 || res.status === 429) return { ok: false, error: 'GitHub is limiting checks right now; the app tries again later.' };
    if (!res.ok) return { ok: false, error: `GitHub answered ${res.status}.` };
    const list = JSON.parse(await res.text());
    const pick = process.platform === 'darwin' ? /\.dmg$/i : process.platform === 'win32' ? /Setup.*\.exe$/i : /\.AppImage$/i;
    const tag = new RegExp(`^${(UPD.tagPrefix || 'v').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+\\.\\d+\\.\\d+)(?:-build(\\d+))?$`);
    let best = null;
    for (const r of Array.isArray(list) ? list : []) {
      const m = tag.exec(r.tag_name || ''); if (!m || r.draft) continue;
      const cand = { v: verNum(m[1]), b: m[2] ? +m[2] : 0, version: m[1], build: m[2] ? +m[2] : 0, page: r.html_url, test: !!r.prerelease, asset: (r.assets || []).find(a => pick.test(a.name)) };
      if (!best || cand.v > best.v || (cand.v === best.v && cand.b > best.b)) best = cand;
    }
    if (!best) return { ok: true, available: false, current };
    // a newer version, or a newer build of this version (only when both builds are known)
    const newer = best.v > mine.v || (best.v === mine.v && mine.b > 0 && best.b > mine.b);
    update.found = newer ? best : null;
    return { ok: true, available: newer, version: best.version, build: best.build, test: best.test, page: best.page, canDownload: !!(newer && best.asset), current };
  } catch (err) { return { ok: false, error: `Couldn't reach GitHub (${err.message || err}).` }; }
});
ipcMain.handle('update:download', async () => {
  const f = update.found; if (!f || !f.asset) return { ok: false, error: 'There is nothing to download.' };
  if (update.downloading) return { ok: false, error: 'Already downloading.' };
  update.downloading = true;
  const file = path.join(app.getPath('downloads'), f.asset.name.replace(/[\\/:*?"<>|]+/g, '_'));
  try {
    const res = await net.fetch(f.asset.browser_download_url, { headers: { 'User-Agent': 'SI-Music-Editor' } });
    if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
    const total = +res.headers.get('content-length') || f.asset.size || 0, tmp = file + '.part', out = fs.createWriteStream(tmp);
    let got = 0, last = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      got += value.length; if (!out.write(Buffer.from(value))) await new Promise(r => out.once('drain', r));
      if (Date.now() - last > 300 && win && !win.isDestroyed()) { last = Date.now(); win.webContents.send('update:progress', total ? got / total : 0); }
    }
    await new Promise((r, j) => { out.on('error', j); out.end(r); });
    if (total && got !== total) throw new Error('the download was cut short');
    await fs.promises.rename(tmp, file);
    update.file = file;
    return { ok: true, file };
  } catch (err) { return { ok: false, error: err.message || String(err) }; }
  finally { update.downloading = false; }
});
ipcMain.handle('update:install', async () => {
  if (!update.file) return { ok: false, error: 'Download it first.' };
  const err = await shell.openPath(update.file);
  if (err) return { ok: false, error: err };
  if (process.platform === 'win32') setTimeout(() => app.quit(), 1500);   // the installer replaces the app
  return { ok: true };
});
ipcMain.handle('update:page', () => update.found && openOut(update.found.page));
/* ---------- the "Large" transcriber (transcriber.js), downloaded when the teacher asks ---------- */
const txDir = () => process.env.SME_TX_DIR || path.join(app.getPath('userData'), 'transcriber');
const txVendor = path.join(__dirname, 'app', 'vendor', 'transformers');
const tx = { busy: null };
ipcMain.handle('tx:state', () => ({ ...Tx.state(txDir()), downloading: !!tx.busy, noAuto: !!process.env.SME_NO_AUTO_MODEL,
  fakeWorker: process.env.SME_FAKE_WHISPER ? require('url').pathToFileURL(process.env.SME_FAKE_WHISPER).href : null }));
ipcMain.handle('tx:plan', safe(async (opts) => {
  const res = await webFetch(Tx.treeUrl(), { headers: { 'User-Agent': 'SI-Music-Editor' } });
  if (!res.ok) return { error: `Hugging Face answered ${res.status}.` };
  return Tx.plan(JSON.parse(await res.text()), { f16: !!(opts && opts.f16) });
}));
ipcMain.handle('tx:install', safe(async (opts) => {
  if (tx.busy) return { error: 'Already downloading.' };
  const res = await webFetch(Tx.treeUrl(), { headers: { 'User-Agent': 'SI-Music-Editor' } });
  if (!res.ok) return { error: `Hugging Face answered ${res.status}.` };
  const p = Tx.plan(JSON.parse(await res.text()), { f16: !!(opts && opts.f16) });
  tx.busy = { cancelled: false };
  try {
    return await Tx.install(p, txDir(), { fetch: webFetch, signal: tx.busy,
      onProgress: pr => win && !win.isDestroyed() && win.webContents.send('tx:progress', pr) });
  } catch (e) { return { error: e.message, cancelled: !!e.cancelled }; }
  finally { tx.busy = null; }
}));
ipcMain.handle('tx:cancel', () => { if (tx.busy) tx.busy.cancelled = true; });
ipcMain.handle('tx:remove', safe(async () => { if (tx.busy) return { error: 'Still downloading.' }; await Tx.remove(txDir()); return { ok: true }; }));
function serveModelFiles() {
  const { Readable } = require('stream');
  protocol.handle('sme-model', async (req) => {
    // the beat model, for mapping the beats on the graphics card (app/js/beat-gpu-worker.js)
    const beat = /^sme-model:\/\/local\/beat\/([\w.-]+\.onnx)$/.exec(req.url);
    const file = beat ? path.join(modelDir(), beat[1]) : Tx.serve(txDir(), txVendor, req.url);
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (!file) return new Response('not here', { status: 404, headers: cors });
    let st; try { st = await fs.promises.stat(file); } catch (_) { return new Response('not here', { status: 404, headers: cors }); }
    if (!st.isFile()) return new Response('not here', { status: 404, headers: cors });
    const type = file.endsWith('.wasm') ? 'application/wasm' : file.endsWith('.mjs') ? 'text/javascript' : file.endsWith('.json') ? 'application/json' : 'application/octet-stream';
    const headers = { ...cors, 'Content-Type': type, 'Content-Length': String(st.size) };
    if (req.method === 'HEAD') return new Response(null, { status: 200, headers });
    return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers });
  });
}
ipcMain.handle('app:info', () => ({ version: pkg.version, build: buildInfo(), platform: process.platform }));

// Windows: the taskbar takes its icon from the program file and groups by this id, which matches the installer's
// shortcut (build.appId), so the studio icon shows rather than Electron's own
// (written out: electron-builder takes the "build" block out of the packaged package.json)
if (process.platform === 'win32') app.setAppUserModelId('com.streamingidiot.musiceditor');
app.whenReady().then(() => {
  serveModelFiles();
  buildMenu(); createWindow();
  const arg = process.argv.slice(app.isPackaged ? 1 : 2).find(a => [...AUDIO_EXT, PROJECT_EXT].includes(path.extname(a).slice(1).toLowerCase()));
  if (arg) win.webContents.once('did-finish-load', () => send('open-file', path.resolve(arg)));
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
