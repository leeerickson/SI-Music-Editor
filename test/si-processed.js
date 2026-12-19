/* SI Studio: "sound already processed" (see DANCE-FORMAT.md, "Sound already processed").
 * The SI Music Editor notes when SI Audio Fixer or SI Mid Verb is already in the music it saves, so the players don't
 * add them a second time. The same file is kept in each app; change it in one, copy it to all (master copy: project
 * files studio-tools/unify/kit).
 *
 *   SIProcessed.normalize(x)    { fixer, verb, by } with fixer/verb a preset name or true, or null if neither is set
 *   SIProcessed.fromBytes(u8)   reads the note from the start of a music file: an MP3's ID3v2 TXXX "SI_PROCESSED"
 *                               frame, or a WAV's LIST/INFO ICMT "SI_PROCESSED=..." comment. null if there is none.
 *   SIProcessed.HEAD            how many bytes from the start of a file to pass (the note sits near the start)
 *   SIProcessed.describe(p)     "SI Audio Fixer and SI Mid Verb" (the effects in the note), for messages
 */
(function (root) {
  'use strict';
  const HEAD = 512 * 1024;
  function normalize(x) {
    if (!x || typeof x !== 'object') return null;
    const one = v => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : v === true ? true : false);
    const out = { fixer: one(x.fixer), verb: one(x.verb) };
    if (!out.fixer && !out.verb) return null;
    if (typeof x.by === 'string') out.by = x.by.slice(0, 60);
    return out;
  }
  function fromText(t) {
    if (!t) return null;
    const i = t.indexOf('{'); if (i < 0) return null;
    try { return normalize(JSON.parse(t.slice(i, t.lastIndexOf('}') + 1))); } catch (_) { return null; }
  }
  const dec = (enc, u8) => {
    try {
      if (enc === 1) { const le = !(u8[0] === 0xFE && u8[1] === 0xFF); return new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(u8).replace(/^\uFEFF/, ''); }
      if (enc === 2) return new TextDecoder('utf-16be').decode(u8);
      return new TextDecoder(enc === 3 ? 'utf-8' : 'latin1').decode(u8);
    } catch (_) { return ''; }
  };
  const syncsafe = (b, i) => ((b[i] & 127) << 21) | ((b[i + 1] & 127) << 14) | ((b[i + 2] & 127) << 7) | (b[i + 3] & 127);
  const be32 = (b, i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
  function fromId3(b) {
    const ver = b[3], end = Math.min(b.length, 10 + syncsafe(b, 6));
    if (ver < 3 || ver > 4) return null;
    let i = 10;
    if (b[5] & 0x40) i += ver === 4 ? syncsafe(b, 10) : be32(b, 10) + 4;
    while (i + 10 <= end) {
      const id = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
      if (!/^[A-Z0-9]{4}$/.test(id)) break;
      const size = ver === 4 ? syncsafe(b, i + 4) : be32(b, i + 4);
      const d = b.subarray(i + 10, Math.min(end, i + 10 + size)); i += 10 + size;
      if (id !== 'TXXX' || d.length < 2) continue;
      const enc = d[0], body = d.subarray(1), wide = enc === 1 || enc === 2;
      let z = -1; for (let k = 0; k < body.length; k += wide ? 2 : 1) if (body[k] === 0 && (!wide || body[k + 1] === 0)) { z = k; break; }
      if (z < 0) continue;
      if (dec(enc, body.subarray(0, z)).trim() !== 'SI_PROCESSED') continue;
      const p = fromText(dec(enc, body.subarray(z + (wide ? 2 : 1))));
      if (p) return p;
    }
    return null;
  }
  function fromWav(b) {
    const s4 = i => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]), le32 = i => b[i] + (b[i + 1] << 8) + (b[i + 2] << 16) + ((b[i + 3] << 24) >>> 0);
    let i = 12;
    while (i + 8 <= b.length) {
      const id = s4(i), size = le32(i + 4), body = i + 8;
      if (id === 'LIST' && s4(body) === 'INFO') {
        let j = body + 4;
        while (j + 8 <= Math.min(b.length, body + size)) {
          const sid = s4(j), ss = le32(j + 4);
          if (sid === 'ICMT') { const t = dec(0, b.subarray(j + 8, Math.min(b.length, j + 8 + ss))).replace(/\0+$/, ''); const k = t.indexOf('SI_PROCESSED='); if (k >= 0) { const p = fromText(t.slice(k + 13)); if (p) return p; } }
          j += 8 + ss + (ss & 1);
        }
      }
      if (id === 'data' && size > b.length) break;   // the note isn't after the music in the part we were given
      i = body + size + (size & 1);
    }
    return null;
  }
  function fromBytes(u8) {
    if (!u8 || u8.length < 12) return null;
    try {
      if (u8[0] === 0x49 && u8[1] === 0x44 && u8[2] === 0x33) return fromId3(u8);
      if (String.fromCharCode(u8[0], u8[1], u8[2], u8[3]) === 'RIFF' && String.fromCharCode(u8[8], u8[9], u8[10], u8[11]) === 'WAVE') return fromWav(u8);
    } catch (_) {}
    return null;
  }
  function describe(p) {
    if (!p) return '';
    return [p.fixer && 'SI Audio Fixer', p.verb && 'SI Mid Verb'].filter(Boolean).join(' and ');
  }
  const api = { normalize, fromBytes, describe, HEAD };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SIProcessed = api;
})(typeof window !== 'undefined' ? window : globalThis);
