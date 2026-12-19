/* SI Music Editor: MP3 files from the song, with LAME 3.100 (app/modules/si-mp3.wasm, built by tools/mp3/build.sh).
 * The best LAME can do: 320 kbps constant bit rate, its slowest and most careful encoding (quality 0), joint stereo,
 * the song's own sample rate (44.1 or 48 kHz), an Info/LAME tag (exact length and gapless playback) and ID3v2 tags
 * (title, artist, BPM, key, comment).
 *
 *   encode(module, channels, sampleRate, { kbps, quality, tags, onProgress })  -> Uint8Array (the .mp3 file)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Mp3 = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  async function instance(module) {
    // LAME's own messages go nowhere: every WASI call is answered with "done"
    const imports = {};
    for (const im of WebAssembly.Module.imports(module)) (imports[im.module] = imports[im.module] || {})[im.name] = () => 0;
    return (await WebAssembly.instantiate(module, imports)).exports;
  }
  /** tags: { TIT2: title, TPE1: artist, TALB, TBPM, TKEY, COMM, TSSE } (ID3v2 frame ids) */
  async function encode(module, channels, sampleRate, opts = {}) {
    const e = await instance(module), nch = Math.min(2, channels.length), n = channels[0].length;
    if (e.mp3_open(sampleRate, nch, opts.kbps || 320, opts.quality ?? 0)) throw new Error("The MP3 encoder didn't start.");
    const tags = opts.tags || {};
    for (const [k, v] of Object.entries(tags)) {
      if (v == null || v === '') continue;
      // LAME writes Latin-1 text: letters outside it become '?'
      const s = `${k}=${String(v).normalize('NFC').replace(/[^\x20-\xff]/g, '?')}`.slice(0, 1000);
      const p = e.mp3_tag_buf(), mem = new Uint8Array(e.memory.buffer, p, 1024);
      for (let i = 0; i < s.length; i++) mem[i] = s.charCodeAt(i); mem[s.length] = 0;
      e.mp3_tag();
    }
    if (e.mp3_start() < 0) throw new Error("The MP3 encoder didn't accept the settings.");
    const parts = [], N = 1152 * 32;
    const take = bytes => { if (bytes < 0) throw new Error('MP3 encoding failed (' + bytes + ')'); if (bytes) parts.push(new Uint8Array(e.memory.buffer, e.mp3_out(), bytes).slice()); };
    for (let a = 0; a < n; a += N) {
      const m = Math.min(N, n - a), p = e.mp3_in(m) >> 2, f = new Float32Array(e.memory.buffer);
      f.set(channels[0].subarray(a, a + m), p);
      if (nch > 1) f.set(channels[1].subarray(a, a + m), p + m);
      take(e.mp3_encode(m));
      if (opts.onProgress && (a / N) % 16 === 0) await opts.onProgress(a / n);
    }
    take(e.mp3_flush());
    // the Info/LAME tag goes where its empty frame was written, just after the ID3v2 tag
    const tag = e.mp3_lametag(), tagFrame = tag > 0 ? new Uint8Array(e.memory.buffer, e.mp3_out(), tag).slice() : null;
    e.mp3_close();
    const total = parts.reduce((s, p) => s + p.length, 0), out = new Uint8Array(total);
    let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    if (tagFrame) {
      const at = id3Size(out);
      if (at + tagFrame.length <= out.length && out[at] === 0xff && (out[at + 1] & 0xe0) === 0xe0) out.set(tagFrame, at);
    }
    return out;
  }
  /** Bytes taken by an ID3v2 tag at the start of the file (0 if none). */
  function id3Size(b) {
    if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return 0;
    return 10 + ((b[6] & 0x7f) << 21 | (b[7] & 0x7f) << 14 | (b[8] & 0x7f) << 7 | (b[9] & 0x7f)) + (b[5] & 0x10 ? 10 : 0);
  }
  /** The highest value between samples (true peak), 4x oversampled with a windowed sinc, per sample position (both
   *  channels together). */
  const TAPS = 16, PH = 4;
  const KERNEL = (() => { const k = []; for (let ph = 1; ph < PH; ph++) { const row = new Float32Array(2 * TAPS); let sum = 0;
    for (let j = 0; j < 2 * TAPS; j++) { const x = j - TAPS + 1 - ph / PH, w = 0.5 + 0.5 * Math.cos(Math.PI * x / TAPS); row[j] = (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * w; sum += row[j]; }
    for (let j = 0; j < row.length; j++) row[j] /= sum; k.push(row); } return k; })();
  function truePeaks(channels, near = 0) {
    const n = channels[0].length, tp = new Float32Array(n);
    for (const d of channels) for (let i = 0; i < n; i++) {
      let m = Math.abs(d[i]);
      // only near the top is it worth working out (between-sample peaks rise at most a few dB over the samples)
      if (i >= TAPS - 1 && i + TAPS < n && (m >= near || Math.abs(d[i + 1]) >= near)) for (const row of KERNEL) { let v = 0; for (let j = 0; j < row.length; j++) v += row[j] * d[i - TAPS + 1 + j]; v = Math.abs(v); if (v > m) m = v; }
      if (m > tp[i]) tp[i] = m;
    }
    return tp;
  }
  /** A true-peak limiter for the MP3: nothing (between samples too) goes over ceilDb, so the song doesn't clip once
   *  it's decoded. Look-ahead 1.5 ms, gentle 80 ms release, both channels together. Returns new channels, and the
   *  most it turned down (dB). Music under the ceiling comes back sample for sample. */
  function truePeak(channels, sr, ceilDb = -1) {
    const ceil = Math.pow(10, ceilDb / 20), n = channels[0].length;
    let cur = channels.map(c => Float32Array.from(c)), most = 0;
    for (let pass = 0; pass < 3; pass++) {
      const tp = truePeaks(cur, ceil * 0.5);
      let over = false; for (let i = 0; i < n; i++) if (tp[i] > ceil * 1.0005) { over = true; break; }
      if (!over) break;
      const L = Math.max(1, Math.round(0.0015 * sr)), need = new Float32Array(n);
      for (let i = 0; i < n; i++) need[i] = tp[i] > ceil ? ceil / tp[i] * 0.999 : 1;
      // the lowest gain needed in the next L samples (a sliding minimum), then averaged over L: it ramps down before a peak
      const mn = new Float32Array(n), dq = new Int32Array(n); let h = 0, t = 0;
      for (let i = n - 1; i >= 0; i--) {
        while (t > h && need[dq[t - 1]] >= need[i]) t--; dq[t++] = i;
        while (dq[h] > i + L) h++;
        mn[i] = need[dq[h]];
      }
      const g = new Float32Array(n); let acc = 0;
      for (let i = 0; i < n; i++) { acc += mn[i]; if (i >= L) acc -= mn[i - L]; g[i] = Math.min(mn[i], acc / Math.min(i + 1, L)); }
      const rel = Math.exp(-1 / (0.08 * sr)); let env = 1;
      for (let i = 0; i < n; i++) { env = g[i] < env ? g[i] : 1 - (1 - env) * rel; if (env > 1) env = 1; g[i] = Math.min(g[i], env); if (1 - g[i] > most) most = 1 - g[i]; }
      cur = cur.map(c => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = c[i] * g[i]; return o; });
    }
    return { channels: cur, reducedDb: most > 0 ? +(20 * Math.log10(1 - most)).toFixed(2) : 0 };
  }
  /** The MP3 with a TXXX frame (UTF-8) added to its ID3v2 tag, e.g. SI_PROCESSED (see DANCE-FORMAT.md). LAME writes
   *  only Latin-1 text, so the frame is put in afterwards; a file without a tag gets an ID3v2.4 one. */
  function addTxxx(mp3, desc, text) {
    const u = s => new TextEncoder().encode(s), d = u(desc), t = u(text), body = 1 + d.length + 1 + t.length;
    const has = mp3.length >= 10 && mp3[0] === 0x49 && mp3[1] === 0x44 && mp3[2] === 0x33 && !(mp3[5] & 0x40), ver = has ? mp3[3] : 4;
    const ss = n => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127], be = n => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
    const frame = new Uint8Array(10 + body);
    frame.set([0x54, 0x58, 0x58, 0x58, ...(ver === 4 ? ss(body) : be(body)), 0, 0, 3]); frame.set(d, 11); frame.set(t, 12 + d.length);
    const oldSize = has ? id3Size(mp3) - 10 - (mp3[5] & 0x10 ? 10 : 0) : 0, rest = has ? mp3.subarray(10) : mp3;
    const out = new Uint8Array(10 + frame.length + rest.length);
    out.set(has ? mp3.subarray(0, 10) : [0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);
    out.set(ss(oldSize + frame.length), 6); out.set(frame, 10); out.set(rest, 10 + frame.length);
    return out;
  }
  return { encode, id3Size, addTxxx, truePeak, truePeaks };
}));
