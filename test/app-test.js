// App test: starts SI Music Editor with Playwright, opens the reference song, and checks the counts of 8, picking
// a beat, "This is the 1", undo, zoom, playback and the cache. Set SME_SHOTS=<folder> to save screenshots.
// Linux: xvfb-run -a node test/app-test.js
const { _electron: electron } = require('playwright');
const path = require('path'), fs = require('fs'), os = require('os'), assert = require('assert');
const R = path.join(__dirname, '..');
let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { fail++; console.log('FAIL', name, '\n     ', e.message); if (process.env.GITHUB_ACTIONS) console.log(`::error title=${name.replace(/[:,\n]/g, ' ')}::${String(e.message).replace(/\r?\n/g, '%0A').slice(0, 900)}`); } }
(async () => {
  const song = path.join(R, 'test', 'ref', 'ref.wav');
  if (!fs.existsSync(song)) require('child_process').execFileSync(process.execPath, [path.join(R, 'build', 'get-model.js'), '--ref'], { stdio: 'inherit' });
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'sme-test-'));
  const shots = process.env.SME_SHOTS; if (shots) fs.mkdirSync(shots, { recursive: true });
  const tab = async (w, name) => { await w.click(`#tabs button[data-tab=${name}]`); assert(!(await w.locator(`.tab-page[data-tab=${name}]`).isHidden()), name + ' tab shows'); };
  const shot = async (w, name) => { if (shots) await w.screenshot({ path: path.join(shots, name + '.png') }); };
  const launch = () => electron.launch({ args: [R, `--user-data-dir=${userData}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1', SME_FAKE_NET: path.join(__dirname, 'fake-net.js'), SME_ACOUSTID_CLIENT: 'test-client', SME_NO_SPLASH: '1', SME_NO_AUTO_UPDATE: '1', SME_NO_AUTO_MODEL: '1', SME_FAKE_WHISPER: path.join(__dirname, 'whisper-fake-worker.mjs'), SME_OUT_DIR: path.join(userData, 'out'), SI_DANCE_DIR: path.join(userData, 'SI Dance Files') } });
  await t('start-up splash shows, then hands over to the editor', async () => {
    const a = await electron.launch({ args: [R, `--user-data-dir=${userData}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1', SME_NO_AUTO_MODEL: '1', SME_NO_AUTO_UPDATE: '1' } });
    await a.firstWindow();
    let first = null;
    for (let i = 0; i < 50 && !first; i++) { first = a.windows().find(x => /splash\.html$/.test(x.url())); if (!first) await new Promise(r => setTimeout(r, 100)); }
    assert(first, 'a splash window opened: ' + a.windows().map(x => x.url()).join(', '));
    await first.waitForLoadState('domcontentloaded');
    if (shots) { await first.evaluate(() => window.step('effects')); await first.screenshot({ path: path.join(shots, '00-splash.png') }); }
    for (let i = 0; i < 100; i++) { const ws = a.windows(); if (ws.length === 1 && /index\.html$/.test(ws[0].url())) break; await new Promise(r => setTimeout(r, 200)); }
    const ws = a.windows(); assert.deepStrictEqual(ws.map(x => x.url().split('/').pop()), ['index.html'], 'only the editor is left');
    assert(await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), 'editor visible');
    await a.close();
  });
  let app = await launch(), w = await app.firstWindow();
  const errors = []; w.on('pageerror', e => errors.push(e.message));
  await w.setViewportSize({ width: 1360, height: 900 });
  await w.waitForSelector('#drop'); await w.waitForFunction(() => window.SME && window.SME.open, null, { timeout: 20000 });
  await shot(w, '01-start');
  let t0 = Date.now();
  await t('opens and maps a song', async () => {
    // the loading notes change colour step by step
    await w.evaluate(() => { window.steps = []; const busy = document.getElementById('busy'), add = s => { if (s && window.steps[window.steps.length - 1] !== s) window.steps.push(s); };
      // steps can change twice before the observer runs: each record's old value is the step before the next one
      new MutationObserver(recs => { for (const r of recs) if (r.attributeName === 'data-step') add(r.oldValue); add(busy.dataset.step); }).observe(busy, { attributeFilter: ['data-step'], attributeOldValue: true }); });
    await w.evaluate(f => window.SME.open(f), song);
    await w.waitForFunction(() => window.steps.includes('5'), null, { timeout: 120000 }); await shot(w, '01b-loading');
    await w.waitForFunction(() => window.SME.map && !document.getElementById('editor').hidden, null, { timeout: 180000 });
    const s = await w.evaluate(() => ({ engine: window.SME.engine, n: window.SME.map.beats.length, bpm: document.getElementById('chipBpm').textContent }));
    console.log('      mapped in', ((Date.now() - t0) / 1000).toFixed(1), 's:', JSON.stringify(s));
    // which processor found the beats (a CI machine with a graphics card shows whether it agreed with the CPU)
    console.log((process.env.CI ? '::notice::' : '      ') + 'beats found on: ' + JSON.stringify(await w.evaluate(() => ({ device: window.SME.device, gpu: window.SME.gpuState(), off: localStorage.getItem('sme-gpu-off') }))));
    assert.strictEqual(s.engine, 'beat-this'); assert(s.n > 75); assert(/12[34]\.\d BPM/.test(s.bpm));
    assert.strictEqual(await w.locator('#zoomLabel').innerText(), '2 eights', 'opens on about a quarter of the song (11 eights)');
    assert.deepStrictEqual(await w.evaluate(() => window.steps), ['1', '2', '4', '5', '6', '7', '8'], 'every loading step in order (no model yet, so no learning step): ' + JSON.stringify(await w.evaluate(() => window.steps)));
    await w.click('#btnZoomAll'); assert.strictEqual(await w.locator('#zoomLabel').innerText(), 'Whole song');
    await w.click('#btnZoomAll'); assert.strictEqual(await w.locator('#zoomLabel').innerText(), '2 eights');
    await w.evaluate(() => { window.SME.view.zoom = 2; window.SME.refresh(); });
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
    if (await w.locator('#zoomLabel').innerText() !== '4 eights') await w.click('#btnZoomAll');   // back to where the counts start
    assert.strictEqual(await w.locator('#zoomLabel').innerText(), '4 eights');
    await w.click('#btnZoomOut'); assert.strictEqual(await w.locator('#zoomLabel').innerText(), '8 eights');
    await w.click('#btnZoomIn');
    await w.click('#btnZoomAll'); assert.strictEqual(await w.locator('#zoomLabel').innerText(), 'Whole song');
    assert(await w.evaluate(() => { const S = window.SME; return S.view.start === 0 && Math.abs(S.view.zoom - 6) < 1e-9; }));
    await shot(w, '04b-whole-song');
    await w.click('#btnZoomAll'); assert.strictEqual(await w.locator('#zoomLabel').innerText(), '4 eights');
  });
  await t('drag the playhead by its handle', async () => {
    await w.evaluate(() => { const S = window.SME; S.stop(); S.sel = null; S.view.start = 0; S.refresh(); });
    const p = await w.evaluate(() => { const S = window.SME, r = document.getElementById('cv').getBoundingClientRect(), sp = S.span ? S.span() : null; return { x: r.left + (S.now() - S.view.start) / (window.SME.spanSec()) * r.width, y: r.top + 60, w: r.width }; });
    const t0 = await w.evaluate(() => window.SME.now());
    await w.mouse.move(p.x, p.y + 40); await w.mouse.down(); await w.mouse.move(p.x + p.w * 0.2, p.y + 40, { steps: 5 }); await w.mouse.up();
    const t1 = await w.evaluate(() => window.SME.now());
    assert(t1 > t0 + 0.5, `the playhead moved: ${t0} -> ${t1}`);
    assert.strictEqual(await w.evaluate(() => window.SME.sel), null, 'dragging the playhead selects nothing');
  });
  await t('the magnifier shows only while the playhead is held, centred on it, and hides on release', async () => {
    await w.evaluate(() => { const S = window.SME; S.stop(); S.sel = null; S.view.start = 0; S.seek(S.spanSec() / 2); S.refresh(); });
    assert.strictEqual(await w.evaluate(() => window.SME.loupe), null, 'not shown just for being paused');
    const p = await w.evaluate(() => { const S = window.SME, r = document.getElementById('cv').getBoundingClientRect(); return { x: r.left + (S.now() - S.view.start) / S.spanSec() * r.width, y: r.top + 100, w: r.width }; });
    await w.mouse.move(p.x, p.y); await w.mouse.down();
    const m = await w.evaluate(() => window.SME.loupe);
    assert(m && Math.abs(m.x + m.w / 2 - m.playX) < 1 && m.zoom === 2, 'centred on the playhead while held: ' + JSON.stringify(m));
    await w.mouse.move(p.x + p.w * 0.05, p.y, { steps: 3 });
    assert(await w.evaluate(() => window.SME.loupe), 'follows while dragging'); await shot(w, '04c-loupe');
    await w.mouse.up();
    assert.strictEqual(await w.evaluate(() => window.SME.loupe), null, 'hidden when the mouse is let go');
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
  await t('the timeline scrolls smoothly under the playhead while playing', async () => {
    const r = await w.evaluate(async () => { const S = window.SME, keep = { ...S.view }; S.view.zoom = 1; S.view.start = 0; S.refresh();
      const sp = S.spanSec(); S.play(sp * 0.3); const a = []; const t0 = performance.now();
      while (performance.now() - t0 < 4500) { await new Promise(requestAnimationFrame); a.push({ v: S.view.start, f: (S.now() - S.view.start) / sp }); }
      S.stop(); Object.assign(S.view, keep); S.refresh(); let big = 0; for (let i = 1; i < a.length; i++) big = Math.max(big, Math.abs(a[i].v - a[i - 1].v) / sp); return { n: a.length, big, first: a[0].v, last: a[a.length - 1].v, f: a[a.length - 1].f }; });
    assert(r.first === 0 && r.last > 0.5, 'it scrolled: ' + JSON.stringify(r)); assert(r.big < 0.15, 'no jumps: ' + JSON.stringify(r)); assert(Math.abs(r.f - 0.4) < 0.06, 'the playhead stays put: ' + JSON.stringify(r));
  });
  await t('fix buttons: double, half, steady, reset', async () => {
    await tab(w, 'counts');
    const n = await w.evaluate(() => window.SME.map.beats.length);
    await w.click('#fxDouble'); assert.strictEqual(await w.evaluate(() => window.SME.map.beats.length), n * 2 - 1);
    await w.click('#fxHalf'); assert.strictEqual(await w.evaluate(() => window.SME.map.beats.length), n);
    await w.click('#fxSteady'); await w.click('#fxReset');
    assert.strictEqual(await w.evaluate(() => window.SME.lay.count[0]), 1);
  });
  const xOf = async tt => { const box = await w.locator('#cv').boundingBox(); const px = await w.evaluate(tt => { const S = window.SME, r = document.getElementById('cv').getBoundingClientRect(), t = Counts.tempo(S.map), per = 60 / t.bpm; const sp = Math.min(S.song.duration, [1, 2, 4, 8, 16][S.view.zoom] * S.lay.P * per + per * 0.5); return (tt - S.view.start) / sp * r.width; }, tt); return { x: box.x + px, y: box.y + box.height * 0.6 }; };
  const runOn = c => { for (let i = 1; i < c.length; i++) if (c[i] !== c[i - 1] % 8 + 1) return `count ${i}: ${c[i - 1]} then ${c[i]}`; return ''; };
  const state = () => w.evaluate(() => { const S = window.SME; return { dur: S.song.duration, n: S.map.beats.length, joins: S.joins.length, segs: S.edit.segs.length, c: Array.from(S.lay.count), sel: S.sel, gaps: S.map.beats.slice(1).map((b, i) => b - S.map.beats[i]) }; });
  const even = st => { const g = st.gaps.slice(2, -2), med = g.slice().sort((a, b) => a - b)[g.length >> 1]; return Math.max(...g.map(v => Math.abs(v - med))); };
  let orig, kept;
  await t('dragging inside an eight selects the whole eight', async () => {
    // the playhead goes to the start: left where the last test stopped, it can sit under the drag and be dragged instead
    await w.evaluate(() => { const S = window.SME; S.seek(0); S.view.zoom = 2; S.view.start = 0; S.refresh(); document.querySelector('main').scrollTo(0, 0); });
    orig = await state();
    const B = await w.evaluate(() => window.SME.map.beats);
    const p1 = await xOf((B[10] + B[11]) / 2), p2 = await xOf((B[12] + B[13]) / 2);
    await w.mouse.move(p1.x, p1.y); await w.mouse.down(); await w.mouse.move(p2.x, p2.y, { steps: 6 }); await w.mouse.up();
    assert.deepStrictEqual((await state()).sel, { a: 8, b: 15 });
    assert.strictEqual(await w.locator('#edCut').isDisabled(), false);
    assert(/Chords: /.test(await w.locator('#selInfo').innerText()), 'the chords of the selection');
    await shot(w, '06-eight-selected');
  });
  await t('Edit tab: the 1-2-3 guide follows along; the tool dock shows with picked counts when the tools are out of sight', async () => {
    await tab(w, 'edit');
    assert.strictEqual(await w.locator('#editSteps li.now').getAttribute('data-s'), '2', 'counts picked: step 2');
    assert.strictEqual(await w.locator('#edCut').isDisabled(), false);
    await tab(w, 'counts');
    assert.strictEqual(await w.locator('#selDock').isHidden(), false, 'the dock is there on another tab');
    assert(/counts/.test(await w.locator('#dockWhat').innerText()));
    await shot(w, '06b-dock');
    const sel = await w.evaluate(() => window.SME.sel);
    await w.click('#dockClose'); assert.strictEqual(await w.evaluate(() => window.SME.sel), null); assert.strictEqual(await w.locator('#selDock').isHidden(), true);
    await w.evaluate(s => { window.SME.sel = s; window.SME.refresh(); }, sel);
    await tab(w, 'edit'); await w.evaluate(() => document.getElementById('toolGrid').scrollIntoView({ block: 'center' })); await w.waitForTimeout(700); await shot(w, '06c-edit-tools');
  });
  await t('Studio step bar: Music is lit; a step shows its card, Go to Save opens the Save tab, Escape closes a card', async () => {
    const sel = await w.evaluate(() => window.SME.sel);
    assert.strictEqual(await w.locator('#studioSteps .si-steps .here').getAttribute('data-step'), 'music');
    await w.click('#studioSteps [data-step="practise"]');
    await w.locator('.si-step-card').waitFor();
    assert(/Class Player/.test(await w.locator('.si-step-card').innerText()));
    await w.keyboard.press('Escape'); await w.waitForTimeout(150);
    assert.strictEqual(await w.locator('.si-step-card').count(), 0, 'Escape closes the card');
    await w.click('#studioSteps [data-step="dance"]'); await w.locator('.si-step-card .si-step-go').waitFor();
    await w.waitForTimeout(500); await shot(w, '06d-step-card');
    await w.click('.si-step-card .si-step-go');
    assert.strictEqual(await w.evaluate(() => window.SME.tab), 'save');
    await w.evaluate(s => { window.SME.sel = s; window.SME.refresh(); }, sel);
    await tab(w, 'edit'); await w.evaluate(() => { document.scrollingElement.scrollTo(0, 0); document.querySelector('main').scrollTo(0, 0); });
  });
  await t('Counts tab: a 1-2-3 guide, the big tempo with a count ball, tool tiles; the sticky Next button walks through the tabs', async () => {
    const sel = await w.evaluate(() => window.SME.sel);
    await w.evaluate(() => { window.SME.sel = null; window.SME.refresh(); });
    await tab(w, 'counts');
    assert.strictEqual(await w.locator('#countSteps li.now').count(), 1, 'one step lit');
    assert(/BPM/.test(await w.locator('#tempoInfo .bpm-big').innerText()));
    assert.strictEqual(await w.locator('#countTools .tool').count(), 6);
    await w.locator('#nextDock').waitFor({ state: 'visible' });
    assert(/Song and lyrics/.test(await w.locator('#nextDock').innerText()));
    await w.waitForTimeout(500); await shot(w, '02b-counts-tab');
    await w.click('#nextDock');
    assert.strictEqual(await w.evaluate(() => window.SME.tab), 'song');
    assert(/Edit/.test(await w.locator('#nextDock').innerText()), 'then on to Edit');
    await tab(w, 'save'); assert.strictEqual(await w.locator('#nextDock').isHidden(), true, 'no Next on the last tab');
    await w.evaluate(s => { window.SME.sel = s; window.SME.refresh(); }, sel);
    await tab(w, 'edit'); await w.evaluate(() => { document.scrollingElement.scrollTo(0, 0); document.querySelector('main').scrollTo(0, 0); });
  });
  await t('Delete cuts the eight: one join, the counts and the beat carry on evenly; undo puts it back', async () => {
    await w.keyboard.press('Delete');
    const st = await state(), per = 60 / 124;
    assert(Math.abs(orig.dur - st.dur - 8 * per) < 0.03, `length ${orig.dur} -> ${st.dur}`);
    assert.strictEqual(st.n, orig.n - 8); assert.strictEqual(st.joins, 1); assert.strictEqual(runOn(st.c), '');
    assert(even(st) < 0.03, 'beats uneven by ' + even(st));
    assert(/1 join/.test(await w.locator('#joinInfo').innerText()));
    assert.strictEqual(await w.evaluate(() => window.SME.checks.length), 1);
    const th = await w.evaluate(() => window.SME.theory);
    assert.strictEqual(th.length, 1); assert(/32-count phrase/.test(th[0].text), th[0].text);
    assert(await w.locator('#joinInfo .theory li').count() >= 1, 'the music theory of the join is shown');
    assert(/major|minor|unclear/.test(await w.locator('#chipKey').innerText()));
    await shot(w, '07-cut');
    await w.click('#btnUndo');
    const u = await state(); assert(Math.abs(u.dur - orig.dur) < 1e-6); assert.strictEqual(u.joins, 0);
    await w.click('#btnRedo'); assert.strictEqual((await state()).joins, 1);
    await w.click('#btnUndo');
  });
  await t('Ctrl D repeats an eight right after itself', async () => {
    await w.evaluate(() => { const S = window.SME; S.sel = { a: 16, b: 23 }; S.refresh(); });
    await w.keyboard.press('Control+d');
    const st = await state();
    assert.strictEqual(st.n, orig.n + 8); assert.strictEqual(st.joins, 1); assert.strictEqual(runOn(st.c), '');
    assert.deepStrictEqual(st.sel, { a: 24, b: 31 }, 'the copy is selected');
    assert(even(st) < 0.03, 'beats uneven by ' + even(st));
    await w.click('#btnUndo');
  });
  await t('Move: pick the eight, click the 1 where it goes', async () => {
    await tab(w, 'edit');
    await w.evaluate(() => { const S = window.SME; S.sel = { a: 0, b: 7 }; S.view.zoom = 3; S.view.start = 0; S.refresh(); });
    await w.click('#edMove'); await w.evaluate(() => document.querySelector('main').scrollTo(0, 0));
    assert(/Click where it goes/.test(await w.locator('#selInfo').innerText()));
    const B = await w.evaluate(() => window.SME.map.beats);
    const p = await xOf(B[24] + 0.08); await w.mouse.move(p.x, p.y); await shot(w, '08-moving');
    await w.mouse.click(p.x, p.y);
    const st = await state();
    assert.strictEqual(st.n, orig.n); assert(Math.abs(st.dur - orig.dur) < 0.002, st.dur); assert.strictEqual(runOn(st.c), '');
    assert.deepStrictEqual(st.sel, { a: 16, b: 23 }, 'the moved eight stays selected');
    const segs = await w.evaluate(() => window.SME.edit.segs.map(s => s.t0.toFixed(3) + '-' + s.t1.toFixed(3)));
    assert.strictEqual(segs.length, 3, segs.join(' '));
    await shot(w, '09-moved');
    await w.click('#edOriginal');
    assert.strictEqual((await state()).segs, 1);
  });
  await t('fade-out ending and saving the edited song as WAV', async () => {
    await tab(w, 'edit');
    await w.evaluate(() => { const S = window.SME; S.sel = { a: 8, b: 15 }; S.refresh(); });
    await w.click('#edCut');
    await w.evaluate(() => { const S = window.SME; S.sel = { a: 40, b: 47 }; S.refresh(); });
    await w.click('#edFade');
    const st = await state(), out = path.join(userData, 'saved.wav');
    assert.strictEqual(st.n, 48);
    await app.evaluate(({ dialog }, out) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: out }); }, out);
    // the effects are on from the start; this checks the edit itself, so without them (a reverb would add a tail)
    await w.evaluate(async () => { const S = window.SME; S.fx.fixer.on = S.fx.verb.on = false; await S.saveSong(); S.fx.fixer.on = S.fx.verb.on = true; });
    for (let i = 0; i < 50 && !fs.existsSync(out); i++) await w.waitForTimeout(100);
    await w.waitForTimeout(300);
    const b = fs.readFileSync(out), sr = b.readUInt32LE(24), bits = b.readUInt16LE(34), ch = b.readUInt16LE(22), frames = (b.length - 44) / (ch * bits / 8);
    assert.strictEqual(sr, 22050, 'saved at the song\'s own rate'); assert.strictEqual(bits, 24);
    assert(Math.abs(frames / sr - st.dur) < 0.001, `${frames / sr} s vs ${st.dur}`);
    let tail = 0; for (let i = b.length - 3 * ch * 200; i < b.length; i += 3) tail = Math.max(tail, Math.abs(b.readIntLE(i, 3)));
    assert(tail < 2000, 'ends faded out: ' + tail);
    await shot(w, '10-edited');
  });
  await t('transitions: pick one for a join and the ending, louder and quieter, fade in', async () => {
    await tab(w, 'edit');
    await w.evaluate(() => { const S = window.SME; S.edits.original(); S.sel = { a: 8, b: 15 }; S.refresh(); });
    await w.click('#edCut');
    assert.strictEqual(await w.locator('#txList .tx-row').count(), 2, 'a join and the ending');
    await w.selectOption('#txList select[data-k="1"]', 'stutter');
    let st = await w.evaluate(() => { const S = window.SME; S.stop(); return { type: S.joins[0].type, tx: S.edit.tx, n: S.map.beats.length }; });
    assert.strictEqual(st.type, 'stutter'); assert.strictEqual(Object.keys(st.tx).length, 1);
    await w.selectOption('#txList select[data-k="2"]', 'tapestop');
    assert.strictEqual(await w.evaluate(() => window.SME.edit.endTx.type), 'tapestop');
    assert.strictEqual(await w.evaluate(() => window.SME.map.beats.length), st.n, 'the counts stay the same');
    await w.evaluate(() => { const S = window.SME; S.sel = { a: 16, b: 23 }; S.refresh(); });
    await w.click('#edQuieter'); await w.click('#edQuieter');
    assert.strictEqual(await w.evaluate(() => window.SME.edit.vol[0].db), -6);
    assert(/Volume/.test(await w.locator('#txList').innerText()));
    await shot(w, '10b-transitions');
    await w.click('#txVolReset'); assert.strictEqual(await w.evaluate(() => window.SME.edit.vol), undefined);
    await w.evaluate(() => { const S = window.SME; S.sel = { a: 0, b: 7 }; S.refresh(); });
    await w.click('#edFadeIn');
    assert(await w.evaluate(() => window.SME.edit.fadeIn > 0));
    await w.selectOption('#txList select[data-k="1"]', 'cut');
    assert.strictEqual(await w.evaluate(() => window.SME.edit.tx), undefined);
    await w.click('#edOriginal');
  });
  await t('blur out a word: drag across it, try the ways to cover it, uncover it', async () => {
    await tab(w, 'edit');
    await w.evaluate(() => { const S = window.SME; S.stop(); S.edits.original(); S.view.zoom = 1; S.view.start = 4; S.refresh(); document.querySelector('main').scrollTo(0, 0); });
    await w.click('#edBlur');
    assert(/Drag across the word/.test(await w.locator('#selInfo').innerText()));
    const r = await w.locator('#cv').boundingBox(), sp = await w.evaluate(() => window.SME.spanSec()), st = await w.evaluate(() => window.SME.view.start);
    const xAt = t => r.x + (t - st) / sp * r.width;
    await w.mouse.move(xAt(5.0), r.y + r.height * 0.6); await w.mouse.down(); await w.mouse.move(xAt(5.5), r.y + r.height * 0.6, { steps: 4 }); await w.mouse.up();
    const word = await w.evaluate(() => window.SME.word);
    assert(Math.abs(word.a - 5) < 0.05 && Math.abs(word.b - 5.5) < 0.05, JSON.stringify(word));
    assert.strictEqual(await w.locator('#wordBox .word-opt').count(), 6);
    const before = await w.evaluate(() => window.SME.song.duration);
    for (const k of ['bleep', 'patch', 'voice']) {
      await w.click(`#wordBox [data-b="${k}"]`);
      const b = await w.evaluate(() => window.SME.edit.blur);
      assert.strictEqual(b.length, 1, 'one word, its cover replaced'); assert.strictEqual(b[0].type, k);
    }
    assert.strictEqual(await w.evaluate(() => window.SME.song.duration), before, 'the length and counts stay');
    await shot(w, '10c-blur-word');
    await w.click('#wordDone');
    assert(/Hide the voice/.test(await w.locator('#txList').innerText()));
    await w.click('#txList [data-unblur]');
    assert.strictEqual(await w.evaluate(() => window.SME.edit.blur), undefined);
    await w.evaluate(() => window.SME.stop());
  });
  await t('sections are found and can be renamed from the strip above the counts', async () => {
    const n = await w.evaluate(() => window.SME.secList.length); assert(n >= 1);
    await w.evaluate(() => document.querySelector('main').scrollTo(0, 0));
    const box = await w.locator('#cv').boundingBox();
    await w.evaluate(() => { const S = window.SME; S.view.zoom = 6; S.view.start = 0; S.refresh(); });
    await w.mouse.click(box.x + box.width * 0.5, box.y + 10);
    assert.strictEqual(await w.locator('#secMenu').isHidden(), false);
    await shot(w, '11-section-menu');
    await w.click('#secMenu button[data-name="Bridge"]');
    const names = await w.evaluate(() => window.SME.secList.map(x => x.label));
    assert(names.includes('Bridge'), names.join());
    await w.click('#btnUndo'); assert.strictEqual(await w.evaluate(() => window.SME.secList.length), n);
  });
  await t('dragging a section by its flag moves it; dragging the flag edge moves where it starts', async () => {
    await w.evaluate(() => { const S = window.SME; S.edits.original(); S.view.zoom = 6; S.view.start = 0; S.refresh(); document.querySelector('main').scrollTo(0, 0); });
    const info = await w.evaluate(() => { const S = window.SME; return { runs: S.secRuns(), n: S.map.beats.length, B: S.map.beats, dur: S.song.duration, secs: S.secList.map(x => [x.label, x.a]) }; });
    assert(info.runs.length >= 2, JSON.stringify(info.secs));
    const box = await w.locator('#cv').boundingBox(), X = tt => box.x + tt / info.dur * box.width;
    // edge: move the start of the second section one eight later
    const r1 = info.runs[1], a0 = info.B[r1.a];
    await w.mouse.move(X(a0) + 2, box.y + 10); await w.mouse.down(); await w.mouse.move(X(info.B[r1.a + 8]) + 3, box.y + 10, { steps: 8 }); await w.mouse.up();
    const after = await w.evaluate(() => window.SME.secList.map(x => x.a));
    assert.strictEqual(after[1], r1.a + 8, JSON.stringify(after));
    await w.click('#btnUndo');
    // block: drag a section to just before the last one (the second, or the first if the song has only three)
    const runs = await w.evaluate(() => window.SME.secRuns()), r = runs[runs.length > 3 ? 1 : 0], mid = (info.B[r.a] + (r.b < info.n ? info.B[r.b] : info.dur)) / 2;
    await w.mouse.move(X(mid), box.y + 10); await w.mouse.down(); const last = runs[runs.length - 1]; await w.mouse.move(X(info.B[last.a]) + 2, box.y + 10, { steps: 10 });
    await shot(w, '11b-drag-section'); await w.mouse.up();
    const st = await state();
    assert(Math.abs(st.dur - info.dur) < 0.002); assert.strictEqual(runOn(st.c), ''); assert(st.joins >= 1, 'joins ' + st.joins);
    assert.strictEqual(await w.evaluate(() => { const S = window.SME, rs = S.secRuns(); return rs[rs.length - 2].k; }), r.k, 'the section now comes just before the last one');
    await w.click('#btnUndo');
  });
  await t('fit to a length makes an edit close to the time, on the beat', async () => {
    await tab(w, 'edit');
    await w.fill('#fitTime', '0:30'); await w.click('#fitGo');
    const st = await state(), opts = await w.evaluate(() => window.SME.fitOptions().map(o => [o.length, o.about]));
    assert(opts.length >= 1); assert(Math.abs(st.dur - 30) < 4, 'length ' + st.dur + ' ' + JSON.stringify(opts));
    assert.strictEqual(runOn(st.c), ''); assert(even(st) < 0.03);
    assert(await w.locator('#fitList .fit-opt').count() >= 1);
    await shot(w, '12-fit');
    kept = await w.evaluate(() => JSON.stringify(window.SME.edit));
  });
  await t('find this song: by name, then buy and stream links; a Spotify link works too', async () => {
    await tab(w, 'song');
    await w.evaluate(() => document.querySelector('.findp').scrollIntoView());
    // "ref.wav" names no song: opening it looked it up by its file name and found nothing (nothing opened on its own)
    assert(/Not found from the file name/.test(await w.locator('#findInfo').innerText()), await w.locator('#findInfo').innerText());
    assert.strictEqual(await app.evaluate(() => global.smeOpened), undefined);
    await w.fill('#findQ', 'The Test Band - Rodeo In Space'); await w.press('#findQ', 'Enter');
    await w.waitForFunction(() => !document.getElementById('findOut').hidden, null, { timeout: 30000 });
    const txt = await w.locator('#findOut').innerText();
    assert(/Rodeo In Space/.test(txt) && /The Test Band/.test(txt) && /1\.29 USD/.test(txt), txt);
    await w.evaluate(() => document.querySelector('main').scrollTo(0, 1e6)); await shot(w, '13-found');
    await w.locator('#findOut button', { hasText: 'Amazon' }).first().click();
    await w.waitForFunction(() => true);
    assert.strictEqual((await app.evaluate(() => global.smeOpened)).pop(), 'https://amazon.com/dp/B0TEST');
    await w.fill('#findQ', 'https://open.spotify.com/track/abc'); await w.press('#findQ', 'Enter');
    await w.waitForFunction(() => /Spotify/.test(document.getElementById('findOut').textContent), null, { timeout: 10000 });
    assert.strictEqual(await w.evaluate(() => window.SME.found.title), 'Rodeo In Space');
  });
  await t('the Song and lyrics tab lists what was fixed as the song opened (the header chip goes there)', async () => {
    await tab(w, 'edit'); await w.click('#chipFixed');
    assert.strictEqual(await w.locator('.tab-page[data-tab="song"]').isHidden(), false, 'the chip opens the Song and lyrics tab');
    const items = await w.locator('#fixList li').allInnerTexts();
    assert(items.length >= 1 && items.some(x => /loudest peak/i.test(x)), JSON.stringify(items));
    assert(/kHz/.test(await w.locator('#fixFile').innerText()));
    await shot(w, '14b-fixed-list');
  });
  await t('lyrics: found song brings its timed lyrics from LRCLIB, shown on the counts; Later moves them', async () => {
    await tab(w, 'song'); await w.evaluate(() => { window.SME_PLAYLOG = []; });
    await w.waitForFunction(() => document.querySelectorAll('.lyr-line').length > 0, null, { timeout: 10000 });
    const n = await w.locator('.lyr-line').count(); assert.strictEqual(n, 5, 'five sung lines, minus any cut ones? ' + n);
    const first = await w.evaluate(() => window.SME.lyrPlaced.filter(p => p.text).map(p => [p.text, p.eight, p.count]));
    assert(first.every(([, e, c]) => e >= 1 && c >= 1 && c <= 8), JSON.stringify(first));
    const t0 = await w.evaluate(() => window.SME.lyrPlaced[0].t);
    await w.click('#lyrLater', { modifiers: ['Shift'] });
    assert(Math.abs(await w.evaluate(() => window.SME.lyrPlaced[0].t) - t0 - 1) < 1e-6, 'moved a second later');
    assert(/later by 1\.0 s/.test(await w.locator('#lyrShiftInfo').innerText()));
    await w.click('#lyrEarlier', { modifiers: ['Shift'] });
    await w.locator('.lyr-line').first().click();
    // wait until the music has reached the line (a line lit from before doesn't count)
    const lit = () => w.waitForFunction(() => window.SME.now() >= window.SME.lyrPlaced[0].t && document.querySelectorAll('.lyr-line.now').length === 1, null, { timeout: 8000 }).catch(() => {});
    await lit();
    // a busy test machine can leave the audio clock stalled at the first play: click once more
    if (await w.locator('.lyr-line.now').count() !== 1) { await w.locator('.lyr-line').first().click(); await lit(); }
    assert(await w.locator('.lyr-line.now').count() === 1, 'the playing line is lit: ' + JSON.stringify(await w.evaluate(() => ({ now: window.SME.now(), lines: window.SME.lyrPlaced.slice(0, 3).map(p => p.t), playing: window.SME.isPlaying(), audio: window.SME.audioState(), undo: window.SME.undo.map(u => u.label).slice(-4), mode: window.SME.mode, word: window.SME.word, log: (window.SME_PLAYLOG || []).slice(-6) })))); assert(await w.locator('#karaoke').isVisible() && (await w.locator('#kNow').innerText()).length > 0, 'karaoke shows the sung line'); await shot(w, '15b-karaoke'); await w.evaluate(() => window.SME.stop());
    await w.evaluate(() => { const S = window.SME; S.view.zoom = 3; S.view.start = 0; S.refresh(); document.querySelector('main').scrollTo(0, 0); });
    // the lyrics lane: every line as a bar along the bottom of the counts, in the edited song's time
    const sp = await w.evaluate(() => window.SME.lyrSpans.map(p => [p.t, p.end, p.text]));
    assert(sp.length >= 4 && sp.every(p => p[1] > p[0]), JSON.stringify(sp));
    // a selection names the words in it, and says when it starts in the middle of a line
    const words = await w.evaluate(() => { const m = window.SME.map, B = m.beats, sp = window.SME.lyrSpans[0];
      let a = 0; while (a + 1 < B.length && B[a + 1] <= sp.t + (sp.end - sp.t) / 2) a++;
      window.SME.sel = { a, b: Math.min(B.length - 1, a + 7) }; window.SME.refresh(); return document.getElementById('selInfo').innerText; });
    assert(/Words: “/.test(words) && /starts in the middle of/.test(words), words);
    await w.evaluate(() => { window.SME.sel = null; window.SME.refresh(); });
    await shot(w, '15-lyrics-on-counts');
    await w.evaluate(() => document.querySelector('#lyrPanel').scrollIntoView()); await shot(w, '16-lyrics-panel');
  });
  if (process.env.SME_TABSHOTS) await t('pictures of each whole tab (SME_TABSHOTS)', async () => {
    fs.mkdirSync(process.env.SME_TABSHOTS, { recursive: true });
    await w.evaluate(() => { window.SME.stop(); const st = document.createElement('style'); st.id = 'tabshots'; st.textContent = 'html,body{height:auto!important;overflow:visible!important} main{overflow:visible!important} .next-dock,.sel-dock{display:none!important}'; document.head.append(st); });
    for (const n of ['counts', 'song', 'edit', 'save']) {
      await tab(w, n); await w.waitForTimeout(900);
      await w.locator(`.tab-page[data-tab=${n}]`).screenshot({ path: path.join(process.env.SME_TABSHOTS, `tab-${n}.png`) });
    }
    await w.evaluate(() => document.getElementById('tabshots').remove());
  });
  await t('Audio Fixer and Mid Verb: every plugin control with its defaults, presets, heard live, saved song has them in', async () => {
    await tab(w, 'sound');
    await w.evaluate(() => document.querySelector('.fxp').scrollIntoView());
    assert.strictEqual(await w.locator('#fxFixerOn').isChecked(), true, 'on from the start');
    assert.strictEqual(await w.locator('#fxPreset').inputValue(), 'orbital', 'OrbitalDebris Default to start');
    assert.strictEqual(await w.locator('#fxVerbPreset').inputValue(), 'booth', 'Studio Booth to start');
    assert.strictEqual(await w.evaluate(() => window.SME.fx.verb.on), true, 'Mid Verb on from the start');
    assert.strictEqual(await w.locator('#fxFixerSimple .fx-sl').count(), 10);
    await w.click('#fxView button[data-v=detail]');
    assert.strictEqual(await w.locator('#fxFixerDetail .fx-sl').count(), 9 + 24 + 6, 'every setting of the plugin');
    assert.strictEqual(await w.locator('#fxVerbCtl .fx-sl').count(), 6);
    assert.strictEqual(await w.locator('#fxFixerDetail [data-sym=b1_thr] output').innerText(), '-20.0 dB');
    assert.strictEqual(await w.locator('#fxFixerDetail [data-sym=ceiling] output').innerText(), '-1.0 dB', 'OrbitalDebris Default sets the ceiling');
    await w.selectOption('#fxPreset', 'youtube');
    assert.strictEqual(await w.locator('#fxFixerOn').isChecked(), true);
    assert.strictEqual(await w.locator('#fxFixerSimple [data-sym=glue] output').innerText(), '75%');
    await w.selectOption('#fxVerbPreset', 'plate');
    await w.click('#fxView button[data-v=simple]');
    const tiles = await w.evaluate(() => [...document.querySelectorAll('#fxFixerSimple .fx-sl, #fxVerbCtl .fx-sl')].map(el => { const c = el.querySelector('canvas'), n = el.querySelector('span').getBoundingClientRect(), s = el.querySelector('input,select').getBoundingClientRect(), o = el.querySelector('output').getBoundingClientRect();
      const px = c && c.width ? c.getContext('2d').getImageData(0, 0, c.width, c.height).data : []; let ink = 0; for (let i = 3; i < px.length; i += 4) if (px[i] > 20) ink++;
      return { sym: el.dataset.sym, gap: s.top - n.bottom, left: n.left - s.left, right: s.right - o.right, ink }; }));
    await w.waitForTimeout(500);
    assert.strictEqual(tiles.length, 16);
    for (const q of tiles) assert(q.gap >= -1 && q.gap < 12 && Math.abs(q.left) < 3, 'the name sits right above its slider: ' + JSON.stringify(q));
    await w.waitForFunction(() => [...document.querySelectorAll('#fxFixerSimple canvas, #fxVerbCtl canvas')].every(c => { if (!c.width) return false; const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < px.length; i += 4) if (px[i] > 20) return true; return false; }), null, { timeout: 5000 });
    const glue = w.locator('#fxFixerSimple [data-sym=glue] input');
    assert(Math.abs(+await glue.inputValue() - 750) <= 1, 'the preset slid the cap to 75%');
    await glue.scrollIntoViewIfNeeded();   // the mouse goes by place on the screen: the slider has to be there
    const gb = await glue.boundingBox(); await w.mouse.move(gb.x + 8 + (gb.width - 16) * 0.75, gb.y + gb.height / 2); await w.mouse.down(); await w.mouse.move(gb.x + 8 + (gb.width - 16) * 0.3, gb.y + gb.height / 2, { steps: 8 }); await shot(w, '14a-drag'); await w.mouse.up();
    const gv = parseInt(await w.locator('#fxFixerSimple [data-sym=glue] output').innerText(), 10); assert(Math.abs(gv - 30) <= 2, 'dragged to 30%: ' + gv);
    await w.selectOption('#fxPreset', 'youtube'); await w.evaluate(() => window.SME.play(5)); await w.waitForTimeout(800); await shot(w, '14b-tiles-playing'); await w.evaluate(() => window.SME.stop());
    if (shots) { await w.setViewportSize({ width: 2000, height: 1000 }); await w.waitForTimeout(300); await shot(w, '14c-tiles-wide'); await w.setViewportSize({ width: 1360, height: 900 }); }
    await w.click('#fxView button[data-v=detail]');
    assert.strictEqual(await w.evaluate(() => window.SME.fx.verb.on), true);
    const live = await w.evaluate(async () => { const c = await window.SME.fxReady(); return c ? { errors: c.errors } : null; });
    assert(live, 'live effects chain started'); assert.deepStrictEqual(live.errors, []);
    await w.evaluate(() => window.SME.play(5)); await w.waitForTimeout(800);
    await w.evaluate(() => document.querySelector('main').scrollTo(0, 1e6)); await shot(w, '14-polish-detailed');
    await w.evaluate(() => window.SME.stop());
    await w.click('#fxView button[data-v=simple]');
    assert(/On:/.test(await w.locator('#fxInfo').innerText()));
    await w.evaluate(() => document.querySelector('.fxp').scrollIntoView()); await shot(w, '14-polish');
    const r = await w.evaluate(async () => {
      const S = window.SME, out = await S.fxRender(), dry = S.song.rendered[0];
      let diff = 0, ok = true, peak = 0;
      for (let i = 0; i < dry.length; i++) { diff += Math.abs(out[0][i] - dry[i]); if (!isFinite(out[0][i])) ok = false; peak = Math.max(peak, Math.abs(out[0][i]), Math.abs(out[1][i])); }
      return { ch: out.length, len: out[0].length, dry: dry.length, diff: diff / dry.length, ok, peak };
    });
    assert.strictEqual(r.ch, 2); assert(r.ok, 'finite'); assert(r.diff > 1e-3, 'the sound changed ' + r.diff);
    assert(r.len >= r.dry, 'nothing lost at the end'); assert(r.peak <= 1.0, 'limited: peak ' + r.peak);
    const out = path.join(userData, 'polished.wav');
    await app.evaluate(({ dialog }, out) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: out }); }, out);
    await w.evaluate(() => window.SME.saveSong());
    for (let i = 0; i < 100 && !fs.existsSync(out); i++) await w.waitForTimeout(100);
    await w.waitForTimeout(300);
    assert.strictEqual(fs.readFileSync(out).readUInt16LE(22), 2, 'stereo');
  });
  await t('speed: 80% plays slower through the stretcher, keeps the key, and the saved song is longer by 1/0.8', async () => {
    await w.evaluate(() => window.SME.setSpeed(0.8));
    assert.strictEqual(await w.locator('#speedOut').innerText(), '80%');
    assert(/at 80%/.test(await w.locator('#chipBpm').innerText()));
    // the small reset button puts it back to normal speed
    assert(await w.locator('#speedReset').isEnabled());
    await w.click('#speedReset');
    assert.strictEqual(await w.locator('#speedOut').innerText(), '100%'); assert(await w.locator('#speedReset').isDisabled());
    await w.evaluate(() => window.SME.setSpeed(0.8));
    await w.evaluate(() => window.SME.play(2));
    await w.waitForFunction(() => window.SME.now() > 2.05, null, { timeout: 10000 });
    const a = await w.evaluate(() => window.SME.now()); await w.waitForTimeout(1000); const b = await w.evaluate(() => window.SME.now());
    // moving the slider while it plays glides to the new speed: no restart, no jump back
    const g = await w.evaluate(async () => { const S = window.SME, el = document.getElementById('speed'); const before = S.now(); el.value = 0.6; el.dispatchEvent(new Event('input')); const right = S.now(); await new Promise(r => setTimeout(r, 1000)); return { before, right, after: S.now(), playing: !document.querySelector('#playIcon use[href="#i-play"]') }; });
    assert(g.playing && g.right >= g.before - 0.01, 'kept playing from the same place: ' + JSON.stringify(g));
    assert(Math.abs((g.after - g.right) - 0.6) < 0.15, 'then moves 0.6 s a second: ' + JSON.stringify(g));
    await w.evaluate(() => window.SME.stop()); await w.evaluate(() => window.SME.setSpeed(0.8));
    assert(Math.abs((b - a) - 0.8) < 0.15, 'one second of play moves 0.8 s through the song: ' + (b - a));
    const r = await w.evaluate(async () => {
      const S = window.SME, sr = S.song.src.sampleRate, inp = S.song.rendered[0], out = await S.stretchRender();
      // pitch kept: the averaged spectrum after matches the spectrum before as it is, better than
      // the spectrum before moved by the speed (which is what a plain slow-down would give)
      const spec = (x, a) => {
        const N = 4096, S = new Float64Array(N / 2);
        for (let o = a; o + N <= a + sr * 2; o += N / 2) {
          const re = new Float64Array(N), im = new Float64Array(N);
          for (let i = 0; i < N; i++) re[i] = x[o + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
          for (let i = 1, j = 0; i < N; i++) { let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
          for (let L = 2; L <= N; L <<= 1) { const w = -2 * Math.PI / L; for (let i = 0; i < N; i += L) for (let k = 0; k < L / 2; k++) {
            const c = Math.cos(w * k), s = Math.sin(w * k), u = i + k, v = u + L / 2, tr = re[v] * c - im[v] * s, ti = re[v] * s + im[v] * c;
            re[v] = re[u] - tr; im[v] = im[u] - ti; re[u] += tr; im[u] += ti; } }
          for (let k = 0; k < N / 2; k++) S[k] += Math.hypot(re[k], im[k]);
        }
        return S;
      };
      const sim = (A, B, f) => { let ab = 0, aa = 0, bb = 0; for (let k = 2; k < 600; k++) { const b = B[Math.round(k * f)]; ab += A[k] * b; aa += A[k] * A[k]; bb += b * b; } return ab / Math.sqrt(aa * bb); };
      const A = spec(inp, sr * 3), B = spec(out[0], Math.round(sr * 3 / 0.8));
      let e = 0; for (const v of out[0]) e += v * v;
      return { ratio: out[0].length / inp.length, finite: out[0].every(Number.isFinite), rms: Math.sqrt(e / out[0].length), same: sim(A, B, 1), moved: sim(A, B, 0.8) };
    });
    assert(Math.abs(r.ratio - 1 / 0.8) < 0.01, 'length x1.25: ' + r.ratio); assert(r.finite && r.rms > 0.01, 'sound: rms ' + r.rms);
    assert(r.same > 0.9 && r.same > r.moved + 0.05, `pitch kept (spectrum match ${r.same.toFixed(3)}, as if slowed down ${r.moved.toFixed(3)})`);
    await w.evaluate(() => window.SME.setSpeed(1));
  });
  await t('save: an MP3 at 320 kbps with tags, a .dance the Workbook reads, and a project that opens again', async () => {
    await tab(w, 'save');
    assert(/The finished song/.test(await w.locator('#saveWhat').innerText()));
    const Zip = require(path.join(R, 'zipfile.js'));
    const saveAs = async (file, fn) => {
      const out = path.join(userData, file);
      await app.evaluate(({ dialog }, out) => { dialog.showSaveDialog = async (_w, o) => { global.smeSaveOpts = o; return { canceled: false, filePath: out }; }; }, out);
      await w.evaluate(fn);
      for (let i = 0; i < 300 && !fs.existsSync(out); i++) await w.waitForTimeout(100);
      await w.waitForTimeout(300);
      return fs.readFileSync(out);
    };
    const info = await w.evaluate(() => { const S = window.SME; return { n: S.map.beats.length, dur: S.song.duration, speed: S.speed, edit: JSON.stringify(S.edit), bpm: Counts.tempo(S.map).bpm }; });
    const mp3 = await saveAs('song.mp3', () => window.SME.saveMp3());
    assert.strictEqual(mp3.toString('latin1', 0, 3), 'ID3', 'ID3v2 tags');
    assert(/TBPM/.test(mp3.toString('latin1', 0, 400)) && /TIT2/.test(mp3.toString('latin1', 0, 400)), 'title and BPM tags');
    let at = 10 + ((mp3[6] & 0x7f) << 21 | (mp3[7] & 0x7f) << 14 | (mp3[8] & 0x7f) << 7 | (mp3[9] & 0x7f));
    assert.strictEqual(mp3[at], 0xff, 'an MP3 frame after the tags'); assert.strictEqual(mp3[at + 2] >> 4, 14, '320 kbps');
    assert(/LAME3\.100/.test(mp3.toString('latin1', at, at + 400)) && /Info/.test(mp3.toString('latin1', at, at + 200)), 'LAME Info tag (gapless)');
    const kbps = mp3.length * 8 / (info.dur / info.speed) / 1000; assert(kbps > 300 && kbps < 340, 'size fits 320 kbps: ' + kbps);
    const dance = Zip.unzip(await saveAs('song.dance', () => window.SME.saveDance()));
    const danceOpts = await app.evaluate(() => global.smeSaveOpts);
    assert.strictEqual(path.dirname(danceOpts.defaultPath), path.join(userData, 'SI Dance Files'), 'the .dance save starts in SI Dance Files: ' + danceOpts.defaultPath);
    assert(/\.dance$/.test(danceOpts.defaultPath));
    assert(dance['project.json'] && dance['media/audio.wav'], Object.keys(dance).join());
    const pj = JSON.parse(dance['project.json'].toString('utf8'));
    assert.strictEqual(pj.app, 'choreo-workbook'); assert.strictEqual(pj.format, 1); assert.strictEqual(pj.project.phrase, 8);
    assert(Math.abs(pj.project.bpm - info.bpm * info.speed) < 0.2, `BPM at the saved speed: ${pj.project.bpm}`);
    assert(pj.project.sections.length >= 1 && pj.project.sections[0].start === 1, JSON.stringify(pj.project.sections));
    assert.strictEqual(pj.project.peaks.length, 1600);
    assert.strictEqual(pj.si.beats.length, info.n); assert(Math.abs(pj.si.beats[1] - pj.si.beats[0] - 60 / pj.project.bpm) < 0.02, 'beats in the saved song\'s time');
    assert.strictEqual(dance['media/audio.wav'].toString('latin1', 0, 4), 'RIFF');
    assert.deepStrictEqual(pj.studio, { kind: 'teacher', from: 'si-music-editor' });
    // Audio Fixer and Mid Verb are on: every saved file says so, so the players don't add them again
    const SIP = require('./si-processed.js'), fxOn = await w.evaluate(() => ({ fixer: window.SME.fx.fixer.on, verb: window.SME.fx.verb.on }));
    if (fxOn.fixer || fxOn.verb) {
      const fromMp3 = SIP.fromBytes(new Uint8Array(mp3)), inDance = pj.project.audio.processed, fromWav = SIP.fromBytes(new Uint8Array(dance['media/audio.wav']));
      assert(inDance && inDance.by === 'si-music-editor' && !!inDance.fixer === fxOn.fixer && !!inDance.verb === fxOn.verb, JSON.stringify(inDance));
      assert(fromMp3 && !!fromMp3.fixer === fxOn.fixer && !!fromMp3.verb === fxOn.verb, 'MP3 note: ' + JSON.stringify(fromMp3));
      assert(fromWav && fromWav.fixer === inDance.fixer, 'WAV note: ' + JSON.stringify(fromWav));
      assert.strictEqual(mp3[at], 0xff, 'the music still starts right after the tags');
    }
    const again = JSON.parse(Zip.unzip(await saveAs('song2.dance', () => window.SME.saveDance()))['project.json'].toString('utf8'));
    assert(/^sme-/.test(pj.project.uid) && again.project.uid === pj.project.uid, 'saving the song again keeps its dance id');
    assert(again.project.updated >= pj.project.updated);
    assert(/Saved .*\.dance/.test(await w.locator('#saveInfo').innerText()));
    // slowed down: the .dance has the slowed audio, with its BPM and beat times to match
    await w.evaluate(() => window.SME.setSpeed(0.8));
    const slow = Zip.unzip(await saveAs('slow.dance', () => window.SME.saveDance())), sj = JSON.parse(slow['project.json'].toString('utf8'));
    const wav = slow['media/audio.wav'], wsr = wav.readUInt32LE(24), wch = wav.readUInt16LE(22), wdata = wav.indexOf('data') + 8, wlen = (wav.length - wdata) / (wch * 3) / wsr;
    assert(Math.abs(sj.project.bpm - info.bpm * 0.8) < 0.2, `BPM at 80%: ${sj.project.bpm}`);
    assert(Math.abs(wlen - info.dur / 0.8) < 0.1, `slowed audio: ${wlen} s, expected ${info.dur / 0.8}`);
    assert(Math.abs(sj.si.beats[1] - sj.si.beats[0] - 60 / sj.project.bpm) < 0.02, 'beats in the slowed song\'s time');
    assert(Math.abs(sj.si.beats[sj.si.beats.length - 1] - pj.si.beats[pj.si.beats.length - 1] / 0.8) < 0.02, 'last beat moved with the speed');
    await w.evaluate(() => window.SME.setSpeed(1));
    await shot(w, '17-save');
    const projFile = path.join(userData, 'song.simusic');
    const proj = JSON.parse((await saveAs('song.simusic', () => window.SME.saveProject())).toString('utf8'));
    assert.strictEqual(proj.app, 'si-music-editor'); assert.strictEqual(proj.kind, 'project'); assert.strictEqual(proj.song.path, song);
    // open it again after changing things: everything comes back from the project
    await w.evaluate(() => { const S = window.SME; S.edits.original(); S.setSpeed(1); });
    await w.evaluate(f => window.SME.open(f), projFile);
    const back = await w.evaluate(() => ({ edit: JSON.stringify(window.SME.edit), speed: window.SME.speed }));
    assert.strictEqual(back.edit, info.edit, 'the edit came back'); assert.strictEqual(back.speed, info.speed, 'the speed came back');
  });
  await t('send: save and open in the Choreography Workbook; email the picked files', async () => {
    await tab(w, 'save');
    await w.evaluate(() => { window.SME.fx.fixer.on = window.SME.fx.verb.on = false; });
    await w.selectOption('#danceAudio', 'mp3');
    await w.click('#sendWorkbook');
    await w.waitForFunction(() => /Sent to the Choreography Workbook/.test(document.getElementById('saveInfo').textContent), null, { timeout: 60000 });
    const opened = (await app.evaluate(() => global.smeOpened || [])).filter(u => u.startsWith('file:'));
    assert(opened.length && /\.dance$/.test(opened[0]) && fs.existsSync(opened[0].slice(5)), JSON.stringify(opened));
    assert.strictEqual(path.dirname(opened[0].slice(5)), path.join(userData, 'SI Dance Files'), 'sent to the Workbook from SI Dance Files');
    assert.strictEqual(fs.readFileSync(opened[0].slice(5)).readUInt32LE(0), 0x04034b50, 'a zip');
    await w.fill('#sendTo', 'not an address'); await w.click('#sendGo');
    assert(/doesn't look right/.test(await w.locator('#sendInfo').innerText()));
    await w.fill('#sendTo', 'teacher@example.com'); await w.fill('#sendMsg', 'Our recital music');
    await w.check('#sendKinds input[value="dance"]', { force: true });
    await w.click('#sendGo');
    await w.waitForFunction(() => /Drag the 3 files/.test(document.getElementById('sendInfo').textContent), null, { timeout: 60000 });
    const mail = (await app.evaluate(() => global.smeOpened)).filter(u => u.startsWith('mailto:')).pop();
    assert(mail.startsWith('mailto:teacher@example.com?subject=') && /Our%20recital%20music/.test(mail), mail);
    const sent = await w.evaluate(() => window.SME.lastSend.files.map(f => f.path));
    assert.deepStrictEqual(sent.map(p => p.split('.').pop()).sort(), ['dance', 'mp3', 'txt']);
    assert(sent.every(p => fs.existsSync(p)));
    await shot(w, '17b-send');
    await w.evaluate(() => { window.SME.fx.fixer.on = window.SME.fx.verb.on = true; });
  });
  await app.close();
  await t('reopening the song uses the saved mapping (no wait)', async () => {
    app = await launch(); w = await app.firstWindow(); w.on('pageerror', e => errors.push(e.message)); await w.waitForSelector('#drop'); await w.waitForFunction(() => window.SME && window.SME.open, null, { timeout: 20000 });
    t0 = Date.now();
    await w.evaluate(f => window.SME.open(f), song);
    await w.waitForFunction(() => window.SME.map && !document.getElementById('editor').hidden, null, { timeout: 30000 });
    assert(Date.now() - t0 < 4000, 'took ' + (Date.now() - t0) + ' ms');
    assert.strictEqual(await w.evaluate(() => JSON.stringify(window.SME.edit)), kept, 'the edit was kept');
    assert(/Rodeo In Space/.test(await w.locator('#findOut').innerText()), 'the found song was kept');
    assert.strictEqual(await w.locator('#fxPreset').inputValue(), 'youtube', 'the effect settings were kept');
    assert(await w.locator('.lyr-line').count() > 0, 'the lyrics were kept');
    await app.close();
  });
  await t('a song saved by the last version: worked on, it keeps its counts; untouched, it is mapped again and keeps its speed', async () => {
    app = await launch(); w = await app.firstWindow(); w.on('pageerror', e => errors.push(e.message)); await w.waitForSelector('#drop'); await w.waitForFunction(() => window.SME && window.SME.open, null, { timeout: 20000 });
    await w.evaluate(f => window.SME.open(f), song);
    const hash = await w.evaluate(() => window.SME.song.hash), orig = await w.evaluate(h => window.sme.cacheGet(h), hash);
    assert.strictEqual(orig.version, 4);
    const reopen = async worked => {
      const old = JSON.parse(JSON.stringify(orig)), d = old.detected;
      for (const k of ['beats', 'strength', 'isDown']) d[k] = d[k].slice(0, -4);   // an older map: four beats short
      old.map = JSON.parse(JSON.stringify(d)); if (worked) old.map.anchors = [d.anchors[0] + 1];
      Object.assign(old, { version: 3, speed: 0.9, sections: null, secAuto: 0, edit: { segs: [{ t0: 0, t1: 40 }], fadeOut: 0 } });
      old.edit.segs[0].t1 = await w.evaluate(() => window.SME.song.src.duration);
      await w.evaluate(([h, c]) => window.sme.cachePut(h, c), [hash, old]);
      await w.evaluate(f => window.SME.open(f), song);
      const now = await w.evaluate(() => ({ n: window.SME.srcMap.beats.length, anchors: window.SME.srcMap.anchors, speed: window.SME.speed, found: !!window.SME.found }));
      return { old, now };
    };
    let r = await reopen(true);
    assert.strictEqual(r.now.n, r.old.map.beats.length, 'the worked-on map was kept'); assert.deepStrictEqual(r.now.anchors, r.old.map.anchors); assert.strictEqual(r.now.speed, 0.9);
    r = await reopen(false);
    assert(r.now.n > r.old.map.beats.length, `mapped again: ${r.now.n} beats, was ${r.old.map.beats.length}`); assert.strictEqual(r.now.speed, 0.9); assert(r.now.found, 'the found song was kept');
    await w.evaluate(([h, c]) => window.sme.cachePut(h, c), [hash, orig]);
    await app.close();
  });

  await t('learning: the model downloads at start-up ("Updating the model"); a new song is learned as it opens, its words find the song and its timed lyrics', async () => {
    // a recording the app hasn't seen (one sample changed), with a file name that names no song
    const fresh = path.join(userData, 'learn-test.wav'), b = fs.readFileSync(song); b[b.length - 2] ^= 1; fs.writeFileSync(fresh, b);
    const env = { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1', SME_FAKE_NET: path.join(__dirname, 'fake-net.js'), SME_NO_SPLASH: '1', SME_NO_AUTO_UPDATE: '1', SME_FAKE_WHISPER: path.join(__dirname, 'whisper-fake-worker.mjs') };
    const a = await electron.launch({ args: [R, `--user-data-dir=${userData}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], env }), x = await a.firstWindow();
    x.on('pageerror', e => errors.push(e.message));
    await x.waitForFunction(() => window.SME && window.SME.open, null, { timeout: 20000 });
    await x.waitForFunction(() => /Updating the model|model is ready/.test(document.getElementById('txCardText').textContent), null, { timeout: 15000 });
    await shot(x, '20-updating-model');
    await x.waitForFunction(() => /model is ready/.test(document.getElementById('txCardText').textContent), null, { timeout: 20000 });
    assert((await x.evaluate(() => window.sme.txState())).installed);
    let chip = false; await x.exposeFunction('sawChip', () => { chip = true; });
    await x.evaluate(() => new MutationObserver(() => { const c = document.getElementById('chipLearn'); if (!c.hidden && /Learning the song/.test(c.textContent)) window.sawChip(); }).observe(document.getElementById('chipLearn'), { attributes: true, childList: true, characterData: true, subtree: true }));
    await x.evaluate(() => { window.steps = []; new MutationObserver(() => { const b = document.getElementById('busy'); const ti = document.getElementById('busyTitle').textContent, last = window.steps[window.steps.length - 1];
      const s = b.dataset.step === '3' && /Learning the song/.test(ti) ? 'learn' : b.dataset.step === '4' && /Identifying/.test(ti) ? 'identify' : b.dataset.step === '5' ? 'listen' : null;
      if (s && s !== last) window.steps.push(s);
      if (document.querySelector('#busyWords .fall')) window.fell = true; }).observe(document.getElementById('busy'), { attributes: true, subtree: true, childList: true, characterData: true }); });
    await x.evaluate(f => window.SME.open(f), fresh);
    await x.waitForFunction(() => window.fell, null, { timeout: 60000 }); await x.waitForTimeout(1200); await shot(x, '20b-learning-words');
    await x.waitForFunction(() => window.SME.found && window.SME.found.title === 'Hold On To The Sky', null, { timeout: 60000 });
    const order = await x.evaluate(() => window.steps);
    assert.deepStrictEqual(order.filter(q => ['learn', 'identify', 'listen'].includes(q)).slice(0, 3), ['learn', 'identify', 'listen'], 'learn, then identify, then listen: ' + order);
    assert(chip, 'the Learning the song chip showed');
    await x.waitForFunction(() => window.SME.lyrics && !window.SME.lyrics.transcribed && window.SME.lyrics.lines.length === 4, null, { timeout: 10000 });
    assert(/Found from the words/.test(await x.locator('#findInfo').innerText()));
    await tab(x, 'song'); await x.evaluate(() => document.querySelector('#lyrPanel').scrollIntoView()); await shot(x, '21-learned-and-found');
    // timed lyrics from LRCLIB need no learning, so nothing is offered
    assert(await x.locator('#lyrTx').isHidden());
    // removing the model frees the space; the panel offers to get it again for a song without lyrics
    await x.evaluate(() => window.SME.findLyrics({ artist: 'Nobody', title: 'No Such Song', seconds: 40 }));
    await x.waitForSelector('#txRemove', { timeout: 5000 }); await x.click('#txRemove');
    await x.waitForFunction(() => /Get the model/.test((document.getElementById('txGo') || {}).textContent || ''), null, { timeout: 5000 }).catch(async e => { throw new Error(e.message + ' | ' + await x.locator('#lyrTx').innerText()); });
    await a.close();
  });
  await t('updates: a newer build on GitHub is offered with Download (drafts and other tags are skipped); tooltips', async () => {
    const app2 = await launch(), w2 = await app2.firstWindow();
    await w2.waitForFunction(() => window.SME && window.SME.checkUpdates);
    await w2.evaluate(() => window.SME.checkUpdates(true));
    await w2.waitForSelector('#updCard:not([hidden])');
    const txt = await w2.locator('#updText').innerText();
    assert(/99\.1\.0 \(build 7\), a test build/.test(txt), txt);
    assert.strictEqual(await w2.locator('#updActs button').first().innerText(), 'Download');
    await shot(w2, '18-update');
    // tooltips: a styled tip after a short hover, with the key shown as keys
    await w2.click('#updClose'); await w2.hover('#btnOpen'); await w2.waitForSelector('.tip.in', { timeout: 3000 });
    const tipText = await w2.locator('.tip').innerText();
    assert(/Open a song/.test(tipText) && await w2.locator('.tip kbd').count() === 2, tipText);
    assert.strictEqual(await w2.locator('#btnOpen').getAttribute('title'), null, 'no system tooltip as well');
    await shot(w2, '19-tooltip');
    await app2.close();
  });
  await t('no page errors', () => assert.deepStrictEqual(errors, []));
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
