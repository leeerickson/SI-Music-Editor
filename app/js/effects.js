/* SI Music Editor: Audio Fixer and Mid Verb, the StreamingIdiot Broadcast plugins (SI-VST-Plugins) built as
 * WebAssembly modules and run in an AudioWorklet (js/si-module-worklet.js), the same modules the Recital Show Player
 * and SI Class Player use. Heard live while playing, and put into the saved song.
 *
 *  PRESETS, valuesOf, applyPreset, presetOf       every plugin setting (the modules describe their own parameters,
 *                                                 ranges and defaults) and the plugins' own presets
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

  // The plugins' own presets (SI-VST-Plugins UIAudioFixer.cpp / UIMidVerb.cpp), by parameter symbol. As in the
  // plugin, anything a preset doesn't list goes back to its default, and Input and Volume (output) are left alone.
  const FIXER_PRESETS = [
    // Lee's own settings (2026-12-18): what every new song starts with
    { id: 'orbital', name: 'OrbitalDebris Default', desc: 'the studio start sound', v: { sub_amt: 7, air_amt: 16, glue: 45, tone: 0, width: 127, clean: 3, smooth: 5, level: 0, lvl_tgt: 1, ceiling: -1 } },
    { id: 'podcast', name: 'Podcast Master', desc: 'clear voices, -16 LUFS', v: { glue: 60, tone: 5, width: 90, clean: 30, smooth: 40, level: 60, lvl_tgt: 1 } },
    { id: 'livestream', name: 'Livestream Mix', desc: 'music + talk, -14 LUFS', v: { glue: 55, width: 125, sub_amt: 20, air_amt: 15, level: 50, lvl_tgt: 0 } },
    { id: 'youtube', name: 'YouTube Loud', desc: 'punchy and bright', v: { glue: 75, sub_amt: 25, air_amt: 25, tone: 10, width: 115, level: 70, lvl_tgt: 0, ceiling: -1 } },
    { id: 'livevoice', name: 'Live Voice', desc: 'mic on air, -18 LUFS', v: { glue: 60, width: 70, clean: 50, smooth: 50, level: 60, lvl_tgt: 2 } },
    { id: 'gentle', name: 'Gentle Music Master', desc: 'light glue and air', v: { glue: 45, width: 110, air_amt: 10, ceiling: -1 } },
    { id: 'bass', name: 'Bass Boost', desc: 'deeper, fuller lows', v: { sub_amt: 45, glue: 55, tone: -15 } },
    { id: 'bright', name: 'Bright and Airy', desc: 'sparkle on top', v: { air_amt: 45, tone: 25, width: 120 } },
    { id: 'broadcast', name: 'Broadcast -23', desc: 'EBU R128 TV level', v: { glue: 55, level: 70, lvl_tgt: 3, ceiling: -1 } },
    { id: 'lofi', name: 'Lo-fi Warm', desc: 'dark, narrow, squeezed', v: { tone: -40, width: 60, glue: 65 } },
    { id: 'aisong', name: 'AI Song Polish', desc: 'Suno-style track, -14 LUFS', v: { glue: 50, tone: -8, smooth: 35, width: 105, level: 55, lvl_tgt: 0, ceiling: -1 } },
    { id: 'fresh', name: 'Start Fresh', desc: 'back to defaults', v: {} },
  ];
  const VERB_PRESETS = [
    { id: 'plate', name: 'Vocal Plate', desc: 'bright, keeps words clear', v: { mix: 22, length: 1.4, predelay: 30, lowcut: 300, highcut: 7000, width: 110 } },
    { id: 'small', name: 'Small Room', desc: 'podcasts and streams', v: { mix: 15, length: 0.6, predelay: 8, lowcut: 250, highcut: 5000, width: 90 } },
    { id: 'booth', name: 'Studio Booth', desc: 'just a touch of air', v: { mix: 10, length: 0.4, predelay: 5, lowcut: 350, highcut: 6000, width: 70 } },
    { id: 'hall', name: 'Warm Hall', desc: 'soft tail for singing', v: { mix: 28, length: 3.0, predelay: 45, lowcut: 200, highcut: 3500, width: 120 } },
    { id: 'cathedral', name: 'Big Cathedral', desc: 'long and wide', v: { mix: 35, length: 7.0, predelay: 70, lowcut: 150, highcut: 4500, width: 150 } },
    { id: 'drums', name: 'Drum Room', desc: 'short, punchy, no boom', v: { mix: 20, length: 0.8, predelay: 10, lowcut: 500, highcut: 8000, width: 100 } },
    { id: 'phone', name: 'Telephone Space', desc: 'narrow and lo-fi', v: { mix: 30, length: 1.2, predelay: 20, lowcut: 900, highcut: 2500, width: 60 } },
    { id: 'ambient', name: 'Ambient Pad', desc: 'long, dark music bed', v: { mix: 40, length: 9.0, predelay: 100, lowcut: 250, highcut: 3000, width: 140 } },
    { id: 'fresh', name: 'Start Fresh', desc: 'back to defaults', v: {} },
  ];
  const PRESETS = { fixer: FIXER_PRESETS, verb: VERB_PRESETS };
  const KEEP = { fixer: ['input', 'output'], verb: [] };

  // Settings per song: { fixer: { on, v }, verb: { on, v } }, v = the values the teacher changed from the
  // plugin's defaults (by parameter symbol); everything else is the plugin's own default.
  // a new song starts with both on: Lee's OrbitalDebris Default on the Audio Fixer and Studio Booth on the Mid Verb
  const START = { fixer: 'orbital', verb: 'booth' };
  const DEFAULTS = () => ({ fixer: { on: true, v: { ...FIXER_PRESETS.find(p => p.id === START.fixer).v } }, verb: { on: true, v: { ...VERB_PRESETS.find(p => p.id === START.verb).v } } });
  function tidy(fx) {
    const d = DEFAULTS(); fx = fx || {};
    const one = (k, x) => {
      x = x || {};
      // settings saved by 0.7-0.8 (simple 0-1 sliders) don't carry over: back to the plugin's defaults
      return { on: !!x.on, v: x.v && typeof x.v === 'object' ? { ...x.v } : {} };
    };
    return { fixer: one('fixer', fx.fixer || d.fixer), verb: one('verb', fx.verb || d.verb) };
  }
  const anyOn = fx => !!fx && (fx.fixer.on || fx.verb.on);
  /** Every setting of a module: its defaults with the teacher's changes on top. */
  const valuesOf = (mod, part) => {
    const out = {};
    for (const p of mod.params) if (!(p.flags & 4)) out[p.symbol] = p.symbol in (part.v || {}) ? part.v[p.symbol] : p.def;
    return out;
  };
  /** A preset as the plugin applies it: listed values, everything else back to default, Input and Volume kept. */
  function applyPreset(key, part, id) {
    const pr = PRESETS[key].find(p => p.id === id); if (!pr) return part;
    const v = { ...pr.v };
    for (const k of KEEP[key]) if (part.v && k in part.v) v[k] = part.v[k];
    return { ...part, on: true, v };
  }
  /** Which preset the settings match (ignoring Input and Volume), or ''. */
  function presetOf(key, mod, part) {
    const cur = valuesOf(mod, part);
    for (const pr of PRESETS[key]) {
      const want = valuesOf(mod, { v: pr.v });
      if (mod.params.every(p => (p.flags & 4) || KEEP[key].includes(p.symbol) || Math.abs(cur[p.symbol] - want[p.symbol]) < 1e-4)) return pr.id;
    }
    return '';
  }

  async function load(getBytes) {
    const out = {};
    for (const [key, m] of Object.entries(MODULES)) {
      const module = await WebAssembly.compile(await getBytes(m.file));
      const e = (await WebAssembly.instantiate(module, WASI)).exports;
      if (e._initialize) e._initialize();
      const str = p => { const b = new Uint8Array(e.memory.buffer); let s = ''; while (b[p]) s += String.fromCharCode(b[p++]); return s; };
      if (e.si_abi() !== 1) throw new Error(`${m.file}: unknown module interface ${e.si_abi()}`);
      const id = str(e.si_id()); if (id !== m.id) throw new Error(`${m.file} is ${id}, expected ${m.id}`);
      const sym = {}, params = [];
      for (let i = 0, n = e.si_param_count(); i < n; i++) {
        const p = { index: i, symbol: str(e.si_param_symbol(i)), name: str(e.si_param_name(i)), unit: str(e.si_param_unit(i)),
          min: e.si_param_min(i), max: e.si_param_max(i), def: e.si_param_def(i), flags: e.si_param_flags(i) };
        // the modules report in single precision: round the ranges back to what the plugin declares
        for (const k of ['min', 'max', 'def']) p[k] = Math.round(p[k] * 1e5) / 1e5;
        sym[p.symbol] = i; params.push(p);
      }
      out[key] = { module, sym, params, name: str(e.si_name()), version: str(e.si_version()) };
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
    const fixer = node(ctx, mods.fixer, valuesOf(mods.fixer, fx.fixer), !fx.fixer.on), verb = node(ctx, mods.verb, valuesOf(mods.verb, fx.verb), !fx.verb.on);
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
      fixer.port.postMessage({ set: params(mods.fixer, valuesOf(mods.fixer, cur.fixer)), bypass: compare || !cur.fixer.on });
      verb.port.postMessage({ set: params(mods.verb, valuesOf(mods.verb, cur.verb)), bypass: compare || !cur.verb.on });
      // the Audio Fixer has its own limiter; a safety limiter is only needed for Mid Verb on its own
      route(!compare && cur.verb.on && !cur.fixer.on);
    };
    route(fx.verb.on && !fx.fixer.on);
    const errors = [], meters = {};
    const listen = (n, mod) => { n.port.onmessage = ev => {
      const m = ev.data || {};
      if (m.error) errors.push(m.error);
      if (m.meters) for (const [i, v] of m.meters) meters[mod.params[i].symbol] = v;
    }; };
    listen(fixer, mods.fixer); listen(verb, mods.verb);
    return { input, output, apply, meters, compare: on => apply(cur, on), reset: () => { fixer.port.postMessage({ reset: true }); verb.port.postMessage({ reset: true }); }, errors };
  }

  /** The song at another speed, same key: Signalsmith Stretch (the same as live playback), offline. */
  // The stretcher's settings. Signalsmith's default is 120 ms blocks every 30 ms; shorter blocks every 15 ms keep the
  // drum hits sharper and the sound steadier when a song is slowed down (checked on a studio song at 60% and 80%:
  // the hits stay closer to the original's), for about 15% more work.
  const STRETCH_LIVE = { blockMs: 90, intervalMs: 15 }, STRETCH_SAVE = { blockMs: 90, intervalMs: 15 };
  async function stretchOffline(channels, sr, rate, url, config = STRETCH_SAVE) {
    const n = channels[0].length, out = Math.ceil(n / rate), pad = Math.round(0.25 * sr);
    const off = new OfflineAudioContext(2, out + pad, sr);
    await off.audioWorklet.addModule(url);
    const st = await SignalsmithStretch(off);
    await st.configure(config);
    const ch = channels.slice(0, 2).map(c => c.slice()); if (ch.length === 1) ch.push(ch[0].slice());
    await st.addBuffers(ch);
    st.connect(off.destination);
    // the stretcher runs a little behind: start it early by its latency, so the song starts at 0
    const lat = (await st.latency()) || 0;
    st.schedule({ active: true, input: 0, rate, output: 0 });
    const r = await off.startRendering();
    const skip = Math.max(0, Math.min(pad, Math.round(lat * sr)));
    return [r.getChannelData(0).slice(skip, skip + out), r.getChannelData(1).slice(skip, skip + out)];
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
    const tail = fx.verb.on ? Math.round(Math.min(valuesOf(mods.verb, fx.verb).length, 4) * sr) : 0, n = channels[0].length + tail;
    const off = new OfflineAudioContext(2, n, sr);
    await off.audioWorklet.addModule(url);
    const b = off.createBuffer(channels.length, channels[0].length, sr);
    channels.forEach((c, i) => b.copyToChannel(c, i));
    const s = off.createBufferSource(); s.buffer = b;
    const fixer = node(off, mods.fixer, valuesOf(mods.fixer, fx.fixer), !fx.fixer.on), verb = node(off, mods.verb, valuesOf(mods.verb, fx.verb), !fx.verb.on);
    s.connect(fixer); fixer.connect(verb); verb.connect(off.destination);
    s.start();
    const r = await off.startRendering();
    const out = limit([r.getChannelData(0), r.getChannelData(1)], sr, -0.1); // a last safety net: the Fixer's own limiter does the work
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

  return { STRETCH_LIVE, stretchOffline, limit, PRESETS, FIXER_PRESETS, VERB_PRESETS, DEFAULTS, tidy, anyOn, valuesOf, applyPreset, presetOf, load, chain, render };
}));
