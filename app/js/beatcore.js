/* SI Music Editor: beat analysis core. Plain JS with no dependencies; runs in the analysis worker and in Node tests.
 *
 *  logMel(samples22050)            Beat This!'s input: 128 log-mel bands at 50 frames a second
 *  trackBeats(beatAct, opts)       a beat time for every beat (dynamic programming over the model's beat activation)
 *  findBars(beats, downAct, ...)   which beats are bar starts (the "1" of each bar), 4/4 or 3/4
 *  phraseStart(...)                which bar starts the first count of 8
 *  onsetEnvelope / refineToOnsets  classic onset strength, and nudging beats onto the real attack
 *  classicActivations(mel)         the backup when the model can't run: beat/downbeat activations from the spectrum
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BeatCore = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const SR = 22050, NFFT = 1024, HOP = 441, FPS = 50, NMELS = 128, FMIN = 30, FMAX = 11000;

  // ---------- FFT (radix 2, in place) ----------
  function makeFFT(n) {
    const levels = Math.log2(n) | 0;
    const rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b); rev[i] = r; }
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
    return function fft(re, im) {
      for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1, step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let j = i, k = 0; j < i + half; j++, k += step) {
            const l = j + half;
            const tre = re[l] * cos[k] + im[l] * sin[k];
            const tim = -re[l] * sin[k] + im[l] * cos[k];
            re[l] = re[j] - tre; im[l] = im[j] - tim; re[j] += tre; im[j] += tim;
          }
        }
      }
    };
  }

  // ---------- mel filterbank (torchaudio melscale_fbanks, Slaney scale, no norm) ----------
  function hzToMel(f) { const fsp = 200 / 3, minHz = 1000, minMel = minHz / fsp, step = Math.log(6.4) / 27; return f >= minHz ? minMel + Math.log(f / minHz) / step : f / fsp; }
  function melToHz(m) { const fsp = 200 / 3, minHz = 1000, minMel = minHz / fsp, step = Math.log(6.4) / 27; return m >= minMel ? minHz * Math.exp(step * (m - minMel)) : fsp * m; }
  let FB = null;
  function melBank() {
    if (FB) return FB;
    const nf = NFFT / 2 + 1, all = new Float64Array(nf);
    for (let i = 0; i < nf; i++) all[i] = (SR / 2) * i / (nf - 1);
    const m0 = hzToMel(FMIN), m1 = hzToMel(FMAX), pts = new Float64Array(NMELS + 2);
    for (let i = 0; i < NMELS + 2; i++) pts[i] = melToHz(m0 + (m1 - m0) * i / (NMELS + 1));
    // sparse rows: for each mel band, the first bin and the weights
    FB = [];
    for (let m = 0; m < NMELS; m++) {
      const lo = pts[m], c = pts[m + 1], hi = pts[m + 2];
      let first = -1; const w = [];
      for (let k = 0; k < nf; k++) {
        const down = (all[k] - lo) / (c - lo), up = (hi - all[k]) / (hi - c);
        const v = Math.max(0, Math.min(down, up));
        if (v > 0) { if (first < 0) first = k; w[k - first] = v; } else if (first >= 0) break;
      }
      FB.push({ first: Math.max(first, 0), w: Float64Array.from(w.map(x => x || 0)) });
    }
    return FB;
  }

  /** Beat This!'s LogMelSpect: centred STFT (reflect padding), periodic Hann, magnitude / sqrt(n_fft), log1p(1000 x).
   *  Returns { data: Float32Array(frames*128), frames }. onProgress(0..1) is optional. */
  function logMel(x, onProgress) {
    const n = x.length, pad = NFFT / 2;
    const frames = 1 + Math.floor(n / HOP);
    const win = new Float64Array(NFFT);
    for (let i = 0; i < NFFT; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / NFFT);
    const fft = makeFFT(NFFT), re = new Float64Array(NFFT), im = new Float64Array(NFFT), mag = new Float64Array(NFFT / 2 + 1);
    const fb = melBank(), out = new Float32Array(frames * NMELS), norm = 1 / Math.sqrt(NFFT);
    const at = i => { // reflect padding like torch.stft(center=True, pad_mode="reflect")
      if (i < 0) i = -i; if (i >= n) i = 2 * (n - 1) - i;
      return i < 0 || i >= n ? 0 : x[i];
    };
    for (let t = 0; t < frames; t++) {
      const s = t * HOP - pad;
      if (s >= 0 && s + NFFT <= n) for (let i = 0; i < NFFT; i++) { re[i] = x[s + i] * win[i]; im[i] = 0; }
      else for (let i = 0; i < NFFT; i++) { re[i] = at(s + i) * win[i]; im[i] = 0; }
      fft(re, im);
      for (let k = 0; k <= NFFT / 2; k++) mag[k] = Math.hypot(re[k], im[k]) * norm;
      const o = t * NMELS;
      for (let m = 0; m < NMELS; m++) {
        const { first, w } = fb[m]; let acc = 0;
        for (let j = 0; j < w.length; j++) acc += w[j] * mag[first + j];
        out[o + m] = Math.log1p(1000 * acc);
      }
      if (onProgress && (t & 511) === 0) onProgress(t / frames);
    }
    return { data: out, frames };
  }

  const sigmoid = v => 1 / (1 + Math.exp(-v));

  /** Beat This!'s long-song inference: 1500-frame chunks that overlap by 6 frames at each edge (the model's edge
   *  frames aren't trusted), earlier chunks win where they overlap, and the last chunk ends at the song's end.
   *  runChunk(Float32Array(1500*128)) -> Promise<{beat, down}> (logits, length 1500). Returns logits for every frame. */
  async function runChunked(mel, frames, runChunk, onProgress, CH = 1500, B = 6) {
    const starts = [];
    for (let s = -B; s < frames - B; s += CH - 2 * B) starts.push(s);
    if (frames > CH - 2 * B) starts[starts.length - 1] = frames - (CH - B);
    const beat = new Float32Array(frames).fill(-1000), down = new Float32Array(frames).fill(-1000);
    const chunks = [];
    for (let ci = 0; ci < starts.length; ci++) {
      const s = starts[ci], inp = new Float32Array(CH * NMELS);
      const a = Math.max(s, 0), e = Math.min(s + CH, frames);
      inp.set(mel.subarray(a * NMELS, e * NMELS), (a - s) * NMELS);
      const r = await runChunk(inp);
      chunks.push([s, r]);
      if (onProgress) onProgress((ci + 1) / starts.length);
    }
    for (let ci = chunks.length - 1; ci >= 0; ci--) { // keep_first: write in reverse so earlier chunks overwrite
      const [s, r] = chunks[ci];
      for (let i = B; i < CH - B; i++) { const f = s + i; if (f >= 0 && f < frames) { beat[f] = r.beat[i]; down[f] = r.down[i]; } }
    }
    return { beat, down };
  }

  // ---------- tempo ----------
  /** Beat period in frames from an activation: autocorrelation with a gentle preference for dance tempos (~115 BPM). */
  function estimatePeriod(act, fps = FPS, lo = 55, hi = 215, centre = 115, width = 0.9) {
    const n = act.length; let mean = 0; for (let i = 0; i < n; i++) mean += act[i]; mean /= n || 1;
    const minLag = Math.floor(60 * fps / hi), maxLag = Math.ceil(60 * fps / lo);
    let best = -Infinity, bestLag = Math.round(60 * fps / centre);
    const ac = new Float64Array(maxLag + 2);
    for (let lag = minLag; lag <= maxLag + 1; lag++) { let s = 0; for (let i = lag; i < n; i++) s += (act[i] - mean) * (act[i - lag] - mean); ac[lag] = s / (n - lag); }
    for (let lag = minLag; lag <= maxLag; lag++) {
      const bpm = 60 * fps / lag, w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / centre) / width, 2));
      const v = ac[lag] * w;
      if (v > best && ac[lag] >= ac[lag - 1] && ac[lag] >= ac[lag + 1]) { best = v; bestLag = lag; }
    }
    // parabolic refinement of the peak
    const a = ac[bestLag - 1], b = ac[bestLag], c = ac[bestLag + 1], d = a - 2 * b + c;
    return d < 0 ? bestLag + 0.5 * (a - c) / d : bestLag;
  }

  /** Peaks of an activation (prob > thr, local max within +-r frames), with sub-frame (parabolic) position. */
  function peaks(act, thr = 0.5, r = 3) {
    const out = [];
    for (let i = 0; i < act.length; i++) {
      const v = act[i]; if (v <= thr) continue;
      let ok = true; for (let j = Math.max(0, i - r); j <= Math.min(act.length - 1, i + r); j++) if (act[j] > v || (act[j] === v && j < i)) { ok = false; break; }
      if (!ok) continue;
      const a = act[i - 1] ?? v, c = act[i + 1] ?? v, d = a - 2 * v + c;
      out.push(d < 0 ? i + Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / d)) : i);
    }
    return out;
  }

  /** The beat period (frames) all through the song, from the clear beats' distances. Songs may change tempo outright
   *  (a recital medley, a slow middle part), so it isn't tied to one tempo for the whole song: every half second each
   *  possible tempo is judged by the beats within +-5 s (beats missed in between count a little, beats it can't explain
   *  count against it), and the best path through the song changes tempo only where the music keeps the new one. */
  function tempoCurve(pk, n, fps, { jump = 2.5, octave = 16, tie = 0.12 } = {}) {
    const STEP = Math.round(fps / 2), W = 5 * fps, T = Math.ceil(n / STEP), P = []; for (let p = fps * 60 / 220; p <= fps * 60 / 42; p *= 1.04) P.push(p);
    const K = P.length, iv = []; for (let i = 1; i < pk.length; i++) iv.push({ t: (pk[i] + pk[i - 1]) / 2, d: pk[i] - pk[i - 1] });
    const near = (d, p) => Math.exp(-0.5 * Math.pow(Math.log(d / p) / 0.04, 2));
    // what a change of tempo costs, in half seconds of full agreement: drifting is cheap, a new tempo dearer, and exactly
    // half or double time dearest (a breakdown with fewer drums is still danced at the song's own count)
    const cost = P.map((_, d) => { const o = Math.abs(d * Math.log(1.04) - Math.LN2) < 0.1; return d <= 2 ? d * tie : o ? octave : jump; });
    let sc = new Float64Array(K), a = 0, b = 0; const back = [], wins = [];
    for (let s = 0; s < T; s++) {
      const c = s * STEP; while (a < iv.length && iv[a].t < c - W) a++; while (b < iv.length && iv[b].t <= c + W) b++;
      wins.push([a, b]);
      const em = new Float64Array(K); let wt = 0;
      for (let q = a; q < b; q++) { const { t, d } = iv[q], w = (1 - Math.abs(t - c) / W * 0.7) * d; wt += w;   // by time covered, not by number
        for (let k = 0; k < K; k++) { const p = P[k]; em[k] += w * Math.max(near(d, p), 0.55 * near(d, 2 * p), 0.35 * near(d, 3 * p), d < 0.8 * p ? -0.4 : 0); } }
      const sure = Math.min(1, (b - a) / 6); if (wt > 0) for (let k = 0; k < K; k++) em[k] = em[k] / wt * sure;
      const ns = new Float64Array(K), bp = new Int16Array(K);
      for (let k = 0; k < K; k++) {
        let v = -Infinity, from = k;
        for (let q = 0; q < K; q++) { const x = sc[q] - cost[Math.abs(q - k)]; if (x > v) { v = x; from = q; } }
        ns[k] = v + em[k]; bp[k] = from;
      }
      back.push(bp); sc = ns;
    }
    let k = 0; for (let q = 1; q < K; q++) if (sc[q] > sc[k]) k = q;
    const path = new Int16Array(T); for (let s = T - 1; s >= 0; s--) { path[s] = k; k = back[s][k]; }
    // a stretch at half or double time that comes back to the tempo it left (a breakdown) keeps that tempo throughout
    const kept = new Uint8Array(T);
    for (let s = 1; s < T; s++) {
      const was = path[s - 1], d = k => Math.abs(Math.log(P[k] / P[was])); if (d(path[s]) < 0.15) continue;
      let e = s, oct = 0; while (e < T && e - s < 90 && d(path[e]) >= 0.15) { if (Math.abs(d(path[e]) - Math.LN2) < 0.12) oct++; e++; }
      if (e < T && d(path[e]) < 0.08 && oct >= 0.8 * (e - s)) { path.fill(was, s, e); kept.fill(1, s, e); }
    }
    const out = new Float64Array(n);
    for (let s = 0; s < T; s++) {
      const p0 = P[path[s]], v = []; for (let q = wins[s][0]; q < wins[s][1]; q++) if (Math.abs(Math.log(iv[q].d / p0)) < 0.09) v.push(iv[q].d);
      v.sort((x, y) => x - y); const p = kept[s] ? out[s * STEP - 1] : v.length >= 3 ? v[v.length >> 1] : p0;   // the few beats in a breakdown don't get a say
      for (let i = s * STEP; i < Math.min(n, (s + 1) * STEP); i++) out[i] = p;
    }
    return out;
  }
  /** Dynamic-programming beat tracker (Ellis 2007) over a 0..1 activation at `fps`, allowing slow tempo drift.
   *  Returns beat positions in frames (fractional). The beat period follows the detected peaks locally, so songs that
   *  speed up are followed. */
  function trackBeats(act, opts = {}) {
    const fps = opts.fps || FPS, n = act.length;
    if (!n) return [];
    const pk = peaks(act, opts.thr ?? 0.5);
    // period: median interval of confident peaks if there are enough, else autocorrelation
    let period;
    const ibis = []; for (let i = 1; i < pk.length; i++) ibis.push(pk[i] - pk[i - 1]);
    const acPeriod = estimatePeriod(act, fps);
    if (ibis.length >= 8) {
      const s = ibis.slice().sort((a, b) => a - b); period = s[s.length >> 1];
      if (Math.abs(period - acPeriod) / acPeriod < 0.08) period = (period + acPeriod) / 2;
    } else period = acPeriod;
    if (opts.period) period = opts.period;
    const local = (!opts.period && pk.length >= 12 && tempoCurve(pk, n, fps, opts.curve)) || new Float64Array(n).fill(period);
    const tight = opts.tightness ?? 40;   // loose enough to follow a free-time ballad; tempoCurve keeps steady songs steady
    const score = new Float64Array(n), back = new Int32Array(n).fill(-1);
    const obs = new Float64Array(n); for (let i = 0; i < n; i++) obs[i] = act[i] - 0.1; // a little cost for a beat in silence
    for (let i = 0; i < n; i++) {
      const p = local[i], lo = Math.max(0, Math.floor(i - 1.4 * p)), hi = Math.min(i - 1, Math.ceil(i - 0.7 * p));
      // a chain may only start in the first beat period; after that every beat follows one before it, so quiet
      // passages (a breakdown, a held note) are bridged at the current tempo instead of breaking the count
      let best = i < 1.4 * p ? 0 : -Infinity, bi = -1;
      for (let j = lo; j <= hi; j++) {
        const lr = Math.log((i - j) / p), v = score[j] - tight * lr * lr;
        if (v > best) { best = v; bi = j; }
      }
      score[i] = obs[i] + (best === -Infinity ? -1e9 : best); back[i] = bi;
    }
    // end at the best score in the last period
    let end = n - 1, bs = -Infinity;
    for (let i = Math.max(0, Math.floor(n - period * 1.2)); i < n; i++) if (score[i] > bs) { bs = score[i]; end = i; }
    const out = []; for (let i = end; i >= 0; i = back[i]) out.push(i);
    out.reverse();
    // sub-frame refinement on the activation
    return out.map(i => {
      const a = act[i - 1] ?? act[i], b = act[i], c = act[i + 1] ?? act[i], d = a - 2 * b + c;
      return d < 0 ? i + Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / d)) : i;
    });
  }

  /** Drops beats in the silent lead-in and tail (before the first and after the last real activity). */
  function trimSilence(beatsF, act, rms, period) {
    if (!beatsF.length) return beatsF;
    let first = 0; while (first < rms.length && rms[first] < 0.01) first++;
    let last = rms.length - 1; while (last > 0 && rms[last] < 0.01) last--;
    return beatsF.filter(b => b >= first - period * 0.25 && b <= last + period * 0.25);
  }

  /** Bars from beats and a downbeat activation. Viterbi over (meter, position in bar); a bar may restart early
   *  (a 2-beat bar in a pop song) at a cost. Returns { meter, isDown: Uint8Array, pos: Int8Array }. */
  function findBars(beatsF, downAct, opts = {}) {
    const n = beatsF.length, meters = opts.meters || [4, 3];
    const d = new Float64Array(n);
    for (let i = 0; i < n; i++) { const f = Math.round(beatsF[i]); let m = 0; for (let j = f - 2; j <= f + 2; j++) if (j >= 0 && j < downAct.length) m = Math.max(m, downAct[j]); d[i] = Math.min(0.995, Math.max(0.005, m)); }
    let best = null;
    for (const M of meters) {
      const restart = Math.log(opts.restartP ?? 0.002), stay = Math.log(1 - (opts.restartP ?? 0.002));
      let sc = new Float64Array(M).fill(0); const bp = [];
      for (let i = 0; i < n; i++) {
        const em = k => k === 0 ? Math.log(d[i]) : Math.log(1 - d[i]);
        const ns = new Float64Array(M), b = new Int8Array(M);
        if (i === 0) { for (let k = 0; k < M; k++) ns[k] = em(k); }
        else {
          for (let k = 0; k < M; k++) {
            const prev = (k + M - 1) % M; let v = sc[prev] + stay, from = prev;
            if (k === 0) for (let q = 0; q < M; q++) if (q !== prev && sc[q] + restart > v) { v = sc[q] + restart; from = q; }
            ns[k] = v + em(k); b[k] = from;
          }
        }
        bp.push(b); sc = ns;
      }
      let k = 0; for (let q = 1; q < M; q++) if (sc[q] > sc[k]) k = q;
      const total = sc[k] + (M === 4 ? Math.log(0.8) * 0 : Math.log(0.25) * Math.max(1, n / 64)); // prefer 4/4 unless 3/4 is clearly better
      const pos = new Int8Array(n);
      for (let i = n - 1; i >= 0; i--) { pos[i] = k; k = bp[i][k]; }
      if (!best || total > best.total) best = { meter: M, pos, total };
    }
    const isDown = new Uint8Array(n); for (let i = 0; i < n; i++) isDown[i] = best.pos[i] === 0 ? 1 : 0;
    return { meter: best.meter, isDown, pos: best.pos };
  }

  /** Index (into the bar starts) of the bar that begins the first count of 8. Dance phrases are 8 counts = two 4/4 bars,
   *  and big musical changes (energy, harmony) land on phrase starts, so the parity with the most change at its bar
   *  starts wins. feat(barIdx) returns a feature vector for a bar. */
  function phraseParity(barStarts, feat) {
    const nb = barStarts.length; if (nb < 4) return 0;
    const F = []; for (let b = 0; b < nb; b++) F.push(feat(b));
    const dist = (a, c) => { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - c[i]) ** 2; return Math.sqrt(s); };
    const avg = (b0, b1) => { const v = new Float64Array(F[0].length); let k = 0; for (let b = Math.max(0, b0); b < Math.min(nb, b1); b++, k++) for (let i = 0; i < v.length; i++) v[i] += F[b][i]; if (k) for (let i = 0; i < v.length; i++) v[i] /= k; return v; };
    const nov = [0, 0];
    for (let b = 2; b < nb - 1; b++) nov[b & 1] += dist(avg(b - 2, b), avg(b, b + 2));
    // the first bar with sound after a quiet start is a strong hint too
    return nov[1] > nov[0] * 1.08 ? 1 : 0;
  }

  /** Classic onset strength from the log-mel: positive spectral flux, smoothed, normalised to 0..1. */
  function onsetEnvelope(mel, frames) {
    const env = new Float64Array(frames);
    for (let t = 1; t < frames; t++) { let s = 0; const o = t * NMELS, p = o - NMELS; for (let m = 0; m < NMELS; m++) { const d = mel[o + m] - mel[p + m]; if (d > 0) s += d; } env[t] = s; }
    // subtract a local mean (adaptive threshold), clip, normalise
    const out = new Float64Array(frames), W = 8; let mx = 1e-9;
    for (let t = 0; t < frames; t++) { let s = 0, c = 0; for (let j = t - W; j <= t + W; j++) if (j >= 0 && j < frames) { s += env[j]; c++; } out[t] = Math.max(0, env[t] - s / c); if (out[t] > mx) mx = out[t]; }
    for (let t = 0; t < frames; t++) out[t] /= mx;
    return out;
  }

  /** Backup activations when the model can't run: beat = onset strength; downbeat = low-band onset plus harmonic change. */
  function classicActivations(mel, frames) {
    const beat = onsetEnvelope(mel, frames);
    const low = new Float64Array(frames); let mx = 1e-9;
    for (let t = 1; t < frames; t++) { let s = 0; for (let m = 0; m < 20; m++) { const d = mel[t * NMELS + m] - mel[(t - 1) * NMELS + m]; if (d > 0) s += d; } low[t] = s; if (s > mx) mx = s; }
    const down = new Float64Array(frames);
    for (let t = 0; t < frames; t++) down[t] = Math.min(1, 0.5 * low[t] / mx + 0.3 * beat[t]);
    const b = new Float64Array(frames); for (let t = 0; t < frames; t++) b[t] = Math.min(1, beat[t] * 1.6);
    return { beat: b, down };
  }

  /** Short-time energy-rise curve at 1.45 ms resolution (32 samples at 22050 Hz), for placing beats on the attack. */
  function attackCurve(x) {
    const H = 32, n = Math.floor(x.length / H), e = new Float64Array(n);
    for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < H; j++) { const v = x[i * H + j]; s += v * v; } e[i] = Math.log(1e-9 + s); }
    const rise = new Float64Array(n);
    for (let i = 4; i < n; i++) rise[i] = Math.max(0, e[i] - Math.max(e[i - 2], e[i - 3], e[i - 4]));
    return { rise, hopSec: H / SR };
  }

  /** Moves each beat (seconds) onto the strongest attack within +-win seconds, if there is a clear one; else leaves it.
   *  With `flags` (an array), flags[i] = 1 where a beat was placed on an attack. */
  function refineToOnsets(beats, curve, win = 0.015, flags) {
    const { rise, hopSec } = curve;
    return beats.map((t, k) => {
      if (flags) flags[k] = 0;
      const c = Math.round(t / hopSec), r = Math.round(win / hopSec);
      let bi = -1, bv = 0, sum = 0, cnt = 0;
      for (let i = Math.max(0, c - r); i <= Math.min(rise.length - 1, c + r); i++) { sum += rise[i]; cnt++; if (rise[i] > bv) { bv = rise[i]; bi = i; } }
      if (bi < 0 || bv < 1.0 || bv < 3 * (sum / Math.max(1, cnt))) return t;
      if (flags) flags[k] = 1;
      return bi * hopSec;
    });
  }

  /** Lines the beats up with the music's real attacks. The model can sit a steady 20-50 ms after the drum hits on
   *  some mixes, so for every beat the strongest attack within +-70 ms is found, and each beat moves by the median of
   *  those distances over the 17 beats around it (or of the whole song, where there are too few). A hi-hat or a fill only shifts one beat's own guess, never the
   *  median, so the beats stay evenly spaced. */
  function alignToAttacks(beats, curve, opts = {}) {
    const { rise, hopSec } = curve, win = opts.win ?? 0.07, R = opts.radius ?? 8, need = opts.need ?? 5;
    const r = Math.round(win / hopSec), offs = new Array(beats.length).fill(null);
    for (let k = 0; k < beats.length; k++) {
      const c = Math.round(beats[k] / hopSec); let bi = -1, bv = 0, sum = 0, cnt = 0;
      for (let i = Math.max(4, c - r); i <= Math.min(rise.length - 1, c + r); i++) { sum += rise[i]; cnt++; if (rise[i] > bv) { bv = rise[i]; bi = i; } }
      if (bi >= 0 && bv >= 3 && bv >= 4 * (sum / Math.max(1, cnt))) offs[k] = (bi - 1) * hopSec - beats[k]; // -1: the rise peaks a hop after it starts
    }
    // where a stretch has too few clear hits (a breakdown, a quiet verse), the song's own median is used: the
    // model's lag is much the same all through a song
    const all = offs.filter(v => v != null).sort((a, b) => a - b), global = all.length >= 8 ? all[all.length >> 1] : 0;
    const shift = new Array(beats.length).fill(global);
    for (let k = 0; k < beats.length; k++) {
      const v = []; for (let j = Math.max(0, k - R); j <= Math.min(beats.length - 1, k + R); j++) if (offs[j] != null) v.push(offs[j]);
      if (v.length < need) continue;
      v.sort((a, b) => a - b); shift[k] = v[v.length >> 1];
    }
    return { beats: beats.map((t, k) => t + shift[k]), shift };
  }

  /** The kick drum's attack curve: energy below ~150 Hz (two 2nd-order low-pass filters), in dB, every 0.73 ms. */
  function kickCurve(x, sr = SR) {
    const fc = 150, w = 2 * Math.PI * fc / sr, al = Math.sin(w) / (2 * 0.7071), c = Math.cos(w);
    const b0 = (1 - c) / 2, b1 = 1 - c, a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
    const y = Float32Array.from(x);
    for (let pass = 0; pass < 2; pass++) {
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < y.length; i++) { const xi = y[i], yi = (b0 * xi + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = xi; y2 = y1; y1 = yi; y[i] = yi; }
    }
    const H = 16, n = Math.floor(y.length / H), db = new Float32Array(n);
    // energy over a 4 ms window, hop 0.73 ms
    const W = 6;
    const e = new Float64Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < H; j++) s += y[i * H + j] ** 2; e[i] = s / H; }
    let acc = 0; for (let i = 0; i < n; i++) { acc += e[i]; if (i >= W) acc -= e[i - W]; db[i] = 10 * Math.log10(1e-12 + acc / Math.min(i + 1, W)); }
    let mx = -200; for (let i = 0; i < n; i++) if (db[i] > mx) mx = db[i];
    return { db, hopSec: H / sr, max: mx };
  }

  /** Puts beats on the kick drum: where a clear low-frequency attack (a rise of 9 dB or more from the quietest point in
   *  the 40 ms before it, and within 30 dB of the song's loudest bass) starts within +-win of a beat, the beat moves to
   *  where that rise starts. flags[i] = 1 for beats that moved. */
  function snapToKicks(beats, kc, win = 0.04, flags) {
    const { db, hopSec, max } = kc, back = Math.round(0.04 / hopSec), r = Math.round(win / hopSec);
    return beats.map((t, k) => {
      if (flags) flags[k] = 0;
      const c = Math.round(t / hopSec);
      let best = -1, bestRise = 0;
      for (let i = Math.max(back, c - r); i <= Math.min(db.length - 1, c + r); i++) {
        if (db[i] < max - 30) continue;
        let lo = Infinity; for (let j = i - back; j < i; j++) if (db[j] < lo) lo = db[j];
        const rise = db[i] - lo;
        // prefer the attack nearest the beat when two are about as strong
        const score = rise - Math.abs(i - c) * hopSec * 40;
        if (rise >= 9 && score > bestRise) { bestRise = score; best = i; }
      }
      if (best < 0) return t;
      // walk back to where the rise starts (half way up from the floor before it)
      let lo = Infinity; for (let j = best - back; j < best; j++) if (db[j] < lo) lo = db[j];
      const half = lo + (db[best] - lo) * 0.5;
      let i = best; while (i > best - back && db[i - 1] > half) i--;
      if (flags) flags[k] = 1;
      return i * hopSec;
    });
  }

  /** Evens out beats that have no attack of their own (a held chord, a rest in the drums): each is put where its
   *  neighbours (+-4 beats, those on attacks counting more) say it should be. A beat on an attack stays where it is. */
  function smoothBeats(beats, onAttack, R = 4, maxMove = Infinity) {
    const n = beats.length, out = beats.slice();
    for (let i = 0; i < n; i++) {
      let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (let k = Math.max(0, i - R); k <= Math.min(n - 1, i + R); k++) {
        // the beat itself counts too, so the first and last beats aren't thrown by extrapolating from one side
        const w = k === i ? 1 : onAttack[k] ? 1 : 0.3;
        sw += w; sx += w * k; sy += w * beats[k]; sxx += w * k * k; sxy += w * k * beats[k];
      }
      const den = sw * sxx - sx * sx; if (sw < 2 || Math.abs(den) < 1e-9) continue;
      const slope = (sw * sxy - sx * sy) / den, icpt = (sy - slope * sx) / sw, pred = icpt + slope * i;
      // jitter is taken out; a beat further off the line than maxMove is the music itself moving (a held note, a
      // free-time ballad), so it stays where the model heard it
      if (!onAttack[i] && Math.abs(pred - beats[i]) <= maxMove) out[i] = pred;
    }
    return out;
  }

  return { SR, NFFT, HOP, FPS, NMELS, logMel, sigmoid, runChunked, peaks, estimatePeriod, tempoCurve, trackBeats, trimSilence, findBars, phraseParity, onsetEnvelope, classicActivations, attackCurve, refineToOnsets, kickCurve, snapToKicks, alignToAttacks, smoothBeats, makeFFT };
}));
