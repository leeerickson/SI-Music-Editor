// Folder test: .dance files go into SI Dance Files, the one folder every SI app saves .dance files in and looks in
// first (DANCE-FORMAT.md, "Where .dance files live"). The page is told it runs in the Android or iPhone app: a
// stand-in for Capacitor's native side answers Filesystem, Share and the SIDanceFolder plugin
// (android/.../SIDanceFolderPlugin.java) and keeps the files it is given.
// node test/folder-test.js
const pw = require('playwright');
const path = require('path'), fs = require('fs'), assert = require('assert');
const { serve } = require('../scripts/serve.js');
const M = path.join(__dirname, '..'), R = path.join(M, '..');
let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('ok  ', name); }
  catch (e) { fail++; console.log('FAIL', name, '\n     ', e.message); if (process.env.GITHUB_ACTIONS) console.log(`::error title=${name}::${e.message.replace(/\n/g, ' ')}`); }
}

// runs in the page before anything else: "?p=ios" makes it the iPhone app, otherwise the Android app
function nativeSide() {
  const ios = /[?&]p=ios/.test(location.search);
  if (ios) window.webkit = { messageHandlers: { bridge: { postMessage() {} } } }; else window.androidBridge = { postMessage() {} };
  const T = window.__native = { files: {}, folder: {}, allowed: false, asked: 0, shared: [], calls: [] };
  const len = s => atob(s).length;
  const impl = {
    Filesystem: {
      writeFile: async o => { T.files[o.directory + '/' + o.path] = len(o.data); return { uri: 'file:///' + o.directory + '/' + o.path }; },
      appendFile: async o => { T.files[o.directory + '/' + o.path] += len(o.data); return {}; },
      getUri: async o => ({ uri: 'file:///' + o.directory + '/' + o.path })
    },
    Share: { share: async o => { T.shared.push(o.files); return {}; } },
    Browser: { open: async () => ({}) },
    CapacitorHttp: { request: async () => ({ status: 404, data: '', headers: {} }) },
    SIDanceFolder: {
      status: async () => ({ allowed: T.allowed, name: 'SI Dance Files' }),
      allow: async () => { T.asked++; T.allowed = true; return { allowed: true, name: 'SI Dance Files' }; },
      list: async () => ({ name: 'SI Dance Files', files: [] }),
      write: async o => { if (!T.allowed) throw new Error('not allowed'); T.folder[o.name] = (o.append ? T.folder[o.name] || 0 : 0) + len(o.data); return { uri: 'content://x/' + o.name }; }
    }
  };
  window.Capacitor = {
    PluginHeaders: Object.keys(impl).filter(n => !(ios && n === 'SIDanceFolder')).map(name => ({ name, methods: Object.keys(impl[name]).map(m => ({ name: m, rtype: 'promise' })) })),
    nativePromise: (plugin, method, opts) => { T.calls.push(plugin + '.' + method); return impl[plugin][method](opts || {}); }
  };
}

