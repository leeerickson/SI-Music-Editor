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
  return { encode, id3Size };
}));
