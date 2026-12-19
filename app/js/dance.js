/* SI Music Editor: the .dance file's project.json, the way the Choreography Workbook writes it (app "choreo-workbook",
 * format 1: title, bpm, offset = where count 1 starts, phrase = counts per 8, sections by 8-count number, peaks), so the
 * Workbook and Recital Show Player open it as they are, plus an "si" block with what only this editor knows: every
 * beat, its count, the 8-counts, sections with times, the key and the lyrics, all in the finished song's time.
 *
 *   project(o) -> { app, format, exported, project, si }
 *   o = { map (the edited song's beat map), rate (speed), title, artist, audioName, duration (finished, seconds),
 *         channels (finished audio, for the waveform), runs ([{ name, label, a }] edited beats), lyrics ([{ t, text }]),
 *         key ({ name, short }), version, effects (text), source (song file name) }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./counts.js'));
  else root.Dance = factory(root.Counts);
}(typeof self !== 'undefined' ? self : this, function (Counts) {
  'use strict';
  /** The Workbook's own waveform: 1600 peaks, 0..1 (its songcore.js computePeaks). */
  function peaks(ch) {
    const d = ch[0], N = 1600, step = d.length / N, out = []; let max = 0;
    for (let i = 0; i < N; i++) { let m = 0; for (let j = Math.floor(i * step); j < Math.floor((i + 1) * step); j += 2) { const x = Math.abs(d[j]); if (x > m) m = x; } out.push(m); if (m > max) max = m; }
    return out.map(v => (max ? Math.round(v / max * 1000) / 1000 : 0));
  }
  const r3 = v => Math.round(v * 1000) / 1000, r4 = v => Math.round(v * 10000) / 10000;

  function project(o) {
    const map = o.map, rate = o.rate || 1, lay = Counts.layout(map), P = lay.P, B = map.beats.map(t => t / rate);
    const t = Counts.tempo(map), bpm = Math.round((t.bpm || 120) * rate * 10) / 10;
    // count 1 of the first 8-count (a pickup before it is counted 8-count 0, as the Workbook does)
    let first = 0; for (let i = 0; i < B.length; i++) if (lay.phrase[i] >= 0 && lay.count[i] === 1) { first = i; break; }
    const offset = B.length ? r3(B[first]) : 0;
    // sections by the 8-count they start in (1 = the first)
    const eightOf = i => { let k = i; while (k < B.length && lay.count[k] !== 1) k++; return k < B.length && lay.phrase[k] >= 0 ? lay.phrase[k] + 1 : 1; };
    const sections = [];
    for (const r of o.runs || []) {
      const start = Math.max(1, r.a <= first ? 1 : eightOf(r.a));
      if (sections.length && sections[sections.length - 1].start === start) continue;
      if (!sections.length && start !== 1) sections.push({ name: 'Intro', start: 1 });
      sections.push({ name: r.name, start });
    }
    if (!sections.length) sections.push({ name: 'Intro', start: 1 });
    const eights = []; for (let i = 0; i < B.length; i++) if (lay.count[i] === 1 && lay.phrase[i] >= 0) eights.push({ n: lay.phrase[i] + 1, t: r4(B[i]) });
    const lyrics = (o.lyrics || []).filter(l => l.text).map(l => { const t = l.t / rate, b = B.length ? Counts.nearestBeat({ beats: B }, t) : -1; return { t: r3(t), text: l.text, eight: b >= 0 && lay.phrase[b] >= 0 ? lay.phrase[b] + 1 : 0, count: b >= 0 ? lay.count[b] : 0 }; });
    const title = o.title || 'Song', duration = Math.round((o.duration || 0) * 100) / 100;
    return {
      app: 'choreo-workbook', format: 1, exported: new Date().toISOString(),
      project: {
        uid: o.uid || 'sme-' + Math.random().toString(36).slice(2, 10), updated: Date.now(), base: 0, title, style: '',
        bpm, offset, phrase: P, sections, notes: {}, dancers: [], formations: [], props: [], stage: null,
        peaks: o.channels ? peaks(o.channels) : null, audio: { name: o.audioName || title, duration, ...(o.processed ? { processed: o.processed } : {}) }, video: null,
      },
      si: {
        app: 'si-music-editor', version: o.version || '', source: o.source || '', artist: o.artist || '', title,
        meter: map.meter === 3 ? '3/4' : '4/4', countsPer: P, bpm, speed: rate, key: o.key ? o.key.name : '', keyShort: o.key ? o.key.short : '',
        beats: B.map(r4), counts: Array.from(lay.count), eights,
        sections: (o.runs || []).map((r, k, all) => ({ name: r.name, label: r.label, t0: r3(r.a === 0 ? 0 : B[r.a]), t1: r3(k + 1 < all.length ? B[all[k + 1].a] : duration) })),
        lyrics, effects: o.effects || '', duration,
      },
      // what kind of copy this is (DANCE-FORMAT.md): the full teacher's copy, made here
      studio: { kind: 'teacher', from: 'si-music-editor' },
    };
  }
  return { project, peaks };
}));
