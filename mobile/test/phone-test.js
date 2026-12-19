// Phone test: the phone app's web folder (mobile/www) in Chrome's engine (or Safari's: ENGINE=webkit) on a phone-sized
// touch screen. Opens the reference song from the "phone's" file picker, maps it, and checks the layout, touch
// picking and selecting, pinch zoom, the menu, cutting, saving an MP3 and a project, the cache, and opening the project.
// node test/phone-test.js [shots folder]      ENGINE=webkit DEVICE="iPhone 15" node test/phone-test.js
const pw = require('playwright');
const path = require('path'), fs = require('fs'), os = require('os'), assert = require('assert');
const { serve } = require('../scripts/serve.js');
const M = path.join(__dirname, '..'), R = path.join(M, '..');
const ENGINE = process.env.ENGINE || 'chromium', DEVICE = process.env.DEVICE || 'Pixel 7';
const shots = process.argv[2]; if (shots) fs.mkdirSync(shots, { recursive: true });
let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('ok  ', name); }
  catch (e) { fail++; console.log('FAIL', name, '\n     ', e.message); if (process.env.GITHUB_ACTIONS) console.log(`::error title=${name}::${e.message.replace(/\n/g, ' ')}`); }
}
(async () => {
  if (!fs.existsSync(path.join(M, 'www', 'index.html'))) require('child_process').execFileSync(process.execPath, [path.join(M, 'scripts', 'build-www.js')], { stdio: 'inherit' });
  const song = path.join(R, 'test', 'ref', 'ref.wav');
  if (!fs.existsSync(song)) require('child_process').execFileSync(process.execPath, [path.join(R, 'build', 'get-model.js'), '--ref'], { stdio: 'inherit', cwd: R });
  const srv = await serve(0), url = `http://127.0.0.1:${srv.address().port}/`;
  const browser = await pw[ENGINE].launch(ENGINE === 'chromium' ? { args: ['--autoplay-policy=no-user-gesture-required'] } : {});
  const ctx = await browser.newContext({ ...pw.devices[DEVICE], acceptDownloads: true });
  let w = await ctx.newPage();
  const errors = []; const watch = p => p.on('pageerror', e => errors.push(e.message));
  watch(w);
  const shot = async name => { if (shots) await w.screenshot({ path: path.join(shots, `${ENGINE}-${name}.png`) }); };
  const S = fn => w.evaluate(fn);
  const pickFile = async (button, file) => { const [fc] = await Promise.all([w.waitForEvent('filechooser'), w.click(button)]); await fc.setFiles(file); };
  // a finger: Chrome takes real touch events through the DevTools protocol; Safari's engine gets the mouse
  const cdp = ENGINE === 'chromium' ? await ctx.newCDPSession(w) : null;
  const touch = async (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  async function drag(x0, y0, x1, y1) {
    if (cdp) { await touch('touchStart', [[x0, y0]]); for (let k = 1; k <= 8; k++) await touch('touchMove', [[x0 + (x1 - x0) * k / 8, y0 + (y1 - y0) * k / 8]]); await touch('touchEnd', []); }
    else { await w.mouse.move(x0, y0); await w.mouse.down(); await w.mouse.move(x1, y1, { steps: 8 }); await w.mouse.up(); }
  }
  async function tap(x, y) { if (cdp) { await touch('touchStart', [[x, y]]); await touch('touchEnd', []); } else await w.mouse.click(x, y); }
  const cvBox = async () => (await w.locator('#cv').boundingBox());

  await w.goto(url);
  await t('starts on a phone: the phone layer, no desktop menu bar, the opening card', async () => {
    await w.waitForFunction(() => window.sme && window.sme.phone && window.SME && window.SME.open, null, { timeout: 20000 });
    assert(await S(() => document.documentElement.classList.contains('sme-phone')));
    assert.strictEqual(await w.locator('#btnOpen2').innerText(), 'Pick one from your phone');
    assert(await w.locator('#phoneMenuBtn').isVisible(), 'menu button');
    assert(await S(() => document.documentElement.scrollWidth <= innerWidth + 1), 'nothing wider than the screen');
  });
  await shot('01-start');
  let t0 = Date.now();
  await t('opens a song from the phone and maps its beats on the phone', async () => {
    await pickFile('#btnOpen2', song);
    await w.waitForFunction(() => window.SME.map && !document.getElementById('editor').hidden, null, { timeout: 300000 });
    const s = await S(() => ({ engine: window.SME.engine, n: window.SME.map.beats.length, bpm: document.getElementById('chipBpm').textContent, name: window.SME.song.name }));
    console.log('      mapped in', ((Date.now() - t0) / 1000).toFixed(1), 's:', JSON.stringify(s));
    assert.strictEqual(s.engine, 'beat-this'); assert(s.n > 75); assert(/12[34]\.\d BPM/.test(s.bpm), s.bpm); assert.strictEqual(s.name, 'ref.wav');
    const r = await S(() => { const S = window.SME; return { t: S.map.beats[S.map.anchors[0]], c: Array.from(S.lay.count.slice(0, 9)) }; });
    assert(Math.abs(r.t - 0.5) < 0.04, 'first 1 at ' + r.t); assert.deepStrictEqual(r.c, [1, 2, 3, 4, 5, 6, 7, 8, 1]);
  });
  await w.waitForTimeout(800);
  await shot('02-editor');
  await t('phone layout: fits the width, step bar at the bottom, counts and play button in view', async () => {
    const L = await S(() => {
      const r = id => document.getElementById(id).getBoundingClientRect().toJSON(), bar = document.querySelector('.tab-row').getBoundingClientRect();
      return { sw: document.documentElement.scrollWidth, vw: innerWidth, vh: innerHeight, bar: bar.toJSON(), cv: r('cv'), play: r('btnPlay'), tabs: [...document.querySelectorAll('#tabs button')].map(b => b.innerText.replace(/\s+/g, ' ').trim()) };
    });
    assert(L.sw <= L.vw + 1, `page ${L.sw}px wide on a ${L.vw}px screen`);
    assert(Math.abs(L.bar.bottom - L.vh) < 2 && L.bar.height < 110, 'step bar along the bottom: ' + JSON.stringify(L.bar));
    assert.deepStrictEqual(L.tabs, ['1 Counts', '2 Song', '3 Edit', '4 Sound', '5 Save']);
    assert(L.cv.top >= 0 && L.cv.bottom < L.vh * 0.5 && L.cv.right <= L.vw, 'counts at the top: ' + JSON.stringify(L.cv));
    assert(L.play.bottom < L.bar.top, 'play button above the bar');
    // the counts and play button stay put while the Edit page scrolls
    await w.click('#tabs button[data-tab=edit]');
    const before = (await cvBox()).y;
    await S(() => { document.getElementById('main').scrollTop = 400; });
    await w.waitForTimeout(200);
    assert(Math.abs((await cvBox()).y - before) < 2, 'counts pinned while the page scrolls');
    await S(() => { document.getElementById('main').scrollTop = 0; });
    await w.click('#tabs button[data-tab=counts]');
  });
  await t('a tap picks a beat; "This is the 1" works; undo', async () => {
    const b = await cvBox();
    const pick = await S(() => { const S = window.SME; const t = S.map.beats[S.map.anchors[0] + 2]; return (t - S.view.start) / S.spanSec(); });
    await tap(b.x + b.width * pick, b.y + b.height * 0.6);
    await w.waitForTimeout(150);
    const i = await S(() => window.SME.pick);
    assert(i != null && i >= 0, 'a beat is picked');
    assert(!(await w.locator('#fxOne').isDisabled()), 'This is the 1 is on');
    await w.click('#fxOne');
    assert.strictEqual(await S(() => window.SME.lay.count[window.SME.pick]), 1);
    await w.click('#btnUndo');
    assert.strictEqual(await S(() => window.SME.map.beats[window.SME.map.anchors[0]] < 0.6), true, 'undo puts the 1 back');
  });
  if (cdp) await t('pinch with two fingers zooms the counts; two fingers slide them', async () => {
    const b = await cvBox(), y = b.y + b.height / 2, cx = b.x + b.width / 2;
    const z0 = await S(() => window.SME.view.zoom);
    await touch('touchStart', [[cx - 40, y], [cx + 40, y]]);
    for (let k = 1; k <= 6; k++) await touch('touchMove', [[cx - 40 - k * 15, y], [cx + 40 + k * 15, y]]);
    await touch('touchEnd', []);
    const z1 = await S(() => window.SME.view.zoom);
    assert(z1 < z0, `zoomed in (${z0} -> ${z1})`);
    assert.strictEqual(await S(() => window.SME.sel), null, 'the second finger did not leave a selection');
    const s0 = await S(() => window.SME.view.start);
    await touch('touchStart', [[cx - 30, y], [cx + 30, y]]);
    for (let k = 1; k <= 6; k++) await touch('touchMove', [[cx - 30 - k * 20, y], [cx + 30 - k * 20, y]]);
    await touch('touchEnd', []);
    assert(await S(() => window.SME.view.start) > s0, 'slid later in the song');
    await S(() => { window.SME.view.zoom = 2; window.SME.view.start = 0; window.SME.refresh(); });
  });
  await t('the menu sheet: Show the whole song, and back', async () => {
    await w.click('#phoneMenuBtn');
    await w.waitForSelector('#phoneMenu.in');
    await shot('03-menu');
    await w.click('#phoneMenu button[data-cmd=zoom-all]');
    assert.strictEqual(await w.locator('#zoomLabel').innerText(), 'Whole song');
    await w.waitForTimeout(300);
    assert(await w.locator('#phoneMenu').isHidden(), 'sheet closed');
    await w.click('#btnZoomAll');
  });
  let lenBefore = 0;
  await t('a finger dragged across the counts selects whole eights; Cut takes them out; undo', async () => {
    lenBefore = await S(() => window.SME.song.rendered ? window.SME.song.rendered[0].length : 0);
    const dur0 = await S(() => window.SME.map.beats.length);
    const b = await cvBox();
    const [xa, xb] = await S(() => { const S = window.SME, B = S.map.beats, a = S.map.anchors[0]; return [B[a + 9], B[a + 13]].map(t => (t - S.view.start) / S.spanSec()); });
    await drag(b.x + b.width * xa, b.y + b.height * 0.6, b.x + b.width * xb, b.y + b.height * 0.6);
    await w.waitForTimeout(200);
    const sel = await S(() => window.SME.sel);
    assert(sel && sel.b > sel.a, 'selected: ' + JSON.stringify(sel));
    assert.strictEqual(await S(() => window.SME.tab), 'edit', 'the Edit step opens');
    assert(await w.locator('#selDock').isVisible() || await w.locator('#edCut').isVisible(), 'Cut can be reached');
    await shot('04-selected');
    // a button scrolled into view lands between the pinned counts and the step bar, not under them
    for (const where of [0, 99999]) {
      const cover = await S(top => { const m = document.getElementById('main'); m.scrollTop = top; document.getElementById('edCut').scrollIntoView({ block: 'nearest' });
        const r = document.getElementById('edCut').getBoundingClientRect(), st = document.querySelector('.phone-stick').getBoundingClientRect(), bar = document.querySelector('.tab-row').getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, stick: st.bottom, bar: bar.top }; }, where);
      assert(cover.top >= cover.stick - 1 && cover.bottom <= cover.bar + 1, 'Cut is in the clear: ' + JSON.stringify(cover));
    }
    await w.click('#edCut');
    await w.waitForFunction(n => window.SME.map.beats.length < n, dur0, { timeout: 20000 });
    await shot('05-cut');
    await w.click('#btnUndo');
    await w.waitForFunction(n => window.SME.map.beats.length === n, dur0, { timeout: 20000 });
  });
  await t('plays on a tap of Play', async () => {
    await w.click('#btnPlay');
    await w.waitForTimeout(1200);
    assert(await S(() => window.SME.isPlaying()), 'playing');
    assert(await S(() => window.SME.now()) > 0.3, 'the playhead moves: ' + await S(() => window.SME.now()));
    await w.click('#btnPlay');
  });
  await t('Save as MP3: the finished song comes out as an MP3 file', async () => {
    await w.click('#tabs button[data-tab=save]');
    const [dl] = await Promise.all([w.waitForEvent('download', { timeout: 120000 }), w.click('#saveMp3')]);
    const f = path.join(os.tmpdir(), 'sme-phone-' + dl.suggestedFilename()); await dl.saveAs(f);
    const b = fs.readFileSync(f);
    assert(/\.mp3$/.test(dl.suggestedFilename()), dl.suggestedFilename());
    assert(b.length > 100000 && (b.toString('latin1', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)), 'an MP3: ' + b.length);
    await w.waitForFunction(() => /Saved/.test(document.getElementById('saveInfo').innerText + document.body.innerText));
  });
  let projFile = null;
  await t('Save project, then open it again: the phone asks for the song, and everything comes back', async () => {
    const [dl] = await Promise.all([w.waitForEvent('download', { timeout: 30000 }), w.click('#saveProject')]);
    projFile = path.join(os.tmpdir(), 'sme-phone-' + dl.suggestedFilename()); await dl.saveAs(projFile);
    const p = JSON.parse(fs.readFileSync(projFile, 'utf8'));
    assert.strictEqual(p.app, 'si-music-editor'); assert(p.state.map.beats.length > 75);
    // a fresh page (nothing open), then the project from the picker
    await w.close(); w = await ctx.newPage(); watch(w); await w.goto(url);
    await w.waitForFunction(() => window.SME && window.SME.open);
    await pickFile('#btnOpen2', projFile);
    await w.waitForSelector('.phone-sheet .ask-text');
    assert(/ref\.wav/.test(await w.locator('.phone-sheet .ask-text').innerText()));
    await shot('06-where-is-song');
    const t1 = Date.now();
    await pickFile('.phone-sheet .btn.primary', song);
    await w.waitForFunction(() => window.SME.map && !document.getElementById('editor').hidden, null, { timeout: 60000 });
    assert(Date.now() - t1 < 30000, 'opened from the project, without mapping again');
    assert.strictEqual(await S(() => window.SME.map.beats.length), p.state.map.beats.length);
  });
  await t('the song opens again from the phone\'s cache, without mapping', async () => {
    await w.reload(); await w.waitForFunction(() => window.SME && window.SME.open);
    const t1 = Date.now();
    await pickFile('#btnOpen2', song);
    await w.waitForFunction(() => window.SME.map && !document.getElementById('editor').hidden, null, { timeout: 60000 });
    assert(Date.now() - t1 < 30000, `took ${Date.now() - t1} ms`);
  });
  await t('the transcriber says it is the computer version\'s', async () => {
    await w.click('#tabs button[data-tab=song]');
    assert(await w.locator('.phone-note').isVisible());
    assert(await w.locator('#lyrTx').isHidden());
  });
  await t('turned sideways: still fits', async () => {
    const v = w.viewportSize(); await w.setViewportSize({ width: v.height, height: v.width });
    await w.waitForTimeout(300);
    await shot('07-landscape');
    assert(await S(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await w.setViewportSize(v);
  });
  await t('no page errors', async () => { assert.deepStrictEqual(errors, []); });
  await browser.close(); srv.close();
  console.log(`\n${pass} passed, ${fail} failed (${ENGINE}, ${DEVICE})`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
