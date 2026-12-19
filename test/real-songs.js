/* SI Music Editor: run real songs through the whole analysis (beats, counts, key, sections, chords) and print a
 * summary, to tune the app on a teacher's own music. The songs are not part of the repository.
 *   node test/real-songs.js <folder or files...> [--out dir]
 * Needs ffmpeg on the PATH (to decode) and the beat model (node build/get-model.js). */
'use strict';
const path = require('path'), fs = require('fs'), { execFileSync } = require('child_process');
const R = path.join(__dirname, '..');
const { analyse } = require(path.join(R, 'analyser.js'));
const Counts = require(path.join(R, 'app/js/counts.js')), Keys = require(path.join(R, 'app/js/keys.js'));
const Sections = require(path.join(R, 'app/js/sections.js')), Theory = require(path.join(R, 'app/js/theory.js'));

const args = process.argv.slice(2), oi = args.indexOf('--out'), out = oi >= 0 ? args.splice(oi, 2)[1] : null;
const files = args.flatMap(a => fs.statSync(a).isDirectory() ? fs.readdirSync(a).sort().map(f => path.join(a, f)) : [a]).filter(f => /\.(mp3|m4a|wav|flac|mp4|aac|ogg)$/i.test(f));
const decode = (f, sr, ch) => { const b = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vn', '-ac', String(ch), '-ar', String(sr), '-f', 'f32le', '-'], { maxBuffer: 1 << 30 }); return new Float32Array(b.buffer, b.byteOffset, b.length / 4); };
const fmt = t => { t = Math.round(t * 10) / 10; return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`; };

(async () => {
  if (out) fs.mkdirSync(out, { recursive: true });
  for (const f of files) {
    let mono, st; const t0 = Date.now();
    try { mono = decode(f, 22050, 1); st = decode(f, 44100, 2); } catch (e) { console.log(`\n== ${path.basename(f)}: couldn't be decoded (${String(e.message).split('\n')[0]})`); continue; }
    const n = st.length / 2;
    const L = new Float32Array(n), Rr = new Float32Array(n); for (let i = 0; i < n; i++) { L[i] = st[2 * i]; Rr[i] = st[2 * i + 1]; }
    const cache = out && path.join(out, path.basename(f) + '.json');
    const r = process.env.REUSE && cache && fs.existsSync(cache) ? JSON.parse(fs.readFileSync(cache, 'utf8')).map : await analyse(mono, { modelDir: path.join(R, 'app/models') });
    const map = { beats: r.beats, strength: r.strength, isDown: r.isDown, meter: r.meter, anchors: r.anchors };
    const t = Counts.tempo(map), lay = Counts.layout(map);
    const cr = Keys.chroma([L, Rr], 44100, map.beats), keys0 = Keys.sections(map, cr), en = Sections.energy([L, Rr], 44100, map.beats);
    const secs = Sections.list(map, Sections.detect(map, cr, en)), ch = Theory.chords(cr, map), keys = Theory.settleKeys(keys0, ch, map);
    // chords per 8, as they change
    const eights = []; for (let i = 0; i < map.beats.length; i++) if (lay.count[i] === 1) eights.push(i);
    const chordLine = eights.slice(0, 12).map((a, k) => { const b = eights[k + 1] || map.beats.length, s = []; let p = -2; for (let i = a; i < b; i++) { if (ch[i] !== p && ch[i] >= 0) s.push(Theory.name(ch[i])); p = ch[i]; } return s.join(' '); });
    const sum = {
      file: path.basename(f), seconds: +(n / 44100).toFixed(1), took: (Date.now() - t0) / 1000, engine: r.engine, note: r.note,
      bpm: +t.bpm.toFixed(1), drift: +t.drift.toFixed(1), meter: map.meter, beats: map.beats.length, firstOne: map.beats[map.anchors[0]],
      key: keys.song >= 0 ? Keys.keyName(keys.song) : 'unclear', sections: secs.map(s => `${s.name} ${fmt(s.t0)}`), chords: chordLine,
    };
    console.log(`\n== ${sum.file} (${fmt(sum.seconds)}, ${sum.took.toFixed(0)} s to map)\n   ${sum.engine}${sum.note ? ' (' + sum.note + ')' : ''}: ${sum.bpm} BPM, tempo moves ${sum.drift}%, ${sum.meter === 3 ? '3/4' : '4/4'}, ${sum.beats} beats, first 1 at ${sum.firstOne.toFixed(2)} s, key ${sum.key}`);
    console.log('   sections: ' + sum.sections.join(' | '));
    console.log('   chords by 8: ' + sum.chords.map((c, k) => `${k + 1}:${c}`).join('  '));
    if (out) fs.writeFileSync(path.join(out, sum.file + '.json'), JSON.stringify({ ...sum, map, chords: Array.from(ch), keys }, null, 0));
  }
})();
