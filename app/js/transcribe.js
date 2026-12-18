/* SI Music Editor: words written down from the singing (the "Large" transcriber, Whisper) made into lyric lines.
 *
 *  lines(chunks, duration)  [{ t, text }] from Whisper's timed pieces ({ text, timestamp: [start, end] }), without
 *                           what Whisper makes up over music with no singing ("♪", "[Music]", "Thank you for watching")
 *  chunkCount(seconds)      how many 30 s windows the transcriber listens to (for its progress)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Transcribe = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // Whisper's well-known inventions over instrumental music
  const MADE_UP = [
    /^(thank you|thanks) (so much )?(for watching|for listening)/i, /^please subscribe/i, /^subscribe/i,
    /^(subtitles|captions|transcription|translated) by/i, /^amara\.org/i, /^www\./i, /^you$/i, /^bye\.?$/i,
  ];
  const clean = s => String(s || '')
    .replace(/[♪♫♬♩🎵🎶]/gu, ' ')
    .replace(/[[(（【]\s*(music|instrumental|applause|laughs?|laughter|singing|inaudible|no audio|silence|upbeat music|dramatic music|soft music|outro|intro|bleep|cheering)[^\])）】]*[\])）】]/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  const words = s => s.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, '').trim();

  function lines(chunks, duration = Infinity) {
    const out = [];
    for (const c of Array.isArray(chunks) ? chunks : []) {
      const ts = c && c.timestamp || [];
      const t = +ts[0], end = ts[1] == null ? t + 5 : +ts[1];
      const text = clean(c && c.text);
      if (!isFinite(t) || t < 0 || t >= duration || !text) continue;
      if (!/[\p{L}\p{N}]/u.test(text) || MADE_UP.some(r => r.test(text))) continue;
      // the same words again and again in one long stretch: Whisper stuck in a loop
      const w = words(text).split(/\s+/);
      if (w.length >= 12 && new Set(w).size <= Math.ceil(w.length / 6)) continue;
      const prev = out[out.length - 1];
      // the windows overlap, so a line can come out twice: keep the first
      if (prev && words(prev.text) === words(text) && t - prev.t < 2) continue;
      out.push({ t: Math.round(t * 100) / 100, end: Math.round(Math.min(end, duration) * 100) / 100, text });
    }
    return out.sort((a, b) => a.t - b.t);
  }
  // transformers.js listens in 30 s windows that overlap by 5 s on each side: a new window every 20 s
  /** The same count as the pipeline: 30 s windows, a step of 20 s, the last one reaching the end. */
  const chunkCount = seconds => { const n = Math.ceil(seconds * 16000); let v = 0, k = 0; for (;;) { k++; if (v + 480000 >= n) return k; v += 320000; } };

  return { lines, chunkCount };
}));
