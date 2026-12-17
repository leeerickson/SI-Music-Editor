/* SI Music Editor: Audio Fixer and Mid Verb, the StreamingIdiot Broadcast plugins (SI-VST-Plugins) built as
 * WebAssembly modules and run in an AudioWorklet (js/si-module-worklet.js), the same modules the Recital Show Player
 * and SI Class Player use. Heard live while playing, and put into the saved song.
 *
 *  PRESETS, DEFAULTS, fixerVals(f), verbVals(v)   the teacher's simple settings and what they mean to the modules
 *  load(getBytes)                                 compile both modules (getBytes(file) gives the .wasm bytes)
 *  chain(ctx, mods, fx)                           live chain: { input, output, apply(fx), reset() }
 *  render(mods, channels, sr, fx)                 the edited song through the effects, offline, as stereo channels
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Effects = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const MODULES = { fixer: { id: 'si.audiofixer', file: 'si-audio-fixer.wasm' }, verb: { id: 'si.midverb', file: 'si-mid-verb.wasm' } };
  const WASI = { wasi_snapshot_preview1: { fd_close: () => 0, fd_seek: () => 0, fd_write: () => 0, proc_exit: () => 0 } };
  const cl = (v, a, b, d) => { v = +v; return isFinite(v) ? Math.max(a, Math.min(b, v)) : d; };

  // Audio Fixer's simple controls (as in SI Class Player): weight, air, depth, glue, tone, width, clean, smooth, level
  const KEYS = ['weight', 'air', 'depth', 'glue', 'tone', 'width', 'clean', 'smooth', 'level'];
  const PRESETS = [
    { id: 'recital', name: 'All-round', desc: 'A bit of everything: fuller bass, a touch of air, even levels', v: [0.2, 0.25, 0.25, 0.5, 0, 1.1, 0.3, 0.2, 0.4] },
    { id: 'gentle', name: 'Gentle polish', desc: 'Light touch for music that already sounds good', v: [0.1, 0.15, 0.1, 0.3, 0, 1.05, 0.15, 0.1, 0.2] },
    { id: 'small', name: 'For phones and Bluetooth speakers', desc: 'Depth makes the bass heard on speakers that can\'t go low', v: [0, 0.2, 0.6, 0.55, 0.1, 1, 0.3, 0.25, 0.4] },
    { id: 'subs', name: 'For a system with a subwoofer', desc: 'Weight\'s sub octave for speakers that reach 40 Hz', v: [0.35, 0.25, 0.1, 0.5, 0, 1.15, 0.3, 0.2, 0.4] },
    { id: 'gym', name: 'Echoey room', desc: 'Less boom and sizzle to bounce around, narrower, cleaner', v: [0.1, 0.1, 0.25, 0.45, -0.15, 0.85, 0.5, 0.4, 0.4] },
    { id: 'hiphop', name: 'Hip hop / jazz funk', desc: 'Punchy, heavy bass and tight levels', v: [0.45, 0.3, 0.35, 0.65, 0, 1.1, 0.2, 0.2, 0.5] },
    { id: 'ballet', name: 'Ballet / lyrical', desc: 'Natural and open: little compression, wide', v: [0.1, 0.2, 0.1, 0.25, 0, 1.2, 0.2, 0.15, 0.3] },
    { id: 'tap', name: 'Tap / acro', desc: 'Keeps the taps crisp: light compression, more air', v: [0.1, 0.35, 0.15, 0.3, 0.1, 1, 0.2, 0.1, 0.3] },
    { id: 'old', name: 'Old or dull recordings', desc: 'Brings back the top and bottom of tired tracks', v: [0.25, 0.45, 0.3, 0.6, 0.25, 1.1, 0.45, 0.3, 0.6] }
  ];
  const presetVals = p => Object.fromEntries(KEYS.map((k, i) => [k, p.v[i]]));
  const DEFAULTS = () => ({ fixer: { on: false, preset: 'recital', ...presetVals(PRESETS[0]) }, verb: { on: false, mix: 0.12, length: 1.4 } });
  /** Fill in anything missing (older cache entries, hand edits). */
  function tidy(fx) {
    const d = DEFAULTS(); fx = fx || {};
    return { fixer: { ...d.fixer, ...(fx.fixer || {}) }, verb: { ...d.verb, ...(fx.verb || {}) } };
  }
  const anyOn = fx => !!fx && (fx.fixer.on || fx.verb.on);
  const presetOf = f => (PRESETS.find(p => KEYS.every(k => Math.abs((+f[k] || 0) - presetVals(p)[k]) < 0.006)) || {}).id || '';

  // Mapped as the Recital Show Player does (engine.js applyFx): Glue, Tone and Width scale the four bands; the
  // plugin's own limiter stays off because the app's limiter comes last.
  const BANDS = [{ thr: -24, ratio: 2.5, att: 30, rel: 300, w: 1 }, { thr: -22, ratio: 2.5, att: 15, rel: 200, w: 1 },
    { thr: -22, ratio: 2.5, att: 8, rel: 150, w: 1.15 }, { thr: -24, ratio: 2.5, att: 4, rel: 120, w: 1.3 }];
  function fixerVals(f) {
    const v = { input: 0, output: 0, limiter: 0, ceiling: 0,
      glue: cl(f.glue, 0, 1, 0.5) * 100, tone: cl(f.tone, -1, 1, 0) * 100, width: cl(f.width, 0, 2, 1) * 100,
      sub_amt: cl(f.weight, 0, 1, 0) * 100, sub_freq: 120, depth: cl(f.depth, 0, 1, 0) * 100,
      air_amt: cl(f.air, 0, 1, 0) * 100, air_freq: 5000, xover1: 120, xover2: 1000, xover3: 6000,
      clean: cl(f.clean, 0, 1, 0) * 100, smooth: cl(f.smooth, 0, 1, 0) * 100, level: cl(f.level, 0, 1, 0) * 100,
      lowcut: 80, hum: 0, gate_thr: -50, gate_rel: 150, deess: 6500, lvl_tgt: 1, lvl_spd: 3 };
    BANDS.forEach((b, i) => {
      const n = i + 1;
      Object.assign(v, { [`b${n}_thr`]: b.thr, [`b${n}_ratio`]: b.ratio, [`b${n}_att`]: b.att, [`b${n}_rel`]: b.rel, [`b${n}_gain`]: 0, [`b${n}_width`]: (i === 0 ? 1 : b.w) * 100 });
    });
    return v;
  }
  const verbVals = r => ({ mix: cl(r.mix, 0, 1, 0.15) * 100, length: cl(r.length, 0.3, 10, 1.6), predelay: 20, lowcut: 300, highcut: 5000, width: 100 });

  async function load(getBytes) {
    const out = {};
    for (const [key, m] of Object.entries(MODULES)) {
      const module = await WebAssembly.compile(await getBytes(m.file));
      const e = (await WebAssembly.instantiate(module, WASI)).exports;
      if (e._initialize) e._initialize();
      const str = p => { const b = new Uint8Array(e.memory.buffer); let s = ''; while (b[p]) s += String.fromCharCode(b[p++]); return s; };
      if (e.si_abi() !== 1) throw new Error(`${m.file}: unknown module interface ${e.si_abi()}`);
      const id = str(e.si_id()); if (id !== m.id) throw new Error(`${m.file} is ${id}, expected ${m.id}`);
      const sym = {};
      for (let i = 0, n = e.si_param_count(); i < n; i++) sym[str(e.si_param_symbol(i))] = i;
      out[key] = { module, sym, name: str(e.si_name()), version: str(e.si_version()) };
    }
    return out;
  }
  const params = (mod, vals) => Object.entries(vals).filter(([k]) => k in mod.sym).map(([k, v]) => [mod.sym[k], v]);

  const ready = new WeakMap();
  function addWorklet(ctx, url) {
    if (!ready.has(ctx)) ready.set(ctx, ctx.audioWorklet.addModule(url));
    return ready.get(ctx);
  }
  // A brick-wall-ish limiter at -1 dB: Weight, Air and the reverb add level.
  function limiter(ctx) {
    const l = ctx.createDynamicsCompressor();
    l.threshold.value = -1; l.knee.value = 0; l.ratio.value = 20; l.attack.value = 0.002; l.release.value = 0.25;
    return l;
  }
  function node(ctx, mod, vals, bypass) {
    return new AudioWorkletNode(ctx, 'si-module', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
      channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers',
      processorOptions: { module: mod.module, params: params(mod, vals), bypass } });
  }

  /** Live chain for playback: input -> Audio Fixer -> Mid Verb -> limiter (only while an effect is on) -> output. */
  async function chain(ctx, mods, fx, url) {
    await addWorklet(ctx, url);
    fx = tidy(fx);
    const input = ctx.createGain(), output = ctx.createGain(), lim = limiter(ctx);
    const fixer = node(ctx, mods.fixer, fixerVals(fx.fixer), !fx.fixer.on), verb = node(ctx, mods.verb, verbVals(fx.verb), !fx.verb.on);
    input.connect(fixer); fixer.connect(verb);
    let limOn = null;
    const route = on => {
      if (on === limOn) return; limOn = on;
      try { verb.disconnect(); } catch (_) {} try { lim.disconnect(); } catch (_) {}
      if (on) { verb.connect(lim); lim.connect(output); } else verb.connect(output);
    };
    let compare = false, cur = fx;
    const apply = (next, cmp = compare) => {
      cur = tidy(next); compare = cmp;
      fixer.port.postMessage({ set: params(mods.fixer, fixerVals(cur.fixer)), bypass: compare || !cur.fixer.on });
      verb.port.postMessage({ set: params(mods.verb, verbVals(cur.verb)), bypass: compare || !cur.verb.on });
      route(!compare && anyOn(cur));
    };
    route(anyOn(fx));
    const errors = [];
    for (const n of [fixer, verb]) n.port.onmessage = ev => { if (ev.data && ev.data.error) errors.push(ev.data.error); };
    return { input, output, apply, compare: on => apply(cur, on), reset: () => { fixer.port.postMessage({ reset: true }); verb.port.postMessage({ reset: true }); }, errors };
  }

  /** Look-ahead peak limiter for the saved song: nothing goes over -1 dB, gain comes down over 5 ms before a peak
   *  and recovers over 250 ms. Sound under the ceiling passes untouched. */
  function limit(chs, sr, ceilingDb = -1) {
    const n = chs[0].length, ceil = Math.pow(10, ceilingDb / 20), la = Math.max(1, Math.round(0.005 * sr));
    const need = new Float32Array(n);
    let over = false;
    for (let i = 0; i < n; i++) {
      let p = 0; for (const c of chs) { const a = Math.abs(c[i]); if (a > p) p = a; }
      need[i] = p > ceil ? ceil / p : 1; if (p > ceil) over = true;
    }
    if (!over) return chs;
    // m[i] = smallest need[i..i+la] (sliding minimum), then release towards 1, then a la-long average
    const m = new Float32Array(n), q = new Int32Array(n); let h = 0, tl = 0;
    for (let i = n - 1; i >= 0; i--) {
      while (tl > h && need[q[tl - 1]] >= need[i]) tl--;
      q[tl++] = i;
      while (q[h] > i + la) h++;
      m[i] = need[q[h]];
    }
    const rel = 1 - Math.exp(-1 / (0.25 * sr)), g = new Float32Array(n);
    let r = 1, sum = 0;
    const rr = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      r = Math.min(m[i], r + (1 - r) * rel); rr[i] = r;
      sum += r; if (i > la) sum -= rr[i - la - 1];
      g[i] = sum / Math.min(i + 1, la + 1);
    }
    for (const c of chs) for (let i = 0; i < n; i++) c[i] *= g[i];
    return chs;
  }

  /** The song through the effects, offline at its own rate. Adds the reverb's ring-out (up to its length) at the end. */
  async function render(mods, channels, sr, fx, url) {
    fx = tidy(fx);
    const tail = fx.verb.on ? Math.round(Math.min(fx.verb.length, 4) * sr) : 0, n = channels[0].length + tail;
    const off = new OfflineAudioContext(2, n, sr);
    await off.audioWorklet.addModule(url);
    const b = off.createBuffer(channels.length, channels[0].length, sr);
    channels.forEach((c, i) => b.copyToChannel(c, i));
    const s = off.createBufferSource(); s.buffer = b;
    const fixer = node(off, mods.fixer, fixerVals(fx.fixer), !fx.fixer.on), verb = node(off, mods.verb, verbVals(fx.verb), !fx.verb.on);
    s.connect(fixer); fixer.connect(verb); verb.connect(off.destination);
    s.start();
    const r = await off.startRendering();
    const out = limit([r.getChannelData(0), r.getChannelData(1)], sr);
    // trim the ring-out once it has died away (below -70 dB), with a short fade so it doesn't click
    if (tail) {
      let end = channels[0].length;
      for (let i = n - 1; i >= channels[0].length; i--) if (Math.abs(out[0][i]) > 3e-4 || Math.abs(out[1][i]) > 3e-4) { end = i + 1; break; }
      const fade = Math.min(Math.round(0.05 * sr), end - channels[0].length);
      for (const c of out) for (let i = 0; i < fade; i++) c[end - fade + i] *= 1 - (i + 1) / fade;
      return out.map(c => c.slice(0, end));
    }
    return out;
  }

  return { limit, KEYS, PRESETS, DEFAULTS, presetVals, presetOf, tidy, anyOn, fixerVals, verbVals, load, chain, render };
}));
