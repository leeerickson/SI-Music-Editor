/* SI Music Editor: lyrics on the counts. Timed lyrics (LRC, from LRCLIB) placed on the song's beats and 8-counts,
 * and carried through the teacher's edits (a cut line goes, a repeated line shows twice).
 *
 *  parse(lrc)                         [{ t, text }] from "[mm:ss.xx] words" lines (sorted; [offset:] applied)
 *  place(lines, srcMap, edit, shift)  where every line lands in the edited song: [{ t, text, line, beat, count, eight }]
 *  spans(lines, srcMap, edit, shift, duration)  every line as a span in the edited song, for the timeline:
 *                                     [{ t, end, text, line, cutEnd, cutStart }] (a line cut by an edit shows where)
 *  singingAt(lines, t, shift)        true while a line is being sung at song time t (for soft joins)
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

  /** Where a line ends in the song: its own end (transcribed lines have one), else the next line (at most 8 s). */
  const lineEnd = (lines, i, shift) => { const l = lines[i], nx = i + 1 < lines.length ? lines[i + 1].t : l.t + 6; return Math.min(l.end != null ? l.end : nx, nx, l.t + 8) + shift; };
  function spans(lines, srcMap, edit, shift = 0, duration) {
    const o = Edit.offsets(edit), out = [], END = 0.35;
    lines.forEach((l, line) => {
      if (!l.text) return;
      const a = l.t + shift, b = Math.max(a + 0.3, lineEnd(lines, line, shift));
      edit.segs.forEach((s, k) => {
        const ca = Math.max(a, s.t0), cb = Math.min(b, s.t1);
        if (cb - ca < 0.05) return;
        // a piece of a line: the start may have been cut away (a tail), or the end
        const cutStart = a < s.t0 - END && cb - ca > 0.05, cutEnd = b > s.t1 + END;
        if (a < s.t0 - 1e-6 && !cutStart) return;
        out.push({ t: o[k] + ca - s.t0, end: o[k] + cb - s.t0, text: l.text, line, cutStart, cutEnd });
      });
    });
    return out.sort((p, q) => p.t - q.t);
  }

  /** Is someone singing at song time t? A line runs from its start to its own end, or (for lyrics with start times
   *  only) for about as long as its words take to sing, and never past the next line. */
  function singingAt(lines, t, shift = 0) {
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]; if (!l.text) continue;
      const a = l.t + shift; if (a > t) break;
      const words = l.text.split(/\s+/).filter(Boolean).length;
      const b = l.end != null ? lineEnd(lines, i, shift) : Math.min(lineEnd(lines, i, shift), a + 0.6 + 0.42 * words);
      if (t > a + 0.05 && t < b - 0.05) return true;
    }
    return false;
  }

  const fmt = t => { t = Math.round(t * 10) / 10; return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`; };
  function asText(placed) {
    return placed.filter(p => p.text).map(p => `${fmt(p.t).padStart(7)}  ${p.eight ? `8 #${p.eight}, count ${p.count}` : 'before the count'}`.padEnd(30) + p.text).join('\n');
  }

  return { parse, place, spans, singingAt, asText, fmt };
}));
