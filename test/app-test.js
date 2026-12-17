// App test: starts SI Music Editor with Playwright, opens the reference song, and checks the counts of 8, picking
// a beat, "This is the 1", undo, zoom, playback and the cache. Set SME_SHOTS=<folder> to save screenshots.
// Linux: xvfb-run -a node test/app-test.js
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs'), os = require('os'), assert = require('assert');
const R = path.join(__dirname, '..');
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { fail++; console.log('FAIL', name, '\n     ', e.message); } }
(async () => {
  const song = path.join(R, 'test', 'ref', 'ref.wav');
  if (!fs.existsSync(song)) require('child_process').execFileSync(process.execPath, [path.join(R, 'build', 'get-model.js'), '--ref'], { stdio: 'inherit' });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sme-test-'));
  const shots = process.env.SME_SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
  const shot = async (w, name) => { if (shots) await w.screenshot({ path: path.join(shots, name + '.png') }); };
  const launch = () => electron.launch({ args: [R, `--user-data-dir=${userData}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' } });
  let app = await launch(), w = await app.firstWindow();
  const errors = []; w.on('pageerror', e => errors.push(e.message));
  await w.setViewportSize({ width: 1360, height: 900 });
  await w.waitForSelector('#drop');
  await shot(w, '01-start');
  let t0 = Date.now();
  await t('opens and maps a song', async () => {
    await w.evaluate(f => window.SME.open(f), song);
    await w.waitForFunction(() => window.SME.map && !document.getElementById('editor').hidden, null, { timeout: 180000 });
    const s = await w.evaluate(() => ({ engine: window.SME.engine, n: window.SME.map.beats.length, bpm: document.getElementById('chipBpm').textContent }));
    console.log('      mapped in', ((Date.now() - t0) / 1000).toFixed(1), 's:', JSON.stringify(s));
    assert.strictEqual(s.engine, 'beat-this'); assert(s.n > 75); assert(/12[34]\.\d BPM/.test(s.bpm));
  });
  await shot(w, '02-mapped');
  await t('first eight starts on the first chord', async () => {
    const r = await w.evaluate(() => { const S = window.SME; return { t: S.map.beats[S.map.anchors[0]], c: Array.from(S.lay.count.slice(0, 9)) }; });
    assert(Math.abs(r.t - 0.5) < 0.04); assert.deepStrictEqual(r.c, [1, 2, 3, 4, 5, 6, 7, 8, 1]);
  });
  await t('clicking a beat picks it; "1" makes it the 1; undo puts it back', async () => {
    const box = await w.locator('#cv').boundingBox();
    const x = await w.evaluate(() => window.SME.map.beats[3]);
    // find the beat's x position from the view
    const px = await w.evaluate(b => { const S = window.SME, c = document.getElementById('cv'), r = c.getBoundingClientRect(); const span = (() => { const t = Counts.tempo(S.map); return Math.min(S.song.duration, [1, 2, 4, 8, 16][S.view.zoom] * S.lay.P * 60 / t.bpm + 30 / t.bpm); })(); return (b - S.view.start) / span * r.width; }, x);
    await w.mouse.click(box.x + px, box.y + box.height * 0.6);
    assert.strictEqual(await w.evaluate(() => window.SME.pick), 3);
    assert.strictEqual(await w.locator('#fxOne').isDisabled(), false);
    await w.keyboard.press('1');
    assert.strictEqual(await w.evaluate(() => window.SME.lay.count[3]), 1);
    assert.strictEqual(await w.evaluate(() => window.SME.lay.count[11]), 1);
    await shot(w, '03-fixed-one');
    await w.click('#btnUndo');
    assert.strictEqual(await w.evaluate(() => window.SME.lay.count[0]), 1);
  });
  await t('dragging selects whole counts and explains what a cut would do', async () => {
    const box = await w.locator('#cv').boundingBox();
    await w.mouse.move(box.x + box.width * 0.30, box.y + box.height * 0.6); await w.mouse.down();
    await w.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.6, { steps: 5 }); await w.mouse.move(box.x + box.width * 0.56, box.y + box.height * 0.6, { steps: 5 }); await w.mouse.up();
    const sel = await w.evaluate(() => window.SME.sel); assert(sel && sel.b > sel.a, JSON.stringify(sel));
    const txt = await w.locator('#selInfo').innerText(); assert(/counts/.test(txt), txt);
    await shot(w, '04-selection');
  });
  await t('zoom shows more eights', async () => {
    await w.click('#btnZoomOut'); assert.strictEqual(await w.locator('#zoomLabel').innerText(), '8 eights');
    await w.click('#btnZoomIn');
  });
  await t('plays, with the count-along click', async () => {
    await w.check('#chkClick', { force: true });
    await w.evaluate(() => window.SME.play(4.3));
    await w.waitForTimeout(1500);
    const r = await w.evaluate(() => ({ t: window.SME.now(), count: document.getElementById('nowCount').textContent, eight: document.getElementById('nowEight').textContent }));
    await shot(w, '05-playing');
    await w.evaluate(() => window.SME.stop());
    assert(r.t > 5.0 && r.t < 6.6, 'time ' + r.t); assert(/^[1-8]$/.test(r.count), r.count); assert(/Eight [23]/.test(r.eight), r.eight);
  });
  await t('fix buttons: double, half, steady, reset', async () => {
    const n = await w.evaluate(() => window.SME.map.beats.length);
    await w.click('#fxDouble'); assert.strictEqual(await w.evaluate(() => window.SME.map.beats.length), n * 2 - 1);
    await w.click('#fxHalf'); assert.strictEqual(await w.evaluate(() => window.SME.map.beats.length), n);
    await w.click('#fxSteady'); await w.click('#fxReset');
    assert.strictEqual(await w.evaluate(() => window.SME.lay.count[0]), 1);
  });
  await app.close();
  await t('reopening the song uses the saved mapping (no wait)', async () => {
    app = await launch(); w = await app.firstWindow(); await w.waitForSelector('#drop');
    t0 = Date.now();
    await w.evaluate(f => window.SME.open(f), song);
    await w.waitForFunction(() => window.SME.map && !document.getElementById('editor').hidden, null, { timeout: 30000 });
    assert(Date.now() - t0 < 4000, 'took ' + (Date.now() - t0) + ' ms');
    await app.close();
  });
  await t('no page errors', () => assert.deepStrictEqual(errors, []));
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
