/* SI Music Editor: lyrics on the counts. Timed lyrics (LRC, from LRCLIB) placed on the song's beats and 8-counts,
 * and carried through the teacher's edits (a cut line goes, a repeated line shows twice).
 *
 *  parse(lrc)                         [{ t, text }] from "[mm:ss.xx] words" lines (sorted; [offset:] applied)
 *  place(lines, srcMap, edit, shift)  where every line lands in the edited song: [{ t, text, line, beat, count, eight }]
 *  asText(placed)                     "8 #3, count 5   words" lines, for the counts sheet
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./counts.js'), require('./edit.js'));
  else root.Lyrics = factory(root.Counts, root.Edit);
}(typeof self !== 'undefined' ? self : this, function (Counts, Edit) {
  'use strict';
  const STAMP = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;

  function parse(lrc) {
    const out = []; let offset = 0;
    for (const raw of String(lrc || '').split(/\r?\n/)) {
      const off = raw.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]/i); if (off) { offset = +off[1] / 1000; continue; }
      const stamps = []; let m, end = 0;
      STAMP.lastIndex = 0;
      while ((m = STAMP.exec(raw)) && m.index === end) { stamps.push(+m[1] * 60 + parseFloat(m[2].replace(':', '.'))); end = STAMP.lastIndex; }
      if (!stamps.length) continue;
      const text = raw.slice(end).replace(/<\d+:\d+(?:\.\d+)?>/g, '').trim();
      for (const t of stamps) out.push({ t, text });
    }
    // LRC's offset: positive means the lyrics come earlier
    for (const l of out) l.t = Math.max(0, l.t - offset);
    return out.sort((a, b) => a.t - b.t);
  }

  /** Lines in the edited song. shift (seconds) moves every line, for a recording that starts earlier or later. */
  function place(lines, srcMap, edit, shift = 0, duration) {
    const d = Edit.deriveMap(srcMap, edit, duration), map = d.map, lay = Counts.layout(map), o = Edit.offsets(edit);
    const out = [];
    lines.forEach((l, line) => {
      const ts = l.t + shift;
      edit.segs.forEach((s, k) => {
        if (ts < s.t0 - 1e-6 || ts >= s.t1 - 1e-6) return;
        const t = o[k] + ts - s.t0;
        const beat = map.beats.length ? Counts.nearestBeat(map, t) : -1;
        out.push({ t, text: l.text, line, beat, count: beat >= 0 ? lay.count[beat] : 0, eight: beat >= 0 && lay.phrase[beat] >= 0 ? lay.phrase[beat] + 1 : 0 });
      });
    });
    return out.sort((a, b) => a.t - b.t);
  }

  const fmt = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
  function asText(placed) {
    return placed.filter(p => p.text).map(p => `${fmt(p.t).padStart(7)}  ${p.eight ? `8 #${p.eight}, count ${p.count}` : 'before the count'}`.padEnd(30) + p.text).join('\n');
  }

  return { parse, place, asText, fmt };
}));