(async () => {
  if (!fs.existsSync(path.join(M, 'www', 'index.html'))) require('child_process').execFileSync(process.execPath, [path.join(M, 'scripts', 'build-www.js')], { stdio: 'inherit' });
  const song = path.join(R, 'test', 'ref', 'ref.wav');
  if (!fs.existsSync(song)) require('child_process').execFileSync(process.execPath, [path.join(R, 'build', 'get-model.js'), '--ref'], { stdio: 'inherit', cwd: R });
  const srv = await serve(0), url = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await pw.chromium.launch();
  const ctx = await browser.newContext({ ...pw.devices['Pixel 7'] });
  await ctx.addInitScript(nativeSide);
  const errors = [];
  let w;
  const S = fn => w.evaluate(fn);
  const N = () => S(() => window.__native);
  async function openApp(q) {
    if (w) await w.close();
    w = await ctx.newPage(); w.on('pageerror', e => errors.push(e.message));
    await w.goto(url + q);
    await w.waitForFunction(() => window.sme && window.sme.phone && window.SME && window.SME.open, null, { timeout: 20000 });
    const [fc] = await Promise.all([w.waitForEvent('filechooser'), w.click('#btnOpen2')]); await fc.setFiles(song);
    await w.waitForFunction(() => window.SME.map && !document.getElementById('editor').hidden, null, { timeout: 300000 });
    await w.click('#tabs button[data-tab=save]');
  }
  const saved = () => w.waitForFunction(() => /Saved /.test(document.getElementById('saveInfo').innerText), null, { timeout: 120000 });

  await t('Android: the page thinks it is the Android app, with the folder plugin', async () => {
    await openApp('');
    assert.deepStrictEqual(await S(() => [window.sme.phone.platform, window.sme.phone.native, !!window.SIFiles.android()]), ['android', true, true]);
  });
  await t('Android: the first .dance asks to use SI Dance Files; then it is saved there and offered to the share sheet', async () => {
    await w.click('#saveDance');
    await w.waitForSelector('.phone-sheet .ask-text', { timeout: 120000 });
    assert(/SI Dance Files/.test(await w.textContent('.phone-sheet .ask-text')));
    await w.click('.phone-sheet .ask-acts button.primary');
    await saved();
    const n = await N(), names = Object.keys(n.folder);
    assert.strictEqual(n.asked, 1);
    assert(names.length === 1 && /^ref.*\.dance$/.test(names[0]) && n.folder[names[0]] > 100000, JSON.stringify(n.folder));
    assert(!Object.keys(n.files).some(f => f.startsWith('DOCUMENTS/')), 'no second copy in Documents › SI Music Editor: ' + Object.keys(n.files));
    assert.strictEqual(n.shared.length, 1); assert(/^file:\/\/\/CACHE\/SI Dance Files\/.*\.dance$/.test(n.shared[0][0]), n.shared[0][0]);
    assert(/in Documents › SI Dance Files/.test(await w.innerText('#saveInfo')), await w.innerText('#saveInfo'));
  });
  await t('Android: "Save and send to Workbook" keeps it in SI Dance Files too, without asking again', async () => {
    await w.click('#sendWorkbook');
    await w.waitForFunction(() => /Sent to the Choreography Workbook/.test(document.getElementById('saveInfo').innerText), null, { timeout: 120000 });
    const n = await N();
    assert.strictEqual(n.asked, 1); assert.strictEqual(await w.locator('.phone-sheet .ask').count(), 0);
    assert.strictEqual(n.shared.length, 2);
    assert(/kept in Documents › SI Dance Files/.test(await w.innerText('#saveInfo')), await w.innerText('#saveInfo'));
  });
  await t('Android: "Not now" saves it with the other files, and does not ask again until the app starts again', async () => {
    await openApp('');
    await w.click('#saveDance');
    await w.waitForSelector('.phone-sheet .ask-text', { timeout: 120000 });
    await w.click('.phone-sheet .ask-acts button:not(.primary)');
    await saved();
    let n = await N();
    assert.strictEqual(n.asked, 0); assert.deepStrictEqual(n.folder, {});
    assert(Object.keys(n.files).some(f => /^DOCUMENTS\/SI Music Editor\/.*\.dance$/.test(f)), Object.keys(n.files).join());
    await w.click('#saveDance'); await w.waitForTimeout(300);
    await w.waitForFunction(() => window.__native.shared.length === 2, null, { timeout: 120000 });
    assert.strictEqual(await w.locator('.phone-sheet .ask').count(), 0, 'asked again');
  });
  await t('iPhone: a .dance is saved in the app\'s SI Dance Files folder (Files › On My iPhone › Music Editor)', async () => {
    await openApp('?p=ios');
    assert.deepStrictEqual(await S(() => [window.sme.phone.platform, !!window.SIFiles.android()]), ['ios', false]);
    await w.click('#saveDance');
    await saved();
    const n = await N(), names = Object.keys(n.files);
    assert(names.length === 1 && /^DOCUMENTS\/SI Dance Files\/ref.*\.dance$/.test(names[0]) && n.files[names[0]] > 100000, JSON.stringify(n.files));
    assert.strictEqual(n.shared[0][0], 'file:///' + names[0]);
    assert(/in Files › On My iPhone › Music Editor › SI Dance Files/.test(await w.innerText('#saveInfo')), await w.innerText('#saveInfo'));
  });
  await t('iPhone: a song (MP3) still goes in the Music Editor\'s own folder', async () => {
    await w.click('#saveMp3');
    await w.waitForFunction(() => Object.keys(window.__native.files).some(f => /^DOCUMENTS\/SI Music Editor\/.*\.mp3$/.test(f)), null, { timeout: 120000 });
  });
  await t('no page errors', async () => { assert.deepStrictEqual(errors, []); });
  await browser.close(); srv.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
