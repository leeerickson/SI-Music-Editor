/* SI Music Editor: reviewing and fixing a song's audio as it loads (the first step after it's opened).
 *
 *  fix(channels, sampleRate, { peak })  changes the channels in place and says what it did:
 *    - broken samples (NaN, infinite) become silence
 *    - a DC offset (the wave sitting above or below zero) is taken out
 *    - a silent or nearly silent channel is filled from the other one (a stereo file with one side missing)
 *    - stereo out of phase (one side upside down: it cancels on a mono speaker) is turned back by flipping the right side
 *    - bass out of phase between the sides (common in wide mixes and spaced-mic recordings) is centred (below about 150 Hz)
 *    - the loudest peak is set to `peak` (98% by default)
 *    - clipped spots (the recording hit the ceiling) are counted: they can't be undone, only reported
 *  Returns { gainDb, flipped, dc, filled, bad, clipped, corr, peakBefore, notes: [text] }.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AudioFix = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const db = g => 20 * Math.log10(g);

  function fix(chs, sr, { peak = 0.98 } = {}) {
    const n = chs.length ? chs[0].length : 0, out = { gainDb: 0, flipped: false, bassCentred: false, bassCorr: 1, dc: false, filled: '', bad: 0, clipped: 0, corr: 1, peakBefore: 0, notes: [] };
    if (!n) return out;
    // 1. broken samples
    for (const x of chs) for (let i = 0; i < n; i++) if (!Number.isFinite(x[i])) { x[i] = 0; out.bad++; }
    // clipped spots (looked for before anything changes the level): 3 or more samples in a row at the ceiling, once per 50 ms
    for (const x of chs) {
      let run = 0, last = -Infinity;
      for (let i = 0; i < n; i++) if (Math.abs(x[i]) >= 0.999) { if (++run === 3 && i - last > sr * 0.05) { out.clipped++; last = i; } } else run = 0;
    }
    // 2. DC offset (more than 0.2% of full scale)
    for (const x of chs) {
      let s = 0; for (let i = 0; i < n; i++) s += x[i];
      const m = s / n;
      if (Math.abs(m) > 0.002) { for (let i = 0; i < n; i++) x[i] -= m; out.dc = true; }
    }
    if (chs.length >= 2) {
      const L = chs[0], R = chs[1];
      let ll = 0, rr = 0, lr = 0;
      for (let i = 0; i < n; i++) { ll += L[i] * L[i]; rr += R[i] * R[i]; lr += L[i] * R[i]; }
      // 3. one side missing (40 dB quieter than the other)
      if (ll > 0 && rr < ll * 1e-4) { R.set(L); out.filled = 'right'; rr = ll; lr = ll; }
      else if (rr > 0 && ll < rr * 1e-4) { L.set(R); out.filled = 'left'; ll = rr; lr = rr; }
      out.corr = ll > 0 && rr > 0 ? lr / Math.sqrt(ll * rr) : 1;
      // 4. out of phase: the two sides mostly cancel each other
      if (out.corr < -0.5) { for (let i = 0; i < n; i++) R[i] = -R[i]; out.flipped = true; out.corr = -out.corr; }
      // 4b. the bass out of phase between the sides (it thins out or vanishes on one speaker): the bass (mostly below 150 Hz)
      // is centred (the side signal's lows taken out, filtered forward and back so nothing shifts in time)
      const a1 = Math.exp(-2 * Math.PI * 250 / sr), side = new Float32Array(n);
      let fl = 0, fr = 0, bll = 0, brr = 0, blr = 0;
      for (let i = 0; i < n; i++) { fl = a1 * fl + (1 - a1) * L[i]; fr = a1 * fr + (1 - a1) * R[i]; bll += fl * fl; brr += fr * fr; blr += fl * fr; }
      out.bassCorr = bll > 0 && brr > 0 ? blr / Math.sqrt(bll * brr) : 1;
      if (out.bassCorr < 0.2 && bll > 0 && brr > 0) {
        for (let i = 0; i < n; i++) side[i] = (L[i] - R[i]) / 2;
        for (let pass = 0; pass < 2; pass++) {   // two poles each way
          let y = 0; for (let i = 0; i < n; i++) side[i] = y = a1 * y + (1 - a1) * side[i];
          y = 0; for (let i = n - 1; i >= 0; i--) side[i] = y = a1 * y + (1 - a1) * side[i];
        }
        for (let i = 0; i < n; i++) { L[i] -= side[i]; R[i] += side[i]; }
        out.bassCentred = true;
      }
    }
    let pk = 0;
    for (const x of chs) for (let i = 0; i < n; i++) { const a = Math.abs(x[i]); if (a > pk) pk = a; }
    out.peakBefore = pk;
    // 5. the loudest peak to 98%
    if (pk > 1e-6) {
      const g = peak / pk;
      if (Math.abs(db(g)) >= 0.05) { for (const x of chs) for (let i = 0; i < n; i++) x[i] *= g; out.gainDb = Math.round(db(g) * 10) / 10; }
    }
    if (out.bad) out.notes.push(`${out.bad} broken sample${out.bad > 1 ? 's' : ''} silenced`);
    if (out.filled) out.notes.push(`the ${out.filled} side was silent, so it now plays the other side`);
    if (out.flipped) out.notes.push('the right side was out of phase (it would cancel on one speaker), so it was flipped');
    if (out.bassCentred) out.notes.push('the bass was out of phase between the sides (it thins out on one speaker), so the bass was centred');
    if (out.dc) out.notes.push('an offset (DC) was taken out');
    if (out.gainDb) out.notes.push(`${out.gainDb > 0 ? 'raised' : 'lowered'} ${Math.abs(out.gainDb).toFixed(1)} dB so the loudest peak is at ${Math.round(peak * 100)}%`);
    else out.notes.push(`the loudest peak was already at ${Math.round(peak * 100)}%`);
    if (out.clipped) out.notes.push(`${out.clipped} clipped spot${out.clipped > 1 ? 's' : ''} in the recording (distortion that can't be taken out)`);
    if (chs.length >= 2 && !out.flipped && out.corr < 0) out.notes.push('the stereo is very wide: it may sound thin on one speaker');
    return out;
  }
  return { fix };
}));
