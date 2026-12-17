/* SI Music Editor: song fingerprint for AcoustID. A plain JS port of Chromaprint 1.5.1's default algorithm (TEST2),
 * the fingerprint fpcalc makes, so "Find this song" needs no extra program. Chromaprint is (c) Lukas Lalinsky, MIT
 * licence (https://github.com/acoustid/chromaprint); the numbers below (classifiers, filter) are its own.
 * Checked against fpcalc 1.5.1 in test/unit-test.js.
 *
 *  raw(x)          x = mono samples at 11025 Hz (floats -1..1); returns the sub-fingerprints (Uint32 values)
 *  compress(raw)   the compressed, base64url text AcoustID's lookup takes
 *  fingerprint(x)  compress(raw(x))
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Chromaprint = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const SR = 11025, N = 4096, HOP = N - (N - Math.floor(N / 3)), MIN_FREQ = 28, MAX_FREQ = 3520;
  const COEF = [0.25, 0.75, 1.0, 0.75, 0.25];
  // [filter type, y, height, width, t0, t1, t2]
  const CLASSIFIERS = [
    [0, 4, 3, 15, 1.98215, 2.35817, 2.63523],
    [4, 4, 6, 15, -1.03809, -0.651211, -0.282167],
    [1, 0, 4, 16, -0.298702, 0.119262, 0.558497],
    [3, 8, 2, 12, -0.105439, 0.0153946, 0.135898],
    [3, 4, 4, 8, -0.142891, 0.0258736, 0.200632],
    [4, 0, 3, 5, -0.826319, -0.590612, -0.368214],
    [1, 2, 2, 9, -0.557409, -0.233035, 0.0534525],
    [2, 7, 3, 4, -0.0646826, 0.00620476, 0.0784847],
    [2, 6, 2, 16, -0.192387, -0.029699, 0.215855],
    [2, 1, 3, 2, -0.0397818, -0.00568076, 0.0292026],
    [5, 10, 1, 15, -0.53823, -0.369934, -0.190235],
    [3, 6, 2, 10, -0.124877, 0.0296483, 0.139239],
    [2, 1, 1, 14, -0.101475, 0.0225617, 0.231971],
    [3, 5, 6, 4, -0.0799915, -0.00729616, 0.063262],
    [1, 9, 2, 12, -0.272556, 0.019424, 0.302559],
    [3, 4, 2, 14, -0.164292, -0.0321188, 0.0846339]
  ];
  const MAX_W = 16, GRAY = [0, 1, 3, 2];

  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const h = size >> 1, a = -2 * Math.PI / size;
      for (let k = 0; k < h; k++) {
        const c = Math.cos(a * k), s = Math.sin(a * k);
        for (let i = k; i < n; i += size) {
          const l = i + h, tr = re[l] * c - im[l] * s, ti = re[l] * s + im[l] * c;
          re[l] = re[i] - tr; im[l] = im[i] - ti; re[i] += tr; im[i] += ti;
        }
      }
    }
  }

  // Which of the 12 notes each FFT bin belongs to (Chromaprint's Chroma::PrepareNotes, no interpolation).
  const round = v => v >= 0 ? Math.floor(v + 0.5) : Math.ceil(v - 0.5);
  const MIN_I = Math.max(1, round(N * MIN_FREQ / SR)), MAX_I = Math.min(N / 2, round(N * MAX_FREQ / SR));
  const NOTE = new Int8Array(N);
  for (let i = MIN_I; i < MAX_I; i++) {
    const oct = Math.log(i * SR / N / (440 / 16)) / Math.log(2);
    NOTE[i] = Math.floor(12 * (oct - Math.floor(oct)));
  }
  const WIN = new Float64Array(N);
  for (let i = 0; i < N; i++) WIN[i] = (0.54 - 0.46 * Math.cos(i * 2 * Math.PI / (N - 1))) / 32767;

  // Samples as fpcalc sees them: 16-bit integers.
  function toInt16(x) {
    const y = new Int16Array(x.length);
    for (let i = 0; i < x.length; i++) { const v = Math.round(x[i] * 32768); y[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v; }
    return y;
  }

  function raw(x) {
    const s = x instanceof Int16Array ? x : toInt16(x);
    const re = new Float64Array(N), im = new Float64Array(N);
    const chroma = [];
    for (let at = 0; at + N <= s.length; at += HOP) {
      for (let i = 0; i < N; i++) { re[i] = s[at + i] * WIN[i]; im[i] = 0; }
      fft(re, im);
      const f = new Float64Array(12);
      for (let i = MIN_I; i < MAX_I; i++) f[NOTE[i]] += re[i] * re[i] + im[i] * im[i];
      chroma.push(f);
    }
    // 5-tap filter over time, then each row scaled to length 1 (rows under 0.01 become silence).
    const img = [];
    for (let t = COEF.length - 1; t < chroma.length; t++) {
      const r = new Float64Array(12);
      for (let j = 0; j < COEF.length; j++) { const c = chroma[t - COEF.length + 1 + j]; for (let b = 0; b < 12; b++) r[b] += c[b] * COEF[j]; }
      let n2 = 0; for (let b = 0; b < 12; b++) n2 += r[b] * r[b];
      const norm = n2 > 0 ? Math.sqrt(n2) : 0;
      if (norm < 0.01) r.fill(0); else for (let b = 0; b < 12; b++) r[b] /= norm;
      img.push(r);
    }
    // Integral image: I[t][b] = sum of rows < t, columns < b.
    const T = img.length, I = new Float64Array((T + 1) * 13);
    for (let t = 0; t < T; t++) for (let b = 0; b < 12; b++)
      I[(t + 1) * 13 + b + 1] = img[t][b] + I[t * 13 + b + 1] + I[(t + 1) * 13 + b] - I[t * 13 + b];
    const area = (x1, y1, x2, y2) => I[x2 * 13 + y2] - I[x1 * 13 + y2] - I[x2 * 13 + y1] + I[x1 * 13 + y1];
    const cmp = (a, b) => Math.log((1 + a) / (1 + b));
    function apply(type, x, y, h, w) {
      switch (type) {
        case 0: return cmp(area(x, y, x + w, y + h), 0);
        case 1: { const h2 = h >> 1; return cmp(area(x, y + h2, x + w, y + h), area(x, y, x + w, y + h2)); }
        case 2: { const w2 = w >> 1; return cmp(area(x + w2, y, x + w, y + h), area(x, y, x + w2, y + h)); }
        case 3: {
          const w2 = w >> 1, h2 = h >> 1;
          return cmp(area(x, y + h2, x + w2, y + h) + area(x + w2, y, x + w, y + h2),
            area(x, y, x + w2, y + h2) + area(x + w2, y + h2, x + w, y + h));
        }
        case 4: { const h3 = Math.floor(h / 3); return cmp(area(x, y + h3, x + w, y + 2 * h3), area(x, y, x + w, y + h3) + area(x, y + 2 * h3, x + w, y + h)); }
        case 5: { const w3 = Math.floor(w / 3); return cmp(area(x + w3, y, x + 2 * w3, y + h), area(x, y, x + w3, y + h) + area(x + 2 * w3, y, x + w, y + h)); }
      }
      return 0;
    }
    const out = new Uint32Array(Math.max(0, T - MAX_W + 1));
    for (let x = 0; x < out.length; x++) {
      let bits = 0;
      for (const [type, y, h, w, t0, t1, t2] of CLASSIFIERS) {
        const v = apply(type, x, y, h, w);
        const q = v < t1 ? (v < t0 ? 0 : 1) : (v < t2 ? 2 : 3);
        bits = ((bits << 2) | GRAY[q]) >>> 0;
      }
      out[x] = bits;
    }
    return out;
  }

  function pack(vals, bitsEach) {
    const out = new Uint8Array(Math.floor((vals.length * bitsEach + 7) / 8));
    let pos = 0;
    for (const v of vals) {
      for (let b = 0; b < bitsEach; b++, pos++) if ((v >> b) & 1) out[pos >> 3] |= 1 << (pos & 7);
    }
    return out;
  }

  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  function base64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
      s += B64[a >> 2] + B64[((a & 3) << 4) | ((b || 0) >> 4)];
      if (i + 1 < bytes.length) s += B64[((b & 15) << 2) | ((c || 0) >> 6)];
      if (i + 2 < bytes.length) s += B64[c & 63];
    }
    return s;
  }

  function compress(fp, algorithm = 1) {
    const normal = [], exceptional = [];
    for (let i = 0; i < fp.length; i++) {
      let x = (i ? (fp[i] ^ fp[i - 1]) : fp[i]) >>> 0, bit = 1, last = 0;
      while (x !== 0) {
        if (x & 1) {
          const v = bit - last;
          if (v >= 7) { normal.push(7); exceptional.push(v - 7); } else normal.push(v);
          last = bit;
        }
        x >>>= 1; bit++;
      }
      normal.push(0);
    }
    const n = fp.length, a = pack(normal, 3), e = pack(exceptional, 5);
    const bytes = new Uint8Array(4 + a.length + e.length);
    bytes.set([algorithm & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255]);
    bytes.set(a, 4); bytes.set(e, 4 + a.length);
    return base64(bytes);
  }

  return { SR, raw, compress, fingerprint: x => compress(raw(x)), toInt16 };
}));
