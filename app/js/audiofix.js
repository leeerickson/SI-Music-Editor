/* SI Music Editor: reviewing and fixing a song's audio as it loads (the first step after it's opened).
 *
 *  fix(channels, sampleRate, { peak })  changes the channels in place and says what it did:
 *    - broken samples (NaN, infinite) become silence
 *    - a DC offset (the wave sitting above or below zero) is taken out
 *    - a silent or nearly silent channel is filled from the other one (a stereo file with one side missing)
 *    - stereo out of phase (one side upside down: it cancels on a mono speaker) is turned back by flipping the right side
 *    - bass out of phase between the sides (common in wide mixes and spaced-mic recordings) is centred (below about 150 Hz)
 *    - the loudest peak is set to `peak` (98% by default)
 *    - clipped spots (the recording hit the ceiling) are counted, and the short ones rebuilt: the flat top gets the
 *      rounded one the wave was heading for (at most 3 dB higher)
 *    - clicks and pops (a few samples jumping far out of the wave, from a scratched record or a bad copy) are taken out
 *    - one side steadily quieter than the other (3 to 12 dB, the same music on both) is brought up to match
 *  Returns { gainDb, flipped, dc, filled, bad, clipped, rebuilt, clicks, balanced, corr, peakBefore, notes: [text] }.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AudioFix = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const db = g => 20 * Math.log10(g);

  /** Rebuilds short flat tops: a run of samples at the ceiling becomes a smooth arch that carries on the slope on each
   *  side of it. Runs longer than 2 ms are left alone (there's nothing left to go by). Returns how many were rebuilt. */
  function declip(x, sr) {
    const n = x.length, most = Math.round(sr * 0.002); let count = 0;
    for (let i = 2; i < n - 2; i++) {
      const s = Math.sign(x[i]), v = Math.abs(x[i]); if (v < 0.985) continue;
      let j = i; while (j + 1 < n && Math.sign(x[j + 1]) === s && Math.abs(Math.abs(x[j + 1]) - v) < 0.0015) j++;
      const len = j - i + 1;
      if (len >= 3 && len <= most && j + 2 < n) {
        // slopes going in and coming out, as rises towards the ceiling; a quarter of the run times the slope is the arch's height
        const a = Math.max(0, s * (x[i - 1] - x[i - 2])), b = Math.max(0, s * (x[j + 1] - x[j + 2])), h = Math.min(v * 0.41, (a + b) / 2 * (len + 1) / 4);
        if (h > 0.002) { for (let k = i; k <= j; k++) { const q = (k - i + 1) / (len + 1); x[k] += s * h * 4 * q * (1 - q); } count++; }
      }
      i = j;
    }
    return count;
  }
  /** Takes out clicks: 1 to 4 samples that jump far off the line between their neighbours, in music that is otherwise
   *  smooth there. A drum hit isn't one: the sound goes on after it. Returns how many were taken out. */
  function declick(x, sr) {
    const n = x.length, W = Math.max(24, Math.round(sr * 0.002)); let count = 0, env = 0;
    const rough = i => Math.abs(x[i] - (x[i - 1] + x[i + 1]) / 2);
    for (let i = 2; i < n - W - 8; i++) {
      const r = rough(i);
      if (r > 0.12 && r > 14 * (env + 1e-4)) {
        for (let len = 1; len <= 4; len++) {
          const p = x[i - 1], q = x[i + len]; let out = Infinity; for (let k = 0; k < len; k++) out = Math.min(out, Math.abs(x[i + k] - (p + (q - p) * (k + 1) / (len + 1))));
          if (out < 0.2) continue;
          // the music right after it is as smooth as it was before
          let after = 0; for (let k = i + len + 1; k < i + len + 1 + W; k++) after += rough(k); after /= W;
          if (after > 3 * (env + 1e-4) || Math.abs(q - p) > out * 0.35) continue;
          for (let k = 0; k < len; k++) x[i + k] = p + (q - p) * (k + 1) / (len + 1);
          count++; break;
        }
      }
      env += (rough(i) - env) / W;
    }
    return count;
  }

  function fix(chs, sr, { peak = 0.98 } = {}) {
    const n = chs.length ? chs[0].length : 0, out = { gainDb: 0, flipped: false, bassCentred: false, bassCorr: 1, dc: false, filled: '', bad: 0, clipped: 0, rebuilt: 0, clicks: 0, balanced: '', corr: 1, peakBefore: 0, notes: [] };
    if (!n) return out;
    // 1. broken samples
    for (const x of chs) for (let i = 0; i < n; i++) if (!Number.isFinite(x[i])) { x[i] = 0; out.bad++; }
    // clipped spots (looked for before anything changes the level): 3 or more samples in a row at the ceiling, once per 50 ms
    for (const x of chs) {
      let run = 0, last = -Infinity;
      for (let i = 0; i < n; i++) if (Math.abs(x[i]) >= 0.999) { if (++run === 3 && i - last > sr * 0.05) { out.clipped++; last = i; } } else run = 0;
    }
    for (const x of chs) { out.rebuilt += declip(x, sr); out.clicks += declick(x, sr); }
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
    // 4c. one side steadily quieter, with much the same music on both: brought up to match
    if (chs.length >= 2 && !out.filled && out.corr > 0.5) {
      const L = chs[0], R = chs[1], B = Math.round(sr * 2), ds = [];
      for (let a = 0; a + B <= n; a += B) { let l = 0, r = 0; for (let i = a; i < a + B; i++) { l += L[i] * L[i]; r += R[i] * R[i]; } if (l + r > B * 1e-5 && l > 0 && r > 0) ds.push(10 * Math.log10(l / r)); }
      ds.sort((p, q) => p - q);
      const at = q => ds[Math.floor((ds.length - 1) * q)], mid = ds.length >= 5 ? at(0.5) : 0;
      if (Math.abs(mid) >= 3 && Math.abs(mid) <= 12 && at(0.85) - at(0.15) < 3) {
        const x = mid > 0 ? R : L, g = Math.pow(10, Math.abs(mid) / 20); for (let i = 0; i < n; i++) x[i] *= g;
        out.balanced = mid > 0 ? 'right' : 'left'; out.balanceDb = Math.round(Math.abs(mid) * 10) / 10;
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
    if (out.clicks) out.notes.push(`${out.clicks} click${out.clicks > 1 ? 's' : ''} taken out`);
    if (out.rebuilt) out.notes.push(`${out.rebuilt} clipped peak${out.rebuilt > 1 ? 's' : ''} rebuilt`);
    if (out.balanced) out.notes.push(`the ${out.balanced} side was ${out.balanceDb} dB quieter, so it was brought up to match`);
    if (out.flipped) out.notes.push('the right side was out of phase (it would cancel on one speaker), so it was flipped');
    if (out.bassCentred) out.notes.push('the bass was out of phase between the sides (it thins out on one speaker), so the bass was centred');
    if (out.dc) out.notes.push('an offset (DC) was taken out');
    if (out.gainDb) out.notes.push(`${out.gainDb > 0 ? 'raised' : 'lowered'} ${Math.abs(out.gainDb).toFixed(1)} dB so the loudest peak is at ${Math.round(peak * 100)}%`);
    else out.notes.push(`the loudest peak was already at ${Math.round(peak * 100)}%`);
    if (out.clipped) out.notes.push(`${out.clipped} clipped spot${out.clipped > 1 ? 's' : ''} in the recording (some distortion may still be heard)`);
    if (chs.length >= 2 && !out.flipped && out.corr < 0) out.notes.push('the stereo is very wide: it may sound thin on one speaker');
    return out;
  }
  return { fix, declip, declick };
}));
