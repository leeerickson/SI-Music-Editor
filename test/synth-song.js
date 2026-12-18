/* A made-up pop song with a known form, for the section tests: chords, bass, drums, a melody and lyrics that
 * change with the section the way real songs do (the chorus is louder and comes back with the same words, the verse
 * comes back with new words, the bridge happens once). Returns { ch: [Float32Array], sr, map, form, lyrics, labelOfEight }.
 */
'use strict';

const NOTE = { C: 0, 'C#': 1, D: 2, Eb: 3, E: 4, F: 5, 'F#': 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };
const chordNotes = name => {
  const m = name.match(/^([A-G][b#]?)(m?)$/); const r = NOTE[m[1]];
  return [r, r + (m[2] ? 3 : 4), r + 7];
};
const hz = midi => 440 * Math.pow(2, (midi - 69) / 12);

/** form: [[label, eights, { chords (one per 4 beats, cycled), loud, drums, lead, words }], ...] */
const POP = [
  ['Intro', 2, { chords: ['Am', 'F', 'C', 'G'], loud: 0.35, drums: 0, pad: 'soft' }],
  ['Verse', 4, { chords: ['Am', 'Am', 'F', 'F', 'C', 'C', 'G', 'G'], loud: 0.55, drums: 1, lead: [69, 72, 71, 69, 67, 69], words: 'v1' }],
  ['Pre-chorus', 2, { chords: ['Dm', 'Em', 'F', 'G'], loud: 0.65, drums: 2, lead: [74, 72, 74, 76], words: 'pre' }],
  ['Chorus', 4, { chords: ['C', 'G', 'Am', 'F'], loud: 0.9, drums: 3, lead: [76, 79, 76, 74, 72, 74], bright: 1, words: 'ch' }],
  ['Verse', 4, { chords: ['Am', 'Am', 'F', 'F', 'C', 'C', 'G', 'G'], loud: 0.55, drums: 1, lead: [69, 72, 71, 69, 67, 69], words: 'v2' }],
  ['Pre-chorus', 2, { chords: ['Dm', 'Em', 'F', 'G'], loud: 0.65, drums: 2, lead: [74, 72, 74, 76], words: 'pre' }],
  ['Chorus', 4, { chords: ['C', 'G', 'Am', 'F'], loud: 0.9, drums: 3, lead: [76, 79, 76, 74, 72, 74], bright: 1, words: 'ch' }],
  ['Bridge', 4, { chords: ['Bb', 'Bb', 'C', 'C', 'Dm', 'Dm', 'Eb', 'Eb'], loud: 0.6, drums: 4, pad: 'organ', lead: [70, 72, 74, 75], words: 'br' }],
  ['Chorus', 4, { chords: ['C', 'G', 'Am', 'F'], loud: 0.9, drums: 3, lead: [76, 79, 76, 74, 72, 74], bright: 1, words: 'ch' }],
  ['Chorus', 4, { chords: ['C', 'G', 'Am', 'F'], loud: 0.9, drums: 3, lead: [76, 79, 76, 74, 72, 74], bright: 1, words: 'ch' }],
  ['Outro', 2, { chords: ['Am', 'F', 'C', 'G'], loud: 0.3, drums: 0, pad: 'soft' }],
];
/** Another common form: no pre-chorus, the intro is the chorus's music, a guitar solo over the verse chords, the
 *  last chorus twice (in G major). */
const ROCK = [
  ['Intro', 2, { chords: ['G', 'D', 'Em', 'C'], loud: 0.6, drums: 3 }],
  ['Verse', 4, { chords: ['Em', 'Em', 'C', 'C', 'G', 'G', 'D', 'D'], loud: 0.5, drums: 1, lead: [64, 67, 66, 64, 62], words: 'v1' }],
  ['Chorus', 4, { chords: ['G', 'D', 'Em', 'C'], loud: 0.9, drums: 3, lead: [71, 74, 71, 69, 67], bright: 1, words: 'ch' }],
  ['Verse', 4, { chords: ['Em', 'Em', 'C', 'C', 'G', 'G', 'D', 'D'], loud: 0.5, drums: 1, lead: [64, 67, 66, 64, 62], words: 'v2' }],
  ['Chorus', 4, { chords: ['G', 'D', 'Em', 'C'], loud: 0.9, drums: 3, lead: [71, 74, 71, 69, 67], bright: 1, words: 'ch' }],
  ['Instrumental', 4, { chords: ['Em', 'Em', 'C', 'C', 'G', 'G', 'D', 'D'], loud: 0.8, drums: 3, lead: [76, 79, 81, 83, 81, 79, 76], bright: 1 }],
  ['Chorus', 4, { chords: ['G', 'D', 'Em', 'C'], loud: 0.9, drums: 3, lead: [71, 74, 71, 69, 67], bright: 1, words: 'ch' }],
  ['Chorus', 4, { chords: ['G', 'D', 'Em', 'C'], loud: 0.9, drums: 3, lead: [71, 74, 71, 69, 67], bright: 1, words: 'ch' }],
  ['Outro', 2, { chords: ['G', 'D', 'Em', 'C'], loud: 0.45, drums: 0, pad: 'soft' }],
];
const WORDS = {
  v1: ['Woke up early on a Monday', 'Coffee cold and the sky was grey', 'Walked the long way to the station', 'Counting cars along the way',
    'Every window had a story', 'Every story had a name', 'I kept walking past the corner', 'Nothing ever stays the same'],
  v2: ['Saturday came round so slowly', 'Bought a ticket for the train', 'Found a seat beside the window', 'Watched the city in the rain',
    'Someone left a paper folded', 'Someone wrote a line for me', 'Read it twice and then I knew it', 'Where I really want to be'],
  pre: ['And I know, I know', 'It is time to go', 'Hold on, hold on', 'Here it comes now'],
  ch: ['We are dancing in the light', 'Spinning round the room tonight', 'Every step and every beat', 'Moving with our dancing feet',
    'We are dancing in the light', 'Spinning round the room tonight', 'Never stop and never sleep', 'This is ours, this one to keep'],
  br: ['When the music fades away', 'Will you still be here to stay', 'Close your eyes and count to eight', 'Open up, it is not too late'],
};

function make(form = POP, { bpm = 120, sr = 22050, seed = 7 } = {}) {
  const per = 60 / bpm, lead = 0.25;   // a quarter second of silence before the first beat
  const totalEights = form.reduce((s, f) => s + f[1], 0), beatsN = totalEights * 8;
  const n = Math.ceil((lead + beatsN * per + 1.5) * sr), x = new Float32Array(n);
  let rnd = seed; const rand = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648;
  const add = (t0, dur, fn) => { const a = Math.max(0, Math.round(t0 * sr)), b = Math.min(n, Math.round((t0 + dur) * sr)); for (let i = a; i < b; i++) x[i] += fn((i - a) / sr, i); };
  const beats = [], labelOfEight = [], lyrics = [];
  let b = 0;
  for (const [label, eights, o] of form) {
    const words = o.words ? WORDS[o.words] : null; let w = 0;
    for (let e = 0; e < eights; e++) {
      labelOfEight.push(label);
      for (let k = 0; k < 8; k++, b++) {
        const t = lead + b * per; beats.push(t);
        const chord = chordNotes(o.chords[Math.floor((e * 8 + k) / 4) % o.chords.length]);
        // pad / chords: a sustained chord per beat (organ in the bridge has odd harmonics)
        for (const nt of chord) {
          const f = hz(48 + nt), amp = 0.05 * o.loud;
          add(t, per, (s) => {
            const env = Math.min(1, s * 40) * Math.min(1, (per - s) * 40);
            if (o.pad === 'organ') return amp * env * (Math.sin(2 * Math.PI * f * s) + 0.5 * Math.sin(6 * Math.PI * f * s) + 0.3 * Math.sin(10 * Math.PI * f * s));
            const h = o.bright ? 5 : 2; let v = 0; for (let q = 1; q <= h; q++) v += Math.sin(2 * Math.PI * f * q * s) / q;
            return amp * env * v * (o.pad === 'soft' ? 0.8 : 1);
          });
        }
        // bass on every beat (from the verse on)
        if (o.drums) { const f = hz(36 + chord[0]); add(t, per * 0.9, s => 0.18 * o.loud * Math.exp(-s * 3) * Math.sin(2 * Math.PI * f * s)); }
        // drums
        if (o.drums) {
          const half = o.drums === 4;
          if (k % (half ? 4 : 2) === 0) add(t, 0.25, s => 0.6 * o.loud * Math.exp(-s * 25) * Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-s * 30)) * s));
          if (o.drums >= 2 && k % 2 === 1 && !half) add(t, 0.18, s => 0.25 * o.loud * Math.exp(-s * 18) * (rand() * 2 - 1));
          if (half && k % 4 === 2) add(t, 0.25, s => 0.3 * o.loud * Math.exp(-s * 12) * (rand() * 2 - 1));
          for (const off of o.drums >= 3 ? [0, 0.25, 0.5, 0.75] : [0, 0.5]) add(t + off * per, 0.05, s => 0.07 * o.loud * Math.exp(-s * 80) * (rand() * 2 - 1) * (o.drums >= 3 ? 1.4 : 1));
          if (o.drums === 3 && e % 2 === 0 && k === 0) add(t, 1.2, s => 0.12 * Math.exp(-s * 3) * (rand() * 2 - 1));
        }
        // lead: a note every beat from the section's tune
        if (o.lead && k < 7) {
          const f = hz(o.lead[(e * 8 + k) % o.lead.length]);
          add(t, per * 0.95, s => 0.09 * o.loud * Math.min(1, s * 30) * Math.exp(-s * 1.2) * (Math.sin(2 * Math.PI * f * s) + (o.bright ? 0.4 * Math.sin(4 * Math.PI * f * s) : 0)));
        }
      }
      // two sung lines per 8-count, on counts 1 and 5
      if (words) for (const k of [0, 4]) { lyrics.push({ t: +(lead + (b - 8 + k) * per).toFixed(2), text: words[w % words.length] }); w++; }
    }
  }
  const map = { beats, strength: beats.map(() => 1), isDown: beats.map((_, i) => i % 4 === 0), meter: 4, anchors: [0] };
  return { ch: [x], sr, map, form, lyrics, labelOfEight, duration: n / sr };
}

module.exports = { make, POP, ROCK };
