/* SI Music Editor: the title and artist written inside a music file, to help find the song.
 * ID3v2.2/2.3/2.4 (MP3, and WAV files carrying an "id3 " chunk) and ID3v1; MP4/M4A ("©nam", "©ART" atoms).
 *  read(buffer) -> { title, artist, album } (empty strings when the file has none) */
'use strict';

function text(b, enc) {
  if (enc === 1 || enc === 2) {   // UTF-16 with or without BOM
    let le = enc === 1, i = 0;
    if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) { le = true; i = 2; } else if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) { le = false; i = 2; }
    let s = ''; for (; i + 1 < b.length; i += 2) { const c = le ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1]; if (!c) break; s += String.fromCharCode(c); }
    return s.trim();
  }
  const z = b.indexOf(0), part = z >= 0 ? b.subarray(0, z) : b;
  return (enc === 3 ? part.toString('utf8') : part.toString('latin1')).trim();
}
const syncsafe = (b, o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];

function id3v2(b, at = 0) {
  if (b.length < at + 10 || b.toString('latin1', at, at + 3) !== 'ID3') return null;
  const ver = b[at + 3], size = syncsafe(b, at + 6), end = Math.min(b.length, at + 10 + size), out = {};
  const want = ver === 2 ? { TT2: 'title', TP1: 'artist', TAL: 'album' } : { TIT2: 'title', TPE1: 'artist', TALB: 'album' };
  let o = at + 10;
  if (ver >= 3 && (b[at + 5] & 0x40)) o += ver === 4 ? syncsafe(b, o) : b.readUInt32BE(o) + 4;   // extended header
  while (o + (ver === 2 ? 6 : 10) <= end) {
    const id = b.toString('latin1', o, o + (ver === 2 ? 3 : 4));
    if (!/^[A-Z0-9]{3,4}$/.test(id)) break;
    const len = ver === 2 ? (b[o + 3] << 16) | (b[o + 4] << 8) | b[o + 5] : ver === 4 ? syncsafe(b, o + 4) : b.readUInt32BE(o + 4);
    const d = o + (ver === 2 ? 6 : 10);
    if (len <= 0 || d + len > end) break;
    if (want[id]) out[want[id]] = text(b.subarray(d + 1, d + len), b[d]);
    o = d + len;
  }
  return out;
}
function id3v1(b) {
  if (b.length < 128 || b.toString('latin1', b.length - 128, b.length - 125) !== 'TAG') return null;
  const f = (o, n) => text(b.subarray(b.length - 128 + o, b.length - 128 + o + n), 0);
  return { title: f(3, 30), artist: f(33, 30), album: f(63, 30) };
}
/** MP4/M4A: moov > udta > meta > ilst > ©nam/©ART/©alb > data */
function mp4(b) {
  const want = { '\xa9nam': 'title', '\xa9ART': 'artist', '\xa9alb': 'album' }, out = {};
  const walk = (s, e, depth) => {
    for (let o = s; o + 8 <= e && depth < 8;) {
      let len = b.readUInt32BE(o); const type = b.toString('latin1', o + 4, o + 8);
      if (len === 0) len = e - o; if (len < 8 || o + len > e) return;
      if (['moov', 'udta', 'ilst'].includes(type)) walk(o + 8, o + len, depth + 1);
      else if (type === 'meta') walk(o + 12, o + len, depth + 1);
      else if (want[type] && b.toString('latin1', o + 12, o + 16) === 'data') out[want[type]] = b.toString('utf8', o + 24, o + len).trim();
      o += len;
    }
  };
  if (b.length > 12 && b.toString('latin1', 4, 8) === 'ftyp') walk(0, b.length, 0);
  return Object.keys(out).length ? out : null;
}
/** WAV: an "id3 " (or "ID3 ") chunk holds an ID3v2 tag */
function wav(b) {
  if (b.length < 12 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') return null;
  for (let o = 12; o + 8 <= b.length;) {
    const id = b.toString('latin1', o, o + 4), len = b.readUInt32LE(o + 4);
    if (/^id3 $/i.test(id)) return id3v2(b, o + 8);
    o += 8 + len + (len & 1);
  }
  return null;
}

function read(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let t = null;
  try { t = id3v2(b) || wav(b) || mp4(b) || id3v1(b); } catch (_) { t = null; }
  t = t || {};
  return { title: t.title || '', artist: t.artist || '', album: t.album || '' };
}

module.exports = { read };
