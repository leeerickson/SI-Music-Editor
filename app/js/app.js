/* SI Music Editor: the window. Opens a song, has it beat-mapped, draws the counts of 8, plays with a count-along
 * click, applies the teacher's count fixes, and cuts, moves and repeats counts of 8 (edit.js), all with undo.
 * The song's own beat map (srcMap) and the edit (pieces of the song) are what's kept; the map on screen and the
 * audio that plays are made from them after every change. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const api = window.sme;
  const TAPES = ['#F2C200', '#E8508A', '#19A7BC', '#45A852', '#F07B24', '#9A6BF7'];
  const ZOOMS = [1, 2, 4, 8, 16, 32, Infinity];   // eights on screen; Infinity = the whole song
  const CACHE_VERSION = 4; // 2: beats lined up with the drum attacks (0.1.1); 3: tempo changes within a song (0.26); 4: free-time songs followed (0.30)

  let zoomBefore = 2;
  const S = {
    song: null,          // { name, path, hash, src (AudioBuffer of the file), srcCh, buffer (edited), duration (edited), peaks, peakRate }
    srcMap: null,        // the song's beat map (see counts.js), in the song's own time
    edit: null,          // pieces of the song (see edit.js)
    map: null,           // the beat map of the edited song: what's on screen
    srcIndex: [],        // edited beat -> song beat
    joins: [],           // [{ t, xfade, gainDb }] edited times
    chroma: null,        // pitch classes of every song beat (keys.js), and the keys of the song's 8-counts
    keys: null,
    sections: null,      // [{ t, label }] the song's sections (song seconds), found or named by the teacher
    secAuto: 0,          // the finder version that found S.sections (0: the teacher has named or moved them)
    secList: [],         // the same as beat ranges of the song map (sections.js list)
    checks: [],          // for every join: do the keys and the tempo match on both sides?
    mode: null,          // 'move' while waiting for the click that says where the selection goes
    detected: null,      // the song's map as first found
    engine: '', note: '',
    undo: [], redo: [],
    view: { start: 0, zoom: 2 },    // zoom = index into ZOOMS (eights on screen)
    pick: -1,            // picked beat
    sel: null,           // { a, b } whole counts (beat indices, inclusive)
    lay: null,
  };
  window.SME = S; // for tests
  let heardOnce = false; // played at least once (the Counts tab guide moves on)

  // ---------- audio ----------
  // ---------- Audio Fixer and Mid Verb (js/effects.js) ----------
  const WORKLET = new URL('js/si-module-worklet.js', location.href).href;
  let fxMods = null, fxLive = null, fxReady = null, fxError = '';
  const fxModules = () => fxMods || (fxMods = Effects.load(async f => new Uint8Array(await api.fxModule(f))));
  let anPre = null, anPost = null;
  let ctx = null, src = null, musicGain = null, clickGain = null, playAt = 0, playFrom = 0, playing = false, clickTimer = 0, nextClick = 0;
  const clicks = {};
  function audio() {
    if (ctx) return ctx;
    ctx = new AudioContext({ latencyHint: 'interactive' });
    musicGain = ctx.createGain(); musicGain.gain.value = +$('musicVol').value; musicGain.connect(ctx.destination);
    // the Sound tab's live picture: the song before the effects, and what is heard after them
    anPre = ctx.createAnalyser(); anPost = ctx.createAnalyser(); anPre.fftSize = anPost.fftSize = 4096; anPre.smoothingTimeConstant = anPost.smoothingTimeConstant = 0.8;
    musicGain.connect(anPost);
    clickGain = ctx.createGain(); clickGain.gain.value = +$('clickVol').value; clickGain.connect(ctx.destination);
    const make = (f, len, amp) => {
      const n = Math.round(ctx.sampleRate * len), b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0);
      for (let i = 0; i < n; i++) { const t = i / ctx.sampleRate; d[i] = amp * Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 60) * (i < 24 ? i / 24 : 1); }
      return b;
    };
    clicks.one = make(1760, 0.09, 0.9); clicks.five = make(1320, 0.07, 0.6); clicks.beat = make(990, 0.05, 0.45);
    fxReady = fxModules().then(m => Effects.chain(ctx, m, S.fx, WORKLET)).then(c => { fxLive = c; c.output.connect(musicGain); c.input.connect(anPre); c.apply(S.fx); return c; })
      .catch(e => { fxError = e.message; fxShow(); return null; });
    return ctx;
  }
  // ---------- speed: faster or slower, same key (Signalsmith Stretch, as in SI Class Player) ----------
  const STRETCH = new URL('vendor/signalsmith/SignalsmithStretch.js', location.href).href;
  let stretch = null, stretchReady = null, stretchFor = null, stretchOn = false;
  const rate = () => (S.speed || 1);
  function getStretch() {
    if (!stretchReady) stretchReady = (async () => {
      await ctx.audioWorklet.addModule(STRETCH);
      const st = await SignalsmithStretch(ctx);
      await st.configure(Effects.STRETCH_LIVE);
      stretch = st; return st;
    })().catch(e => { stretchReady = null; throw e; });
    return stretchReady;
  }
  async function loadStretch(st) {
    if (stretchFor === S.song.buffer) return;
    const b = S.song.buffer, ch = [];
    for (let c = 0; c < Math.min(2, b.numberOfChannels); c++) ch.push(b.getChannelData(c).slice());
    if (ch.length === 1) ch.push(ch[0].slice());
    await st.dropBuffers(); await st.addBuffers(ch); stretchFor = b;
  }
  const now = () => playing ? Math.min(S.song ? S.song.duration : 0, playFrom + (ctx.currentTime - playAt) * (stretchOn ? rate() : 1)) : playFrom;
  let playSeq = 0;
  function play(from = now()) {
    if (window.SME_PLAYLOG) window.SME_PLAYLOG.push(from.toFixed(2) + (new Error().stack.split("\n")[2] || ""));
    if (!S.song) return;
    audio(); stop(true);
    if (ctx.state === 'suspended') ctx.resume();
    if (from >= S.song.duration - 0.05) from = 0;
    const seq = ++playSeq;
    if (Math.abs(rate() - 1) > 0.001) {
      // through the stretcher: start once it has the song (a moment the first time)
      playFrom = from; playing = false;
      getStretch().then(async st => {
        await loadStretch(st);
        if (seq !== playSeq) return;
        st.disconnect(); st.connect(fxLive ? fxLive.input : musicGain); if (fxLive) fxLive.reset();
        playAt = ctx.currentTime + 0.05; stretchOn = true;
        st.schedule({ active: true, input: from, rate: rate(), output: playAt });
        started(from);
      }).catch(e => alertNote(`Speed change isn't available: ${e.message}`));
      return;
    }
    stretchOn = false;
    src = ctx.createBufferSource(); src.buffer = S.song.buffer;
    if (fxLive) { fxLive.reset(); src.connect(fxLive.input); } else src.connect(musicGain);
    playAt = ctx.currentTime + 0.03; playFrom = from; src.start(playAt, from);
    src.onended = () => { if (src && playing && now() >= S.song.duration - 0.1) { stop(); playFrom = 0; draw(); } };
    started(from);
  }
  function started(from) {
    playing = true; nextClick = S.map ? Counts.nearestBeat(S.map, from - 0.001) : 0;
    if (S.map && S.map.beats[nextClick] < from - 0.001) nextClick++;
    clickTimer = setInterval(scheduleClicks, 25); scheduleClicks(); smT = from; smAt = performance.now(); barRun();
    $('playIcon').innerHTML = '<use href="#i-pause"/>'; $('btnPlay').classList.add('playing'); document.documentElement.classList.add('sme-playing');
    if (!heardOnce) { heardOnce = true; if (S.map) tabGuides(); }
    loop();
  }
  function stop(keep) {
    playSeq++;
    if (playing) playFrom = now();
    if (stretchOn && stretch) { stretch.schedule({ active: false }); stretchOn = false; }
    if (src) { try { src.onended = null; src.stop(); } catch (_) {} src.disconnect(); src = null; }
    playing = false; clearInterval(clickTimer);
    if (!keep) { $('playIcon').innerHTML = '<use href="#i-play"/>'; $('btnPlay').classList.remove('playing'); document.documentElement.classList.remove('sme-playing'); }
  }
  function seek(t) { t = Math.max(0, Math.min(S.song ? S.song.duration : 0, t)); if (playing) play(t); else { playFrom = t; draw(); } }
  function scheduleClicks() {
    if (!playing || !S.map) return;
    if (stretchOn && now() >= S.song.duration - 0.02) { stop(); playFrom = 0; draw(); return; }
    const sp = stretchOn ? rate() : 1, horizon = now() + 0.12 * sp, b = S.map.beats;
    while (nextClick < b.length && b[nextClick] < horizon) {
      if ($('chkClick').checked) {
        const c = S.lay.count[nextClick], node = ctx.createBufferSource();
        node.buffer = c === 1 ? clicks.one : c === S.lay.P / 2 + 1 ? clicks.five : clicks.beat;
        node.connect(clickGain); node.start(Math.max(ctx.currentTime, playAt + (b[nextClick] - playFrom) / sp));
      }
      nextClick++;
    }
  }

  // ---------- opening a song ----------
  async function open(file, proj) {
    if (!file) return;
    if (!proj && /\.simusic$/i.test(file)) return openProject(file);
    stop(); showBusy('Opening the song', 0, '');
    S.opening = true; lyricsWhileOpening = false;
    try {
      const f = await api.readSong(file);
      audio();
      // decode at the file's own sample rate, so a saved edit keeps it (playback resamples on the fly)
      const src = await decodeAt(f.bytes, Edit.sampleRateOf(new Uint8Array(f.bytes)));
      const srcCh = []; for (let c = 0; c < src.numberOfChannels; c++) srcCh.push(src.getChannelData(c));
      // the first check: errors, phase and level, fixed before anything listens to the song
      showBusy('Reviewing and fixing audio', 0.6, 'Checking for errors, phase and level'); await painted();
      busyFacts([fmt(src.duration, 0), `${(src.sampleRate / 1000).toFixed(src.sampleRate % 1000 ? 1 : 0)} kHz`, src.numberOfChannels === 1 ? 'Mono' : 'Stereo', f.tags && f.tags.artist, f.tags && f.tags.title]);
      const fixed = AudioFix.fix(srcCh, src.sampleRate, { peak: 0.98 });
      busyFacts(fixed.notes.length ? fixed.notes.map(n => n[0].toUpperCase() + n.slice(1)) : ['No errors found']);
      showBusy('Reviewing and fixing audio', 1, fixed.notes[0] ? fixed.notes[0][0].toUpperCase() + fixed.notes[0].slice(1) : 'Done'); await painted();
      S.song = { name: f.name, path: f.path, hash: f.hash, tags: f.tags || {}, fixed, src, srcCh, buffer: src, duration: src.duration };
      S.edit = Edit.whole(src.duration); S.mode = null; S.sections = null; fitOptions = []; S.found = null; showFound(); findInfo(''); S.fx = Effects.tidy(null); S.lyrics = null; S.lyrPlaced = []; S.speed = 1; S.secAuto = 0; S.danceUid = null;
      if (proj && proj.song && proj.song.hash && proj.song.hash !== f.hash) alertNote(`${f.name} isn't quite the same recording the project was made with, so the counts and edits may not fit it.`);
      let cached = proj && proj.state ? { ...proj.state, version: CACHE_VERSION } : await api.cacheGet(f.hash);
      S.projectPath = proj ? proj.file : null;
      // saved by the last version: a song somebody has worked on keeps its map and all the work; one nobody has touched
      // is mapped again, keeping what doesn't depend on the map (which song it is, its words, the sound, the speed)
      if (cached && cached.version === CACHE_VERSION - 1 && cached.map) {
        const worked = (cached.edit && cached.edit.segs && !Edit.isWhole(cached.edit, src.duration))
          || (cached.detected && JSON.stringify(cached.map) !== JSON.stringify(cached.detected))
          || (Array.isArray(cached.sections) && cached.sections.length && !cached.secAuto);
        if (worked) cached.version = CACHE_VERSION;
        else {
          if (cached.found) S.found = cached.found;
          if (cached.fx) S.fx = Effects.tidy(cached.fx);
          if (cached.lyrics) S.lyrics = cached.lyrics;
          if (cached.speed > 0) S.speed = cached.speed;
          if (cached.danceUid) S.danceUid = cached.danceUid;
          cached = null;
        }
      }
      if (cached && cached.version === CACHE_VERSION && cached.map) {
        S.srcMap = cached.map; S.detected = cached.detected || cached.map; S.engine = cached.engine; S.note = cached.note || '';
        if (cached.edit && cached.edit.segs && cached.edit.segs.length) S.edit = Edit.cloneEdit(cached.edit);
        if (Array.isArray(cached.sections) && cached.sections.length) { S.sections = cached.sections; S.secAuto = cached.secAuto || 0; }
        if (cached.found) S.found = cached.found;
        if (cached.fx) S.fx = Effects.tidy(cached.fx);
        if (cached.lyrics) S.lyrics = cached.lyrics;
        if (cached.speed > 0) S.speed = cached.speed;
        if (cached.danceUid) S.danceUid = cached.danceUid;
      }
      const lookErr = e => findInfo(`<b>Couldn't look it up:</b> ${esc(e.message || e)}`);
      // a file whose tags name the song is looked up first, quietly: its timed lyrics make learning it unnecessary
      const tg = S.song.tags, named = tg.title && tg.artist && !/^track\s*\d+$/i.test(tg.title);
      if (!S.found && named) await findSong(true).catch(lookErr);
      // learn the song (its words) on the opening card, when the model is here and the song has no timed lyrics yet
      if (needsWords() && !(S.lyrics && (S.lyrics.transcribed || S.lyrics.learned)) && (await api.txState()).installed) {
        showBusy('Learning the song', 0, 'Getting it ready'); $('busySkip').hidden = false;
        await transcribe(true, (text, f) => showBusy('Learning the song', f, text));
        $('busySkip').hidden = true;
      }
      // then identify it: from the name in the file, or from the words just learned
      if (!S.found) {
        const words = S.lyrics && S.lyrics.transcribed;
        showBusy('Identifying the song', 0.3, words ? 'From the words sung in it' : 'From the name of the file'); await painted();
        await Promise.race([findSong(true).catch(lookErr), new Promise(r => setTimeout(r, 20000))]);
      }
      if (S.found && S.found.title) busyFacts([S.found.title, S.found.artist, S.found.album]);
      showBusy('Identifying the song', 1, S.found && S.found.title ? `${S.found.title}${S.found.artist ? ' by ' + S.found.artist : ''}` : 'Not found: you can look it up on the Song and lyrics tab');
      await painted();
      if (!(cached && cached.version === CACHE_VERSION && cached.map)) await analyse();
      { const tm = Counts.tempo(S.srcMap), P = S.srcMap.meter === 3 ? 6 : 8;
        busyFacts([`${tm.bpm.toFixed(1)} BPM`, S.srcMap.meter === 3 ? '3/4' : '4/4', `${S.srcMap.beats.length} beats`, `${Math.floor(S.srcMap.beats.length / P)} ${P === 6 ? 'sixes' : 'eights'}`]); }
      S.undo = []; S.redo = []; S.pick = -1; S.sel = null; playFrom = 0;
      S.opening = false;
      showBusy('Getting the song ready', 1, 'Finding the chords, the key and the sections'); await painted();
      rebuild();
      { const ch = []; let prev = -2; for (const c of S.chords || []) { if (c >= 0 && c !== prev) ch.push(Theory.name(c)); prev = c; if (ch.length >= 4) break; }
        busyFacts([S.keys && S.keys.song >= 0 ? Keys.keyName(S.keys.song) : '', ...ch, ...[...new Set((S.secList || []).map(x => x.label.replace(/\s*\d+$/, '')))].slice(0, 4)]);
        await new Promise(r => setTimeout(r, 900)); }
      // lyrics that arrived while the beats were mapped help name the sections
      if (lyricsWhileOpening && S.secAuto && S.lyrics && S.lyrics.lines && S.lyrics.lines.length) { S.sections = autoSections(); S.secList = Sections.list(S.srcMap, S.sections); }
      save();
      // open showing about a quarter of the song, from the start (Lee): the zoom whose eights come nearest 25% of the song
      { const P = S.map.meter === 3 ? 6 : 8, quarter = Math.max(1, S.map.beats.length / P / 4);
        let z = 0; ZOOMS.forEach((e, i) => { if (isFinite(e) && Math.abs(Math.log(e / quarter)) < Math.abs(Math.log(ZOOMS[z] / quarter))) z = i; });
        S.view.zoom = z; zoomBefore = z; S.view.start = 0; }
      showEditor(); showFound(); fxApply(false); showLyrics(); showSpeed(); showTab('counts');
      showFixed();
      learnSong();
    } catch (e) {
      S.opening = false;
      hideBusy(); alertNote(`Couldn't open ${file.split(/[\\/]/).pop()}: ${e.message}`);
      if (!S.song) { $('empty').hidden = false; }
    }
  }
  /** Decode at the given rate (a second AudioContext at that rate); the playback context's rate if that fails. */
  async function decodeAt(bytes, rate) {
    if (rate && rate !== audio().sampleRate) {
      let c = null;
      try {
        c = new AudioContext({ sampleRate: rate });
        return await Promise.race([c.decodeAudioData(bytes.slice(0)), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 60000))]);
      } catch (_) { /* fall back below */ } finally { if (c) c.close().catch(() => {}); }
    }
    return ctx.decodeAudioData(bytes.slice(0));
  }
  /** The Beat This! model on the graphics card (app/js/beat-gpu-worker.js), or null when there isn't one the app can
   *  use or it fails (then the CPU does it, as before). Turned off for good in this run after a failure. */
  let gpuWorker = null, gpuState = null;   // null: not checked yet; { ok, adapter }
  function gpuCall(msg, onProgress, transfer) {
    return new Promise((res, rej) => {
      gpuWorker.onmessage = ({ data }) => {
        if (data.type === 'progress') { if (onProgress) onProgress(data.p); return; }
        if (data.type === 'error') rej(new Error(data.error)); else res(data);
      };
      gpuWorker.onerror = e => rej(new Error(e.message || 'the graphics card worker stopped'));
      gpuWorker.postMessage(msg, transfer || []);
    });
  }
  async function gpuBeats(mono, onProgress) {
    // Off unless turned on (localStorage sme-gpu-beats = on): ONNX Runtime's WebGPU code gives this model's output
    // up to 0.7 off on some frames (seen on an Apple graphics card and on SwiftShader, with ONNX Runtime 1.20 and 1.31;
    // tools/check-gpu-beats.js), so the agreement check would turn it down and the song would take longer
    try { if (localStorage.getItem('sme-gpu-beats') !== 'on') return null; } catch (_) { return null; }
    if (window.SME_NO_GPU || (gpuState && !gpuState.ok)) return null;
    try { if (localStorage.getItem('sme-gpu-off')) { gpuState = { ok: false }; return null; } } catch (_) {}
    try {
      if (!gpuWorker) gpuWorker = new Worker('js/beat-gpu-worker.js');
      if (!gpuState) gpuState = await Promise.race([gpuCall({ type: 'check' }), new Promise(r => setTimeout(() => r({ ok: false }), 8000))]);
      if (!gpuState.ok) return null;
      const r = await gpuCall({ type: 'run', samples: Float32Array.from(mono) }, onProgress);
      return { beat: r.beat, down: r.down, mel: r.mel, frames: r.frames, adapter: gpuState.adapter, ms: r.ms };
    } catch (e) {
      console.warn('Beat mapping on the graphics card failed; using the CPU:', e.message);
      gpuState = { ok: false, error: e.message };
      if (gpuWorker) { gpuWorker.terminate(); gpuWorker = null; }
      return null;
    }
  }
  S.gpuState = () => gpuState;
  async function analyse(engine) {
    showBusy('Mapping the beats', 0, 'Listening to the song');
    const sr = 22050, len = Math.ceil(S.song.duration * sr);
    const off = new OfflineAudioContext(1, len, sr), s = off.createBufferSource();
    s.buffer = S.song.src; s.connect(off.destination); s.start();
    const mono = (await off.startRendering()).getChannelData(0);
    // the beat model on the graphics card when there is one; the beat mapping process does it on the CPU otherwise
    let gpu = null;
    if (engine !== 'classic') gpu = await gpuBeats(mono, p => showBusy('Mapping the beats', 0.1 + 0.8 * p, 'Finding the beats on the graphics card'));
    const r = await api.analyse(mono, { engine: engine || 'auto', gpu });
    S.device = r.device || '';
    // the card didn't agree with the CPU on this song's first 30 s: don't use it again on this computer
    if (r.gpuCheck && !r.gpuCheck.ok) { gpuState = { ok: false }; try { localStorage.setItem('sme-gpu-off', JSON.stringify({ adapter: gpu && gpu.adapter, ...r.gpuCheck })); } catch (_) {} }
    showBusy('Mapping the beats', 1, 'Counting the eights'); await painted();   // the counts step always shows, however fast the beats came
    S.engine = r.engine; S.note = r.note;
    S.srcMap = { beats: r.beats, strength: r.strength, isDown: r.isDown, meter: r.meter, anchors: r.anchors };
    S.detected = Counts.clone(S.srcMap);
    await save();
  }
  let lyricsWhileOpening = false;
  // nothing is saved while a song opens (the map on screen is still the last song's)
  const save = () => S.song && !S.opening && api.cachePut(S.song.hash, { version: CACHE_VERSION, engine: S.engine, note: S.note, map: S.srcMap, detected: S.detected, edit: S.edit, sections: S.sections, secAuto: S.secAuto, found: S.found, fx: S.fx, lyrics: S.lyrics, speed: S.speed, danceUid: S.danceUid, name: S.song.name });

  /** Make the edited song from the song and the edit: its beat map, its audio, its waveform. */
  let renderedFor = null;
  let chromaFor = null;
  function rebuild() {
    if (chromaFor !== S.srcMap.beats) {     // a new beat list (a new song, or double / half / steady time)
      chromaFor = S.srcMap.beats;
      S.chroma = Keys.chroma(S.song.srcCh, S.song.src.sampleRate, S.srcMap.beats);
      S.keys = Keys.sections(S.srcMap, S.chroma);
      S.energy = Sections.energy(S.song.srcCh, S.song.src.sampleRate, S.srcMap.beats);
      S.chords = Theory.chords(S.chroma, S.srcMap);
      S.keys = Theory.settleKeys(S.keys, S.chords, S.srcMap);   // C major or A minor? the chords say
      // sections the app found itself are found again by a newer finder (the teacher's own names are kept)
      if (!S.sections || (S.secAuto && S.secAuto < SEC_VERSION)) { S.sections = autoSections(); S.secAuto = SEC_VERSION; save(); }
    }
    S.secList = Sections.list(S.srcMap, S.sections);
    S.checks = Keys.checkJoins(S.srcMap, S.chroma, S.edit);
    S.theory = Theory.joins(S.srcMap, S.chords, S.keys, S.edit, S.secList, srcLyrics());
    S.ending = endingOf(S.edit);
    const d = Edit.deriveMap(S.srcMap, S.edit, S.song.src.duration);
    S.map = d.map; S.srcIndex = d.srcIndex;
    const carry = singingJoins(S.edit), key = JSON.stringify(S.edit) + carry.join();
    if (key !== renderedFor) {
      renderedFor = key;
      if (Edit.isWhole(S.edit, S.song.src.duration)) { S.song.buffer = S.song.src; S.song.rendered = S.song.srcCh; S.joins = []; }
      else {
        const t = Counts.tempo(S.srcMap), r = Edit.render(S.song.srcCh, S.song.src.sampleRate, S.edit, t.bpm ? 60 / t.bpm : 0.5, { carry });
        const b = audio().createBuffer(r.channels.length, r.channels[0].length, S.song.src.sampleRate);
        r.channels.forEach((c, i) => b.copyToChannel(c, i));
        S.song.buffer = b; S.song.rendered = r.channels; S.joins = r.joins;
      }
      S.song.duration = S.song.buffer.duration;
      buildPeaks();
    }
    placeLyrics(); if (S.lyrics) showLyrics();
    if (S.pick >= S.map.beats.length) S.pick = -1;
  }

  /** For each join: does singing carry over the cut (a line is still being sung where the first part stops, or the next
   *  part starts in the middle of one)? Those clean cuts become a short dissolve. */
  function singingJoins(edit) {
    const L = S.lyrics && S.lyrics.lines && S.lyrics.lines.length ? S.lyrics.lines : null, sh = (S.lyrics && S.lyrics.shift) || 0;
    return edit.segs.slice(1).map((s, q) => !!L && (Lyrics.singingAt(L, edit.segs[q].t1, sh) || Lyrics.singingAt(L, s.t0, sh)));
  }

  function buildPeaks() {
    const b = S.song.buffer, ch = S.song.rendered, n = ch[0].length;
    const H = 128, m = Math.ceil(n / H), mn = new Float32Array(m), mx = new Float32Array(m);
    for (let i = 0; i < m; i++) {
      let lo = 1, hi = -1;
      for (let j = i * H, e = Math.min(n, j + H); j < e; j++) { let v = 0; for (const d of ch) v += d[j]; v /= ch.length; if (v < lo) lo = v; if (v > hi) hi = v; }
      mn[i] = lo; mx[i] = hi;
    }
    S.song.peaks = { mn, mx }; S.song.peakRate = b.sampleRate / H;
  }

  // ---------- UI state ----------
  function showBusy(title, p, stage) { if ($('busy').hidden) busyBg(true); $('busy').hidden = false; $('busyTitle').textContent = title; $('busyFill').style.width = (p * 100).toFixed(1) + '%'; $('busyStage').textContent = stage; busyStep(title, stage); }
  /** Which step a song is on while it loads (1 open, 2 review and fix the audio, 3 learn the song, 4 identify it, 5 listen, 6 beats, 7 counts, 8 chords and sections): the dancing
   *  notes and the bar take that step's colour, and the steps below light up as they pass. */
  function busyStep(title, stage) {
    const t = `${title} ${stage}`;
    const n = /chord|section|ready/i.test(t) ? 8 : /identif/i.test(title) ? 4 : /count|done/i.test(stage) ? 7 : /beats/i.test(stage) ? 6 : /learning/i.test(title) ? 3 : /listen/i.test(t) ? 5 : /review|fixing/i.test(title) ? 2 : 1;
    $('busy').dataset.step = n;
    [...$('busySteps').children].forEach((li, i) => { li.className = i + 1 < n ? 'done' : i + 1 === n ? 'now' : ''; });
  }
  const painted = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 30)));
  function hideBusy() { $('busy').hidden = true; busyBg(false); }
  /** The loading screen's moving background: sound waves in the step's colour drifting across the whole window. */
  let bgRun = 0;
  function busyBg(on) {
    const cvb = $('busyBg'); bgRun++;
    if (!on) { $('busyWords').textContent = ''; return; }
    const run = bgRun, g = cvb.getContext('2d'), css = getComputedStyle(document.documentElement);
    const tape = [1, 2, 3, 4, 5, 6].map(i => css.getPropertyValue(`--tape-${i}`).trim() || '#9A6BF7');
    let last = 0;
    const frame = now => {
      if (run !== bgRun) return;
      requestAnimationFrame(frame);
      if (now - last < 33) return;   // about 30 frames a second is plenty, and leaves the computer free for the work
      last = now;
      const d = Math.min(2, devicePixelRatio || 1), W = innerWidth, H = innerHeight;
      if (cvb.width !== Math.round(W * d) || cvb.height !== Math.round(H * d)) { cvb.width = Math.round(W * d); cvb.height = Math.round(H * d); }
      g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H);
      const t = now / 1000, step = +($('busy').dataset.step || 1), col = tape[(step - 1) % 6];
      // five ribbons of sound, one in the step's colour, the others in the family colours, softly glowing
      g.globalCompositeOperation = 'lighter';
      for (let r = 0; r < 5; r++) {
        const c = r === 0 ? col : tape[(step + r) % 6], y0 = H * (0.3 + 0.1 * r), amp = H * (0.05 + 0.025 * Math.sin(t * 0.4 + r));
        g.strokeStyle = c; g.globalAlpha = r === 0 ? 0.55 : 0.16; g.lineWidth = r === 0 ? 2.2 : 1.4;
        g.shadowColor = c; g.shadowBlur = r === 0 ? 18 : 8;
        g.beginPath();
        for (let x = 0; x <= W; x += 6) {
          const u = x / W, env = Math.sin(Math.PI * u);
          const y = y0 + env * amp * (Math.sin(u * (7 + r) + t * (1.1 + 0.2 * r)) + 0.45 * Math.sin(u * (23 + 3 * r) - t * 2.3) * Math.sin(t * 0.7 + r));
          x ? g.lineTo(x, y) : g.moveTo(x, y);
        }
        g.stroke();
      }
      // a slow beat pulse of bars along the bottom
      g.shadowBlur = 0; g.globalAlpha = 0.22; g.fillStyle = col;
      const n = 48, bw = W / n;
      for (let i = 0; i < n; i++) { const h = H * 0.08 * (0.3 + 0.7 * Math.abs(Math.sin(i * 0.7 + t * 2.1) * Math.sin(i * 0.23 - t * 0.9))); g.fillRect(i * bw + 2, H - h, bw - 4, h); }
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    };
    requestAnimationFrame(frame);
  }
  /** Things the app learns about the song, or does to it, fall down the loading screen too (as tags, not words). */
  function busyFact(text) {
    if (!text || $('busy').hidden) return;
    wordQ = wordQ.then(async () => {
      if ($('busy').hidden) return;
      const box = $('busyWords'); if (box.childElementCount > 70) box.firstElementChild.remove();
      const el = document.createElement('span');
      el.className = 'fall fact'; el.textContent = text;
      el.style.cssText = `left:${(4 + Math.random() * 72).toFixed(1)}%;--tape:var(--tape-${1 + Math.floor(Math.random() * 6)});--spin:${(Math.random() * 10 - 5).toFixed(1)}deg;--drift:${(Math.random() * 40 - 20).toFixed(0)}px;animation-duration:${(7 + Math.random() * 3).toFixed(1)}s`;
      el.onanimationend = () => el.remove();
      box.appendChild(el);
      await new Promise(r => setTimeout(r, 260));
    });
  }
  const busyFacts = list => list.filter(Boolean).forEach(busyFact);
  /** Words the model hears fall down the loading screen as it writes them. */
  let wordQ = Promise.resolve();
  function busyWords(text) {
    const box = $('busyWords'), words = String(text).replace(/[♪]/g, '').split(/\s+/).filter(w => /\w/.test(w));
    wordQ = wordQ.then(async () => {
      for (const w of words) {
        if ($('busy').hidden) return;
        if (box.childElementCount > 70) box.firstElementChild.remove();
        const el = document.createElement('span'), size = 16 + Math.random() * 26;
        el.className = 'fall'; el.textContent = w;
        el.style.cssText = `left:${(4 + Math.random() * 88).toFixed(1)}%;font-size:${size.toFixed(0)}px;--tape:var(--tape-${1 + Math.floor(Math.random() * 6)});--spin:${(Math.random() * 24 - 12).toFixed(1)}deg;--drift:${(Math.random() * 80 - 40).toFixed(0)}px;animation-duration:${(6 + Math.random() * 5).toFixed(1)}s`;
        el.onanimationend = () => el.remove();
        box.appendChild(el);
        await new Promise(r => setTimeout(r, 140));
      }
    });
  }
  api.onProgress((p, stage) => { if (!$('busy').hidden) { $('busyFill').style.width = (p * 100).toFixed(1) + '%'; $('busyStage').textContent = stage; busyStep($('busyTitle').textContent, stage); } });
  function alertNote(text) { const n = $('note'); n.textContent = text; n.hidden = !text; if (text && $('editor').hidden) { $('empty').hidden = true; $('editor').hidden = false; } }

  function showEditor() {
    hideBusy();
    $('empty').hidden = true; $('editor').hidden = false; $('songBox').hidden = false; $('chips').hidden = false;
    $('songName').textContent = S.song.name.replace(/\.[^.]+$/, '');
    $('note').hidden = !S.note; $('note').textContent = S.note;
    refresh();
  }
  function refresh() {
    S.lay = Counts.layout(S.map);
    const b = S.song.src, edited = !Edit.isWhole(S.edit, b.duration);
    $('songMeta').textContent = `${edited ? `edited ${fmt(S.song.duration, 0)}, was ${fmt(b.duration, 0)}` : fmt(b.duration, 0)} · ${b.numberOfChannels === 1 ? 'mono' : 'stereo'} · ${(b.sampleRate / 1000).toFixed(b.sampleRate % 1000 ? 1 : 0)} kHz`;
    $('tLen').textContent = fmt(S.song.duration);
    const nj = S.joins.length;
    const bad = S.checks.filter(c => c.clash || c.jump), weak = (S.theory || []).filter(weakJoin);
    $('joinInfo').innerHTML = (!edited ? 'No edits yet. The original song file is never changed.'
      : !nj ? (S.edit.fadeOut ? '<b>A fade-out ending.</b>' : '<b>The whole song,</b> with your changes below.') : `<b>${nj} join${nj === 1 ? '' : 's'}</b>${S.edit.fadeOut ? ' and a fade-out ending' : ''}. Each join is on the beat, just before the drum hit${S.joins.some(j => j.auto) ? ', with a short dissolve where singing carries over' : ''}.`
        + (bad.length ? bad.slice(0, 2).map(c => `<span class="join-warn">${warnText(c)}</span>`).join('') : nj ? ' The keys and the tempo match at every join.' : ''))
      + theoryHtml();
    $('edTry').hidden = !bad.length && !weak.length;
    showTransitions(edited);
    showFit();
    $('edHear').disabled = !nj; $('edOriginal').disabled = !edited;
    $('undoLabel').textContent = S.undo.length ? 'Undo: ' + S.undo[S.undo.length - 1].label : '';
    const t = Counts.tempo(S.map);
    const ce = $('chipEngine');
    ce.textContent = S.engine === 'beat-this' ? 'Beat This! mapping' : 'Simple beat finder';
    ce.className = 'chip ' + (S.engine === 'beat-this' ? 'model' : 'classic');
    ce.title = S.engine === 'beat-this' ? (S.device === 'gpu' ? `The beats were found on the graphics card${gpuState && gpuState.adapter ? ' (' + gpuState.adapter + ')' : ''}.` : S.device === 'cpu' ? 'The beats were found on the processor (no graphics card the app can use).' : 'Mapped by the Beat This! model.') : ce.title;
    $('chipBpm').textContent = Math.abs(rate() - 1) > 0.001 ? `${(t.bpm * rate()).toFixed(1)} BPM at ${Math.round(rate() * 100)}%` : `${t.bpm.toFixed(1)} BPM`;
    $('chipMeter').textContent = S.map.meter === 3 ? '3/4, counts of 6' : '4/4, counts of 8';
    $('chipKey').textContent = S.keys && S.keys.song >= 0 ? Keys.keyName(S.keys.song) : 'Key unclear';
    const steady = t.drift < 2.5;
    $('tempoInfo').innerHTML = `<div class="bpm-big"><b>${(t.bpm * rate()).toFixed(1)}</b><span>BPM${Math.abs(rate() - 1) > 0.001 ? ` at ${Math.round(rate() * 100)}%` : ''}</span></div>`
      + `<div class="tempo-facts"><span class="tf ${steady ? 'ok' : 'moves'}">${steady ? 'Steady beat' : `The tempo moves about ${t.drift.toFixed(0)}%`}</span><span class="tf">${S.map.beats.length} beats</span><span class="tf">${countPhrases()} ${S.lay.P === 6 ? 'six' : 'eight'}-counts</span>${steady ? '' : '<span class="tf-note">a live band, or a song that builds</span>'}</div>`
      + (S.map.meter !== 3 && t.bpm > 175 ? ` <span class="join-warn"><b>That's very fast to count in 8s.</b> If you count it at half that speed, press Half time.</span>`
        : t.bpm < 65 ? ` <span class="join-warn"><b>That's very slow to count in 8s.</b> If you count it twice as fast, press Double time.</span>` : '');
    for (const id of ['fxOne', 'fxRestart']) { const b = $(id), was = b.disabled; b.disabled = S.pick < 0; if (was && !b.disabled) { b.classList.remove('wake'); void b.offsetWidth; b.classList.add('wake'); } }
    $('btnUndo').disabled = !S.undo.length; $('btnRedo').disabled = !S.redo.length;
    $('btnUndo').title = S.undo.length ? `Undo ${S.undo[S.undo.length - 1].label} (Ctrl Z)` : 'Undo (Ctrl Z)';
    $('btnRedo').title = S.redo.length ? `Redo ${S.redo[S.redo.length - 1].label} (Ctrl Y)` : 'Redo (Ctrl Y)';
    for (const id of ['edCut', 'edMove', 'edRepeat', 'edFade', 'edFadeIn', 'edLouder', 'edQuieter']) {
      const b = $(id), was = b.disabled; b.disabled = !S.sel;
      if (was && !b.disabled) { b.classList.remove('wake'); void b.offsetWidth; b.classList.add('wake'); }   // the tiles pop awake when counts are picked
    }
    editGuide();
    $('edMove').classList.toggle('lit', S.mode === 'move'); $('edBlur').classList.toggle('lit', S.mode === 'word'); cv.classList.toggle('wording', S.mode === 'word'); cv.classList.toggle('moving', S.mode === 'move');
    const zw = ZOOMS[S.view.zoom];
    $('zoomLabel').textContent = !isFinite(zw) ? 'Whole song' : `${zw} ${S.lay.P === 6 ? 'six' : 'eight'}${zw > 1 ? 's' : ''}`;
    $('btnZoomAll').classList.toggle('lit', !isFinite(zw));
    $('btnZoomOut').disabled = S.view.zoom === ZOOMS.length - 1; $('btnZoomIn').disabled = S.view.zoom === 0;
    selInfo(); draw();
  }
  /** What music theory says about each join (the chords either side, the phrase, the words) and the ending. */
  /** The options for the picked word. */
  function showWordBox() {
    const box = $('wordBox'); box.hidden = !(S.mode === 'word' && S.word);
    if (box.hidden) { box.dataset.key = ''; return; }
    // the same word: only light the picked option (rebuilding the buttons under the pointer restarts their animation)
    const key = S.word.a.toFixed(3) + '-' + S.word.b.toFixed(3), on = isBlurred();
    if (box.dataset.key === key) {
      box.querySelectorAll('[data-b]').forEach(b => b.classList.toggle('lit', on && S.wordType === b.dataset.b));
      $('wordUndo').hidden = !on; return;
    }
    box.dataset.key = key;
    box.innerHTML = `<div class="word-head"><b>Cover the word at ${fmt(S.word.a, 2)}</b><span class="muted">${(S.word.b - S.word.a).toFixed(2)} s. Try each one: it plays as you pick it.</span></div>`
      + `<div class="word-opts">${Object.entries(Edit.BLUR).map(([k, v]) => `<button class="btn word-opt${S.wordType === k && on ? ' lit' : ''}" data-b="${k}" title="${esc(v.tip)}"><span class="wo-ico wo-${k}"></span>${esc(v.name)}</button>`).join('')}</div>`
      + `<div class="word-foot"><button class="btn small" id="wordHear"><svg><use href="#i-headphones"/></svg>Hear it again</button><button class="btn small" id="wordUndo"${on ? '' : ' hidden'}>Uncover it</button><div class="spacer"></div><button class="btn small primary" id="wordDone">Done</button></div>`;
    box.querySelectorAll('[data-b]').forEach(b => b.onclick = () => edits.blur(b.dataset.b));
    $('wordHear').onclick = () => play(Math.max(0, S.word.a - 1.5));
    $('wordDone').onclick = () => { S.mode = null; S.word = null; showWordBox(); refresh(); };
    $('wordUndo').onclick = edits.unblur;
  }
  const isBlurred = () => { if (!S.word || !S.edit.blur) return false; const s0 = Edit.toSource(S.edit, S.word.a); return S.edit.blur.some(x => Math.abs(x.s0 - s0) < 0.01); };
  /** Where each covered word is in the edited song: [{ a, b, type, s0 }]. */
  function blurSpans() {
    const out = []; if (!S.edit.blur) return out; const o = Edit.offsets(S.edit);
    S.edit.blur.forEach(w => S.edit.segs.forEach((sg, k) => { const ca = Math.max(w.s0, sg.t0), cb = Math.min(w.s1, sg.t1); if (cb - ca > 0.01) out.push({ a: o[k] + ca - sg.t0, b: o[k] + cb - sg.t0, type: w.type, s0: w.s0 }); }));
    return out;
  }
  /** One row per join (and the ending): how it changes over, with a button to hear it. */
  function showTransitions(edited) {
    const box = $('txList'), n = S.edit.segs.length, rows = [];
    const opts = (cur, end) => Object.entries(Edit.TX).filter(([k]) => !(end && k === 'dissolve'))
      .map(([k, v]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${end && k === 'cut' ? (S.edit.fadeOut ? 'Fade out' : 'Just end') : v.name}</option>`).join('');
    S.joins.forEach((j, q) => {
      const set = Edit.txOf(S.edit, q + 1), cur = set ? set.type : 'cut';
      rows.push(`<div class="tx-row"><b class="mono">${fmt(j.t, 0)}</b><select data-k="${q + 1}" title="${esc(Edit.TX[cur].tip)}">${opts(cur)}</select>`
        + `<span class="muted">${j.auto ? 'Dissolve: singing carries over this cut.' : esc(Edit.TX[cur].tip)}.</span>`
        + `<button class="btn small icon" data-hear="${j.t}" title="Hear this join"><svg><use href="#i-headphones"/></svg></button></div>`);
    });
    if (edited || S.edit.endTx) {
      const cur = S.edit.endTx ? S.edit.endTx.type : 'cut';
      rows.push(`<div class="tx-row"><b>Ending</b><select data-k="${n}" title="How the song ends">${opts(cur, true)}</select>`
        + `<span class="muted">${cur === 'cut' ? (S.edit.fadeOut ? 'Fades out over the last counts.' : 'The music stops on the last count.') : esc(Edit.TX[cur].tip) + '.'}</span>`
        + `<button class="btn small icon" data-hear="${S.song.duration - 0.01}" title="Hear the ending"><svg><use href="#i-headphones"/></svg></button></div>`);
    }
    for (const w of blurSpans()) rows.push(`<div class="tx-row"><b class="mono">${fmt(w.a, 1)}</b><select data-blur="${w.a}|${w.b}" title="How this word is covered">${Object.entries(Edit.BLUR).map(([k, v]) => `<option value="${k}"${k === w.type ? ' selected' : ''}>${v.name}</option>`).join('')}</select>`
      + `<span class="muted">A word covered (${(w.b - w.a).toFixed(2)} s).</span><span class="tx-btns"><button class="btn small icon" data-hear="${w.a + 0.01}" title="Hear it"><svg><use href="#i-headphones"/></svg></button><button class="btn small icon" data-unblur="${w.a}|${w.b}" title="Uncover the word"><svg><use href="#i-x"/></svg></button></span></div>`);
    if (S.edit.vol && S.edit.vol.length) rows.push(`<div class="tx-row"><b>Volume</b><span class="muted tx-wide">${S.edit.vol.length} part${S.edit.vol.length > 1 ? 's' : ''} made ${S.edit.vol.every(v => v.db > 0) ? 'louder' : S.edit.vol.every(v => v.db < 0) ? 'quieter' : 'louder or quieter'}.</span><button class="btn small" id="txVolReset">Even them out</button></div>`);
    box.hidden = !rows.length;
    box.innerHTML = rows.length ? `<h4>Transitions</h4>${rows.join('')}` : '';
    box.querySelectorAll('select[data-k]').forEach(el => el.onchange = () => {
      const k = +el.dataset.k, type = el.value, end = k >= S.edit.segs.length;
      applyEdit(e => Edit.setTx(e, k, type), `${Edit.TX[type].name.toLowerCase()} ${end ? 'ending' : 'at the join'}`);
      const t = end ? S.song.duration : (S.joins[k - 1] || {}).t;
      if (t != null) play(Math.max(0, t - (end ? 6 : 3)));
    });
    box.querySelectorAll('[data-hear]').forEach(el => el.onclick = () => { const t = +el.dataset.hear, end = t >= S.song.duration - 0.05; S.view.start = t - span() / 2; viewClamp(); play(Math.max(0, t - (end ? 6 : 3))); });
    box.querySelectorAll('select[data-blur]').forEach(el => el.onchange = () => { const [a, b] = el.dataset.blur.split('|').map(Number); S.word = { a, b }; S.mode = 'word'; edits.blur(el.value); });
    box.querySelectorAll('[data-unblur]').forEach(el => el.onclick = () => { const [a, b] = el.dataset.unblur.split('|').map(Number); applyEdit(e => Edit.setBlur(e, a, b, null), 'uncover the word'); });
    const vr = $('txVolReset'); if (vr) vr.onclick = () => applyEdit(e => { const c = Edit.cloneEdit(e); delete c.vol; return c; }, 'even out the volume');
  }
  function theoryHtml() {
    const T = S.theory || [], rows = T.slice(0, 6).map(j => `<li class="${weakJoin(j) ? 'weak' : ''}"><b class="mono">${fmt(j.t, 0)}</b> ${esc(j.text)}.</li>`);
    if (T.length > 6) rows.push(`<li>and ${T.length - 6} more join${T.length - 6 > 1 ? 's' : ''}.</li>`);
    if (S.ending && S.ending.text) rows.push(`<li class="${S.ending.home ? '' : 'weak'}"><b>Ending</b> ${esc(S.ending.text)}${S.ending.home ? '.' : '. Try ending one 8 earlier or later, or use a fade-out.'}</li>`);
    return rows.length ? `<ul class="theory">${rows.join('')}</ul>` : '';
  }
  function warnText(c) {
    const at = fmt(c.t, 0);
    if (c.clash) return `<b>The join at ${at}</b> goes ${c.keyA >= 0 && c.keyB >= 0 && c.keyA !== c.keyB ? `from ${Keys.keyName(c.keyA)} into ${Keys.keyName(c.keyB)}` : 'into music in a different key'}: it may sound like a sudden key change.`;
    return `<b>The join at ${at}</b> goes into ${c.tempo > 1 ? 'slower' : 'faster'} music: the tempo changes ${Math.abs((1 / c.tempo - 1) * 100).toFixed(0)}% there.`;
  }
  /** The key of the song 8-count that edited beat i comes from. */
  function keyAt(i) {
    if (!S.keys) return -1;
    const si = S.srcIndex[i], st = S.keys.starts;
    let lo = 0, hi = st.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (st[m] <= si) lo = m; else hi = m - 1; }
    return S.keys.key[lo];
  }
  /** The chords of edited beats a..b, each named once as it changes: "C  G  Am  F". */
  function chordRun(a, b) {
    if (!S.chords) return '';
    const out = []; let prev = -2;
    for (let i = a; i <= b; i++) { const c = S.chords[srcBeat(i)]; if (c !== prev && c >= 0) out.push(Theory.name(c)); prev = c; if (out.length > 12) { out.push('…'); break; } }
    return out.join('  ');
  }
  const countPhrases = () => { let n = 0; for (let i = 0; i < S.lay.count.length; i++) if (S.lay.count[i] === 1 && S.lay.phrase[i] >= 0) n++; return n; };
  function fmt(t, dec = 1) { t = Math.round(Math.max(0, t) * 10 ** dec) / 10 ** dec; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(dec).padStart(dec ? 3 + dec : 2, '0')}`; }
  const phraseName = i => S.lay.phrase[i] < 0 ? 'Pickup' : `${S.lay.P === 6 ? 'Six' : 'Eight'} ${S.lay.phrase[i] + 1}`;

  /** The Edit tab's 1-2-3 (drag the counts, pick a tool, listen) and the tool dock along the bottom of the window. */
  let toolsInView = true;
  function editGuide() {
    const step = S.mode === 'move' || S.mode === 'word' || S.sel ? 2 : !Edit.isWhole(S.edit, S.song ? S.song.src.duration : 0) ? 3 : 1;
    document.querySelectorAll('#editSteps li').forEach(li => { const n = +li.dataset.s; li.className = n < step ? 'done' : n === step ? 'now' : ''; });
    const show = !!S.sel && !S.mode && !$('editor').hidden && $('busy').hidden && (S.tab !== 'edit' || !toolsInView);
    const dock = $('selDock');
    if (show) {
      const { a, b } = S.sel, n = b - a + 1, [t0, t1] = selRange();
      $('dockWhat').innerHTML = `<b>${esc(phraseName(a))}</b>${phraseName(b) !== phraseName(a) ? ` to <b>${esc(phraseName(b))}</b>` : ''} <span>${n} counts · ${(t1 - t0).toFixed(1)} s</span>`;
    }
    if (show !== !dock.hidden) { dock.hidden = !show; if (show) { dock.classList.remove('in'); void dock.offsetWidth; dock.classList.add('in'); } }
    tabGuides();
  }
  /** The 1-2-3 guides on the Counts and Song tabs, and the sticky "Next" button that walks through the tabs. */
  const TAB_NAMES = { counts: 'Counts', song: 'Song and lyrics', edit: 'Edit', sound: 'Sound', save: 'Save' };
  function lightSteps(id, step) { document.querySelectorAll(`#${id} li`).forEach(li => { const n = +li.dataset.s; li.className = n < step ? 'done' : n === step ? 'now' : ''; }); }
  function tabGuides() {
    lightSteps('countSteps', S.pick >= 0 ? 3 : heardOnce ? 2 : 1);
    const L = S.lyrics, timed = !!(L && L.lines && L.lines.length);
    lightSteps('songSteps', !S.found ? 1 : !timed ? 2 : 3);
    const nd = $('nextDock'), next = TABS[TABS.indexOf(S.tab) + 1];
    const show = !!(S.map && next && !$('editor').hidden && $('busy').hidden && $('selDock').hidden);
    if (show) $('nextWhat').innerHTML = `Next: <b>${TAB_NAMES[next]}</b>`;
    if (show !== !nd.hidden) { nd.hidden = !show; if (show) { nd.classList.remove('in'); void nd.offsetWidth; nd.classList.add('in'); } }
  }
  $('nextDock').onclick = () => { const next = TABS[TABS.indexOf(S.tab) + 1]; if (next) { showTab(next); const pg = document.querySelector(`.tab-page[data-tab="${next}"]`); if (pg) pg.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } };
  if ('IntersectionObserver' in window) new IntersectionObserver(es => { toolsInView = es.some(e => e.isIntersecting); if (S.map) editGuide(); }, { threshold: 0.6 }).observe($('toolGrid'));
  $('selDock').addEventListener('click', e => { const b = e.target.closest('[data-for]'); if (b) { lastTool = b; $(b.dataset.for).click(); } });
  $('dockClose').onclick = () => { S.sel = null; S.mode = null; refresh(); };
  /** A little burst of sparkle from the tool that made an edit. */
  let lastTool = null;
  function burst(from) {
    if (!from || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const r = from.getBoundingClientRect(); if (!r.width) return;
    const cols = ['#F5C400', '#E8508A', '#1AA8BE', '#4CAF50', '#A9A4FF', '#FF8A3D'];
    for (let k = 0; k < 14; k++) {
      const p = document.createElement('i'); p.className = 'spark';
      const a = Math.random() * Math.PI * 2, v = 40 + Math.random() * 70;
      p.style.left = (r.left + r.width / 2) + 'px'; p.style.top = (r.top + r.height / 2) + 'px';
      p.style.setProperty('--dx', (Math.cos(a) * v).toFixed(0) + 'px'); p.style.setProperty('--dy', (Math.sin(a) * v - 20).toFixed(0) + 'px');
      p.style.background = cols[k % cols.length];
      document.body.appendChild(p); setTimeout(() => p.remove(), 900);
    }
  }
  document.getElementById('toolGrid').addEventListener('click', e => { const b = e.target.closest('.tool'); if (b && !b.disabled) lastTool = b; }, true);
  function selInfo() {
    const el = $('selInfo');
    const P = S.lay ? S.lay.P : 8, word = P === 6 ? 'six' : 'eight';
    if (S.mode === 'word') { el.innerHTML = S.word ? `<b>The word is picked</b> (${(S.word.b - S.word.a).toFixed(2)} s at ${fmt(S.word.a, 2)}). Pick a way to cover it below, or drag again.` : `<b>Drag across the word on the waveform.</b> Zoom in to get it exact: the loupe on the playhead shows it close up. <kbd>Esc</kbd> stops.`; return; }
    if (S.mode === 'move') { el.innerHTML = `<b>Click where it goes.</b> It goes in before the ${$('chkSnap').checked ? `1 you click` : 'beat you click'}. <kbd>Esc</kbd> cancels.`; return; }
    if (!S.sel) { el.innerHTML = `Drag across the counts to select them${$('chkSnap').checked ? `: whole ${word}-counts are picked for you` : ''}. Then cut, move or repeat them.`; return; }
    const { a, b } = S.sel, n = b - a + 1;
    const [t0, t1] = selRange();
    let txt = `<b>${phraseName(a)}, count ${S.lay.count[a]}</b> to <b>${phraseName(b)}, count ${S.lay.count[b]}</b>: ${n} counts, ${(t1 - t0).toFixed(1)} s.`;
    if (n % P) txt += ` <br>That isn't whole ${word}-counts: cutting it would move every later 1 by ${n % P} count${n % P > 1 ? 's' : ''}.`;
    else txt += ` <br>That's ${n / P} whole ${word}-count${n / P > 1 ? 's' : ''}, so every later 1 stays on a 1.`;
    const ch = chordRun(a, b); if (ch) txt += ` <br>Chords: <span class="mono">${ch}</span>.`;
    if (S.lyrSpans && S.lyrSpans.length) {
      const inside = S.lyrSpans.filter(p => p.t >= t0 - 0.05 && p.t < t1 - 0.2);
      const mid = tt => S.lyrSpans.find(p => tt > p.t + 0.35 && tt < p.end - 0.35);
      const short = w => esc(w.length > 48 ? w.slice(0, 46).replace(/\s+\S*$/, '') + '…' : w);
      if (inside.length) txt += ` <br>Words: “${short(inside[0].text)}”${inside.length > 1 ? ` … “${short(inside[inside.length - 1].text)}” (${inside.length} lines)` : ''}.`;
      else txt += ' <br>No singing in it.';
      const ma = mid(t0), mb = t1 < S.song.duration - 0.05 ? mid(t1) : null;
      if (ma || mb) txt += ` <br><span class="warn-text">${[ma && `It starts in the middle of “${short(ma.text)}”`, mb && `${ma ? 'and ends' : 'It ends'} in the middle of “${short(mb.text)}”`].filter(Boolean).join(' ')}: cutting here would chop the words.</span>`;
    }
    if (S.chords && !(n % P) && S.lay.count[a] === 1) {
      const ph = Theory.phrases(S.srcMap, S.secList), sa = srcBeat(a), sb = b + 1 < S.map.beats.length ? srcBeat(b + 1) : -1;
      if (ph.has(sa) && (sb < 0 || ph.has(sb))) txt += ' It is whole 32-count phrases, the safest kind of cut.';
      else if (n % (4 * P)) txt += ` Not a whole 32-count phrase (four ${word}s): dancers and listeners feel phrases, so cutting four ${word}s at a time is safest.`;
    }
    el.innerHTML = txt;
  }

  // ---------- fixes ----------
  // Every change (a count fix or an edit) is one step on the undo list: { src, edit, label }.
  function change(src, edit, label, keepSel, sections = S.sections, secAuto = sections === S.sections ? S.secAuto : 0) {
    if (!S.map) return;
    const at = now();
    S.undo.push({ src: S.srcMap, edit: S.edit, sections: S.sections, secAuto: S.secAuto, label }); if (S.undo.length > 200) S.undo.shift(); S.redo = [];
    S.srcMap = src; S.edit = edit; S.sections = sections; S.secAuto = secAuto; if (!keepSel) S.sel = null; S.mode = null;
    after(at);
  }
  function after(at) {
    const was = playing; if (was) stop(true);
    rebuild(); save(); refresh();
    if (was) play(Math.min(at, S.song.duration - 0.1)); else { playFrom = Math.min(playFrom, S.song.duration); draw(); }
  }
  const apply = (fn, label) => change(fn(S.srcMap), S.edit, label);
  const applyEdit = (fn, label) => { const r = change(S.srcMap, fn(S.edit), label); if (lastTool) { burst(lastTool); lastTool = null; } const ln = document.querySelector('.lane'); if (ln) { ln.classList.remove('edited'); void ln.offsetWidth; ln.classList.add('edited'); } return r; };
  const applySections = (fn, label) => change(S.srcMap, S.edit, label, true, fn(S.sections.map(x => ({ ...x }))));

  // ---------- sections ----------
  const SEC_VERSION = 3;   // the section finder; sections found by an older one are found again
  /** The app's own guess at the sections, from the music and (when the song has timed lyrics) the words. */
  /** The lyric lines in song time (with the teacher's nudge), or null. */
  const srcLyrics = () => S.lyrics && S.lyrics.lines && S.lyrics.lines.length ? S.lyrics.lines.map(l => ({ t: l.t + (S.lyrics.shift || 0), text: l.text })) : null;
  function autoSections() { return Sections.detect(S.srcMap, S.chroma, S.energy, { lyrics: srcLyrics() }); }
  /** How an edit that stops before the song's own end (without a fade) ends: on the home chord or not. */
  function endingOf(edit) {
    const last = edit.segs[edit.segs.length - 1];
    if (!last || edit.fadeOut || last.t1 >= S.song.src.duration - 0.5) return null;
    return Theory.ending(S.srcMap, S.chords, S.keys, last.t1);
  }
  /** Extra score for an edit's joins from music theory (lower is better), for fit and "try another spot". */
  const theoryCost = edit => {
    const L = srcLyrics();
    let c = Theory.joins(S.srcMap, S.chords, S.keys, edit, S.secList, L).reduce((a, j) => a + j.penalty, 0) + ((e => e && !e.home ? 3 : 0)(endingOf(edit)));
    if (L) {   // the words: don't stop, or start a fade, in the middle of a line
      const last = edit.segs[edit.segs.length - 1];
      if (!edit.fadeOut && last.t1 < S.song.src.duration - 0.5 && Theory.cutLine(L, last.t1)) c += 6;
      if (edit.fadeOut && Theory.cutLine(L, last.t1 - Math.min(edit.fadeOut, last.t1 - last.t0))) c += 2;
    }
    return c;
  };
  /** A join that music theory flags: a jolt between chords, or a sung line cut in the middle. */
  const weakJoin = j => j && (j.motion.score < 0.4 || j.line);
  const SEC_COL = { Intro: '#6B7390', Verse: '#19A7BC', 'Pre-chorus': '#F07B24', Chorus: '#E8508A', Bridge: '#9A6BF7', Break: '#F5B83D', Instrumental: '#45A852', Drop: '#FF5D5D', Outro: '#6B7390' };
  const secCol = label => SEC_COL[label] || '#8F89FF';
  /** The section (index into S.secList) that edited beat i comes from. */
  function secAt(i) {
    const si = S.srcIndex[i]; if (si == null) return -1;
    for (let k = S.secList.length - 1; k >= 0; k--) if (S.secList[k].a <= si) return k;
    return 0;
  }
  /** Runs of edited beats from one section: [{ k, a, b }] (b exclusive). */
  function secRuns() {
    const out = []; const n = S.map.beats.length;
    for (let i = 0; i < n; i++) {
      const k = secAt(i), p = out[out.length - 1];
      if (p && p.k === k && S.srcIndex[i] === S.srcIndex[i - 1] + 1) p.b = i + 1; else out.push({ k, a: i, b: i + 1 });
    }
    return out;
  }
  const sec = {
    rename: (k, label) => applySections(list => { const t = S.secList[k].t0; const it = list.find(x => Math.abs(x.t - t) < 0.01) || (list.push({ t, label }), list[list.length - 1]); it.label = label; return list; }, `name it ${label}`),
    splitAt: i => {   // a new section starts at edited beat i (moved to the nearest 1)
      const si = S.srcIndex[i]; if (si == null) return;
      const lay = Counts.layout(S.srcMap); let a = si; while (a > 0 && lay.count[a] !== 1) a--;
      const t = S.srcMap.beats[a], k = S.secList.findIndex(x => x.a === a); if (k >= 0) return;
      const label = S.secList[Math.max(0, S.secList.findIndex((x, q) => x.a <= a && (q + 1 >= S.secList.length || S.secList[q + 1].a > a)))].label;
      applySections(list => list.concat([{ t, label }]), 'new section');
    },
    moveStart: (k, i) => {   // section k now starts at edited beat i (within its neighbours, in the song's own time)
      const si = S.srcIndex[i]; if (si == null || k <= 0) return;
      const prev = S.secList[k - 1], cur = S.secList[k], next = S.secList[k + 1];
      if (si <= prev.a || (next && si >= next.a) || si === cur.a) { flash('A section can only start between the sections next to it.'); return; }
      const t = S.srcMap.beats[si], old = cur.t0;
      applySections(list => { const it = list.find(x => Math.abs(x.t - old) < 0.01); if (it) it.t = t; else list.push({ t, label: cur.label }); return list; }, `move the start of ${cur.name}`);
    },
    joinBefore: k => { if (k <= 0) return; const t = S.secList[k].t0; applySections(list => list.filter(x => Math.abs(x.t - t) > 0.01 || x.t === 0), 'join sections'); },
    select: run => { S.sel = { a: run.a, b: run.b - 1 }; S.mode = null; showTab('edit'); refresh(); },
    redetect: () => change(S.srcMap, S.edit, 'find the sections again', true, autoSections(), SEC_VERSION),
  };
  function secMenu(run, cx, cy) {
    const m = $('secMenu'), it = S.secList[run.k];
    m.innerHTML = `<div class="menu-head">${it.name}</div>`
      + `<button data-do="select">Select it <span class="muted">(then cut, move or repeat)</span></button>`
      + `<div class="menu-sep"></div><div class="menu-label">Call it</div><div class="menu-names">`
      + Sections.NAMES.map(nm => `<button data-name="${nm}" class="${nm === it.label ? 'on' : ''}"><i style="background:${secCol(nm)}"></i>${nm}</button>`).join('') + '</div>'
      + `<div class="menu-sep"></div>`
      + `<button data-do="split" ${S.pick < 0 ? 'disabled' : ''}>Start a new section at the picked beat</button>`
      + `<button data-do="join" ${run.k <= 0 ? 'disabled' : ''}>Join with the section before</button>`
      + `<button data-do="redetect">Find the sections again</button>`;
    m.hidden = false;
    const r = m.getBoundingClientRect(); m.style.left = Math.min(cx, innerWidth - r.width - 8) + 'px'; m.style.top = Math.min(cy, innerHeight - r.height - 8) + 'px';
    m.onclick = e => {
      const b = e.target.closest('button'); if (!b || b.disabled) return; m.hidden = true;
      if (b.dataset.name) sec.rename(run.k, b.dataset.name);
      else ({ select: () => sec.select(run), split: () => sec.splitAt(S.pick), join: () => sec.joinBefore(run.k), redetect: sec.redetect })[b.dataset.do]();
    };
  }
  window.addEventListener('pointerdown', e => { const m = $('secMenu'); if (!m.hidden && !m.contains(e.target)) m.hidden = true; }, true);

  // ---------- find this song ----------
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const findInfo = html => { $('findInfo').innerHTML = html; };
  /** Which song is this: from its tags when they name it, else from the words sung in it (once the song is learned)
   *  and its file name, checked against LRCLIB's lyrics. Then where to buy it and its timed lyrics. */
  async function findSong(auto) {
    if (!S.song) return;
    const song = S.song, tags = song.tags || {}, seconds = song.src.duration;
    if (tags.title && tags.artist && !/^track\s*\d+$/i.test(tags.title)) {
      findInfo('Looking it up from the name in the file…');
      return findLinks({ artist: tags.artist, title: tags.title.replace(/^\d{1,3}\s*[-.]\s*/, ''), seconds });
    }
    const L = S.lyrics, words = L && L.transcribed && L.lines ? L.lines.map(l => l.text) : [];
    const hints = await api.songHints({ name: song.name, tags });
    if (S.song !== song) return;
    if (!words.length && !hints.length) { if (!auto) findInfo('Nothing to go on yet: once the song is learned, its words find it. You can also type the artist and song name.'); return; }
    findInfo(words.length ? 'Looking the song up from its words…' : 'Looking the song up from its file name…');
    const r = await api.findSong({ lines: words, hints, seconds });
    if (S.song !== song) return;
    if (r.error) { findInfo(`<b>Couldn't look it up:</b> ${esc(r.error)}`); return; }
    if (r.none) {
      findInfo(words.length ? '<b>The words didn\'t match a song we could find.</b> Type the artist and song name to look it up (dance edits and covers are often missing).'
        : auto ? 'Not found from the file name; the song\'s words will be tried once it is learned.' : 'Not found from the file name. Type the artist and song name to look it up.');
      return;
    }
    S.foundBy = r.how;
    await findLinks({ artist: r.artist, title: r.title, seconds });
  }
  async function findLinks(q, matches) {
    findInfo('Looking for it in the stores…');
    const song = S.song, r = await api.findLinks(q);
    if (S.song !== song) return;
    if (r.error) { findInfo(`<b>Couldn't look it up:</b> ${esc(r.error)}`); return; }
    S.found = { ...r, matches: (matches || []).slice(0, 4) }; save();
    findInfo(S.foundBy === 'words' ? 'Found from the words sung in it.' : ''); S.foundBy = null; showFound();
    if (r.title) await findLyrics({ artist: r.artist, title: r.title, seconds: S.song.src.duration });
  }
  function findTyped() {
    const v = $('findQ').value.trim(); if (!v) return;
    if (/^https:\/\//.test(v)) findLinks({ url: v, seconds: S.song && S.song.src.duration });
    else { const m = v.split(/\s+[-–—]\s+/); findLinks(m.length > 1 ? { artist: m[0], title: m.slice(1).join(' - ') } : { title: v, artist: '' }); }
  }
  function showFound() {
    tabGuides();
    const out = $('findOut'), f = S.found;
    if (!f) { out.hidden = true; out.innerHTML = ''; return; }
    const link = l => `<button class="btn small" data-url="${esc(l.url)}" title="${esc(l.url)}">${l.search ? 'Search ' : ''}${esc(l.name)}</button>`;
    const buy = f.links.filter(l => l.kind === 'buy'), listen = f.links.filter(l => l.kind === 'stream');
    const key = (f.artist || '') + '|' + (f.title || ''), fresh = key !== showFound.key; showFound.key = key;
    out.classList.toggle('fresh', fresh);
    out.innerHTML = `<div class="find-disc"><i class="vinyl"></i>${f.art ? `<img class="find-art" src="${esc(f.art)}" alt="">` : '<div class="find-art"></div>'}</div><div>
      <div class="find-title">${esc(f.title || 'Unknown song')}${f.explicit ? '<span class="tag-x" title="The store marks this version as explicit">EXPLICIT</span>' : ''}</div>
      <div class="find-meta">${esc(f.artist)}${f.price ? ` · ${esc(f.price)} on iTunes` : ''}</div>
      <div class="find-links">${buy.length ? '<span class="grp">Buy</span>' + buy.map(link).join('') : ''}${listen.length ? '<span class="grp">Listen</span>' + listen.map(link).join('') : ''}</div>
      ${f.matches && f.matches.length > 1 ? `<div class="find-alt">Not this one? ${f.matches.slice(1).map((m, i) => `<button class="linkbtn" data-alt="${i + 1}">${esc(m.artist)} – ${esc(m.title)}</button>`).join('')}</div>` : ''}
    </div>`;
    out.hidden = false;
    if (fresh && S.tab === 'song') setTimeout(() => burst(out.querySelector('.find-disc')), 250);
    out.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.url) api.openLink(b.dataset.url);
      if (b.dataset.alt) { const m = f.matches[+b.dataset.alt]; findLinks({ artist: m.artist, title: m.title, seconds: S.song.src.duration }, [m, ...f.matches.filter(x => x !== m)]); }
    };
  }

  function showSpeed() {
    const r = rate(); $('speed').value = r; barPaint();
    const t = S.map ? Counts.tempo(S.map) : null;
    $('speedOut').textContent = `${Math.round(r * 100)}%`;
    $('speed').closest('label').classList.toggle('changed', Math.abs(r - 1) > 0.001);
    $('speedReset').disabled = Math.abs(r - 1) <= 0.001;
    $('speed').closest('label').title = `Faster or slower without changing the key${t && t.bpm ? ` (${(t.bpm * r).toFixed(1)} BPM)` : ''}. Double-click for normal speed. The saved song uses it too.`;
  }
  /** Change the speed while the stretcher plays, without stopping: the stretcher glides on from where it is at the
   *  new rate (no restart, no jump back, no gap). Returns false if the song isn't playing through the stretcher. */
  function glideTo(r) {
    if (!playing || !stretchOn || !stretch) return false;
    const t = now(), at = ctx.currentTime;
    playFrom = t; playAt = at; S.speed = r;
    stretch.schedule({ active: true, rate: r, output: at });
    nextClick = S.map ? Counts.nearestBeat(S.map, t - 0.001) : 0; if (S.map && S.map.beats[nextClick] < t - 0.001) nextClick++;
    return true;
  }
  function setSpeed(r) {
    if (!S.song) return;
    r = Math.max(0.5, Math.min(1.5, Math.round(r * 100) / 100));
    const was = playing, t = now();
    if (!glideTo(r)) { S.speed = r; if (was) play(t); }
    save(); showSpeed(); refresh();
  }
  let speedTimer = 0;
  // the play bar's sliders: their colour and value, and their pictures (moving while the song plays, or just after a change)
  let barArt = null, barOn = false, barUntil = 0, barLast = 0;
  function barPaint() {
    if (!barArt) { barArt = {}; document.querySelectorAll('.bar-art').forEach(c => { barArt[c.dataset.art] = FxArt.add(c, c.dataset.art); }); }
    const c = +$('clickVol').value, m = +$('musicVol').value, s = +$('speed').value - 0.5;
    const fill = (id, a, b) => { $(id).style.setProperty('--a', Math.min(a, b)); $(id).style.setProperty('--b', Math.max(a, b)); };
    fill('clickVol', 0, c); fill('musicVol', 0, m); fill('speed', 0.5, s);
    $('clickOut').textContent = `${Math.round(c * 100)}%`; $('musicOut').textContent = `${Math.round(m * 100)}%`;
    $('ctlClick').classList.toggle('off', !$('chkClick').checked);
    barArt['bar.click'].set(c); barArt['bar.music'].set(m); barArt['bar.speed'].set(s);
    barRun();
  }
  function barRun() {
    barUntil = performance.now() + 900; if (barOn) return; barOn = true;
    const frame = ms => {
      if (!playing && performance.now() > barUntil) { barOn = false; return; }
      requestAnimationFrame(frame); if (ms - barLast < 30) return; barLast = ms;
      let live = null;
      if (playing && anPost && S.map) {
        const B = S.map.beats, t = now(); let i = Counts.nearestBeat(S.map, t); if (B[i] > t && i > 0) i--;
        const p = Math.max(0, Math.min(1, (t - B[i]) / ((B[i + 1] || B[i] + 0.5) - B[i])));
        live = { ...liveBands(), swing: (i % 2 ? -1 : 1) * Math.cos(Math.PI * p), hit: Math.pow(1 - p, 3), one: S.lay.count[i] === 1 && p < 0.5 };
      }
      FxArt.frame(ms, live, 'bar');
    };
    requestAnimationFrame(frame);
  }
  // while the slider moves, the music follows it at once; the rest (saving, the BPM) catches up when it stops
  $('speed').oninput = () => {
    const r = Math.max(0.5, Math.min(1.5, Math.round(+$('speed').value * 100) / 100));
    $('speedOut').textContent = `${Math.round(r * 100)}%`;
    glideTo(r); barPaint();
    clearTimeout(speedTimer); speedTimer = setTimeout(() => setSpeed(r), 150);
  };
  $('speed').ondblclick = () => setSpeed(1);
  $('speedReset').onclick = () => setSpeed(1);

  // ---------- lyrics (LRCLIB), placed on the counts ----------
  async function findLyrics(q) {
    $('lyrPanel').hidden = false; $('lyrInfo').textContent = 'Looking for the lyrics…'; $('lyrList').innerHTML = '';
    const song = S.song, r = await api.findLyrics(q);
    if (S.song !== song) return;
    if (r.error) { $('lyrInfo').innerHTML = `<b>Couldn't get the lyrics:</b> ${esc(r.error)}`; return; }
    if (r.none) { if (!(S.lyrics && S.lyrics.transcribed)) { S.lyrics = { none: true, title: q.title }; save(); } if (!S.opening) showLyrics(); return; }
    // words the transcriber wrote down give way to timed lyrics from LRCLIB, but not to untimed ones
    if (S.lyrics && S.lyrics.transcribed && !Lyrics.parse(r.synced).length) { if (!S.opening) showLyrics(); return; }
    useLyrics({ ...r, lines: Lyrics.parse(r.synced), shift: 0 });
  }
  function useLyrics(L) {
    S.lyrics = L; save();
    if (S.opening) { lyricsWhileOpening = true; return; }   // placed when the song has opened
    placeLyrics(); showLyrics(); draw();
    // words help find the sections (a chorus comes back with the same words): find them again, unless the teacher named them
    if (S.secAuto && S.lyrics.lines.length) { const ns = autoSections(); if (JSON.stringify(ns) !== JSON.stringify(S.sections)) change(S.srcMap, S.edit, 'name the sections from the lyrics', true, ns, SEC_VERSION); }
  }
  const lyricsFrom = L => L.transcribed ? 'written down from the singing on this computer, so some words may be wrong' : `${L.artist} – ${L.title}, from LRCLIB`;
  function placeLyrics() {
    const ok = S.lyrics && S.lyrics.lines && S.lyrics.lines.length && S.srcMap;
    S.lyrPlaced = ok ? Lyrics.place(S.lyrics.lines, S.srcMap, S.edit, S.lyrics.shift || 0, S.song.src.duration) : [];
    S.lyrSpans = ok ? Lyrics.spans(S.lyrics.lines, S.srcMap, S.edit, S.lyrics.shift || 0, S.song.src.duration) : [];
  }
  let lyrNow = -1;
  function showLyrics() {
    tabGuides();
    const L = S.lyrics, panel = $('lyrPanel');
    panel.hidden = !S.song; if (!S.song) return;
    txOffer();
    if (!L) {
      $('lyrSrc').textContent = ''; $('lyrShiftInfo').textContent = ''; $('lyrEarlier').hidden = $('lyrLater').hidden = true; $('lyrList').innerHTML = '';
      $('lyrInfo').textContent = 'No lyrics yet. Once the song is learned or found, its words show here and on the counts.';
      return;
    }
    const shift = L.shift || 0;
    $('lyrSrc').textContent = L.none ? '' : lyricsFrom(L);
    $('lyrShiftInfo').textContent = shift ? `moved ${shift > 0 ? 'later' : 'earlier'} by ${Math.abs(shift).toFixed(1)} s` : '';
    const timed = L.lines && L.lines.length;
    $('lyrEarlier').hidden = $('lyrLater').hidden = !timed;
    if (L.none && L.learned) { $('lyrInfo').textContent = 'No singing was heard in this song.'; $('lyrList').innerHTML = ''; return; }
    if (L.none) { $('lyrInfo').innerHTML = `<b>No lyrics found</b>${L.title ? ` for “${esc(L.title)}”` : ''} in LRCLIB.`; $('lyrList').innerHTML = ''; return; }
    if (L.instrumental) { $('lyrInfo').textContent = 'LRCLIB lists this song as instrumental.'; $('lyrList').innerHTML = ''; return; }
    if (!timed) { $('lyrInfo').textContent = 'These lyrics aren\'t timed, so they can\'t be placed on the counts.'; $('lyrList').innerHTML = `<div class="lyr-plain">${esc(L.plain)}</div>`; return; }
    const off = L.duration && Math.abs(L.duration - S.song.src.duration) > 2;
    $('lyrInfo').innerHTML = (off ? `<b>This recording is ${Math.abs(L.duration - S.song.src.duration).toFixed(0)} s ${L.duration > S.song.src.duration ? 'shorter' : 'longer'} than the one the lyrics were timed to</b>, so the lines may sit early or late: play a line and use Earlier or Later. ` : '')
      + (L.transcribed ? `${L.lines.length} lines written down from the singing. Check them against the song: Whisper can mishear sung words. ` : '')
      + 'Each line is shown on the count it starts on, and along the bottom of the counts, where it moves with your edits (a red end means an edit cuts the line). Click a line to play from it.'
      + (!S.secAuto && S.sections ? ' <button class="linkbtn" id="lyrSecs" title="Find the verses, choruses and bridge again using these words (replaces the section names you set)">Name the sections from the words</button>' : '');
    if ($('lyrSecs')) $('lyrSecs').onclick = () => change(S.srcMap, S.edit, 'name the sections from the words', true, autoSections(), SEC_VERSION);
    $('lyrList').innerHTML = S.lyrPlaced.map((p, i) => p.text ? `<button class="lyr-line" data-i="${i}"><span class="at">${p.eight ? `Eight ${p.eight} · ${p.count}` : Lyrics.fmt(p.t)}</span><span>${esc(p.text)}</span></button>` : '').join('');
    lyrNow = -1;
  }
  // ---------- the transcriber: the song is learned (its words written down from the singing, on this computer) ----------
  // The model (Whisper large-v3-turbo) downloads at start-up ("Updating the model"), once. Every new song without timed
  // lyrics is then learned as it opens; the words find the song, its timed lyrics and its sections.
  let txJob = null, txGet = null;
  const gb = n => n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`;
  const needsWords = () => { const L = S.lyrics; return !L || L.none || !(L.lines && L.lines.length) || L.transcribed; };
  async function gpuF16() {
    try { const a = navigator.gpu && await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); return !!(a && a.features.has('shader-f16')); }
    catch (_) { return false; }
  }
  function txBox(html) { const b = $('lyrTx'); b.hidden = !html; b.innerHTML = html || ''; }
  function txCard(html, { bar = null, acts = '', hideIn = 0 } = {}) {
    const c = $('txCard'); clearTimeout(txCard.t);
    if (!html) { c.hidden = true; return; }
    $('txCardText').innerHTML = html; $('txCardActs').innerHTML = acts;
    $('txCardBar').hidden = bar == null; if (bar != null) $('txCardBar').value = bar;
    c.hidden = false;
    if (hideIn) txCard.t = setTimeout(() => { c.hidden = true; }, hideIn);
  }
  $('txCardClose').onclick = () => { $('txCard').hidden = true; };
  /** What "Reviewing and fixing audio" did to the open song, in the header. */
  function showFixed() {
    const fx = S.song && S.song.fixed, c = $('chipFixed');
    if (!fx) { c.hidden = true; $('fixPanel').hidden = true; return; }
    const big = fx.flipped || fx.filled || fx.bad || fx.dc || fx.bassCentred;
    c.hidden = false; c.classList.toggle('warn', !!fx.clipped);
    c.textContent = big ? 'Audio fixed' : fx.clipped ? 'Audio levelled · clipped' : 'Audio levelled';
    c.title = 'Reviewed and fixed as it opened: ' + fx.notes.join('; ') + '. The saved song has these fixes. Click to see them on the Song and lyrics tab.';
    // the same list on the Song and lyrics tab, one line per fix
    const src = S.song.src, cap = t => t[0].toUpperCase() + t.slice(1);
    $('fixPanel').hidden = false;
    $('fixFile').textContent = `${fmt(src.duration, 0)} · ${(src.sampleRate / 1000).toFixed(src.sampleRate % 1000 ? 1 : 0)} kHz · ${src.numberOfChannels === 1 ? 'mono' : 'stereo'}`;
    $('fixList').innerHTML = fx.notes.map((n, k) => `<li style="--i:${k}" class="${/clipped spot|may sound thin/.test(n) ? 'warn' : /already at/.test(n) ? 'same' : ''}">${esc(cap(n))}</li>`).join('');
  }
  $('chipFixed').onclick = () => { showTab('song'); $('fixPanel').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
  function learnChip(text) { const c = $('chipLearn'); c.hidden = !text; c.textContent = text || ''; }
  /** Downloads the model if it isn't here yet (start-up, or the panel's button). Resolves true when it's ready. */
  function getModel() {
    if (txGet) return txGet;
    txGet = (async () => {
      let st = await api.txState();
      if (st.installed) return true;
      txCard('<b>Updating the model…</b> Getting ready to download the song-learning model.', { bar: 0 });
      const f16 = await gpuF16();
      const off = api.onTxProgress(pr => { const f = pr.total ? pr.got / pr.total : 0; txCard(`<b>Updating the model…</b> ${Math.floor(f * 100)}% of ${gb(pr.total)}. It learns each song's words, once, on this computer.`, { bar: f }); if (!$('lyrTx').hidden && $('txPct')) $('txPct').textContent = `${Math.floor(f * 100)}%`; });
      const r = await api.txInstall({ f16 });
      off();
      if (r.error) {
        txCard(r.cancelled ? 'Model download stopped. It goes on from there next time.' : `<b>Couldn't update the model:</b> ${esc(r.error)}`, { acts: '<button class="btn small" id="txRetry">Try again</button>' });
        if ($('txRetry')) $('txRetry').onclick = () => { txGet = null; getModel().then(ok => ok && learnSong()); };
        return false;
      }
      txCard('<b>The model is ready.</b> New songs are learned as they open.', { hideIn: 5000 });
      return true;
    })();
    txGet.then(ok => { if (!ok) txGet = null; txOffer(); });
    return txGet;
  }
  /** Learn the open song if it has no timed lyrics yet (after the file name had its chance to find them). */
  async function learnSong() {
    const song = S.song; if (!song || txJob) return;
    if (S.findP) { try { await S.findP; } catch (_) {} }
    if (S.song !== song || !needsWords() || (S.lyrics && (S.lyrics.transcribed || S.lyrics.learned))) return;
    const st = await api.txState();
    if (!st.installed) { if (st.downloading || txGet) { learnChip('Learning the song once the model is in'); (txGet || getModel()).then(ok => { learnChip(''); if (ok && S.song === song) learnSong(); }); } return; }
    transcribe(true);
  }
  async function txOffer() {
    if (txJob) return;
    if (!S.song || !needsWords()) { txBox(''); return; }
    const song = S.song, st = await api.txState();
    if (S.song !== song || txJob) return;
    if (st.downloading || txGet && !st.installed) { txBox('<div class="tx-row"><div class="tx-text"><b>Updating the model…</b> <span id="txPct"></span><div class="muted">This song is learned as soon as it\'s in.</div></div></div>'); return; }
    const again = S.lyrics && S.lyrics.transcribed;
    txBox(`<div class="tx-row"><div class="tx-text"><b>${again ? 'Learn the song again' : 'Learn the song'}</b>
      <div class="muted">${st.installed
        ? 'Listens to the singing on this computer and writes each line on its count; the words then find the song and its sections.'
        : 'Needs the song-learning model (a one-time download). It runs on this computer: the song never leaves it.'}</div></div>
      <button class="btn ${again ? '' : 'primary '}small" id="txGo" title="${st.installed ? 'Listen to the singing and write the lyrics on the counts' : 'Download the model, then learn the song'}">${!st.installed ? 'Get the model…' : again ? 'Learn again' : 'Learn the song'}</button>
      ${st.installed ? `<button class="linkbtn" id="txRemove" title="Delete the model from this computer (it downloads again the next time the app starts)">Remove the model (${gb(st.total || 0)})</button>` : ''}</div>`);
    $('txGo').onclick = () => st.installed ? transcribe(false) : getModel().then(ok => ok && transcribe(false));
    if ($('txRemove')) $('txRemove').onclick = async () => { const r = await api.txRemove(); if (r.error) txBox(`<div class="tx-row"><b>Couldn't remove it:</b> ${esc(r.error)}</div>`); else { txGet = null; txOffer(); } };
  }
  /** Learn the song: its words written down from the singing. busy(text, fraction) shows it on the opening card.
   *  Resolves when it has finished (or stopped). */
  async function transcribe(auto, busy) {
    const song = S.song; if (!song || txJob) return;
    const st = await api.txState();
    if (!st.installed) { txOffer(); return; }
    let finished; const done = new Promise(r => { finished = r; });
    txJob = { song, finished };
    $('busySkip').onclick = () => txEnd('Learning was skipped. Press Learn the song to learn it now.');
    const say = (html, chip, f) => {
      if (busy) busy(html.replace(/<[^>]+>/g, '').replace(/^Learning the song…\s*/, ''), f || 0);
      learnChip(chip);
      txBox(`<div class="tx-row"><div class="tx-text">${html}</div><button class="btn small" id="txStop">Stop</button></div>`); $('txStop').onclick = () => txEnd('Stopped. Press Learn the song to start again.');
    };
    say('<b>Learning the song…</b> getting it ready', 'Learning the song…');
    // Whisper listens to 16 kHz mono: the whole original song (lyrics are kept in the song's own time and follow the edits)
    const src = song.src, n = Math.ceil(src.duration * 16000);
    const off = new OfflineAudioContext(1, n, 16000), node = off.createBufferSource();
    node.buffer = src; node.connect(off.destination); node.start();
    const audio = (await off.startRendering()).getChannelData(0);
    if (S.song !== song || !txJob) { finished(); return done; }
    const total = Transcribe.chunkCount(src.duration);
    const w = txJob.worker = new Worker(st.fakeWorker || 'js/whisper-worker.mjs', { type: 'module' });
    const big = new Map(); let txT0 = 0;
    w.onmessage = ({ data: m }) => {
      if (S.song !== song) { txEnd(); return; }
      if (m.type === 'load') { big.set(m.file, m.progress); const v = [...big.values()], p = Math.round(v.reduce((a, x) => a + x, 0) / v.length); say(`<b>Learning the song…</b> loading the model ${p}%`, `Learning the song… ${p}%`, p / 100 * 0.15); }
      else if (m.type === 'listen') {
        // never past 99% (the last part finishes with the words), and a time left once a part or two is done
        const d = Math.min(m.done, m.total), f = Math.min(0.99, d / m.total);
        if (!d || !txT0) txT0 = performance.now();
        const per = d ? (performance.now() - txT0) / d / 1000 : 0, left = per * (m.total - d);
        const eta = d >= 1 && left > 20 ? `, about ${left < 90 ? Math.round(left / 10) * 10 + ' seconds' : Math.round(left / 60) + ' minute' + (Math.round(left / 60) > 1 ? 's' : '')} left` : '';
        say(`<b>Learning the song…</b> listening to the singing, part ${Math.min(d + 1, m.total)} of ${m.total}${eta}<progress max="${m.total}" value="${d}"></progress>`, `Learning the song… ${Math.round(f * 100)}%`, 0.15 + 0.85 * f);
      }
      else if (m.type === 'words') { if (busy) busyWords(m.text); }
      else if (m.type === 'error') txEnd(`<b>Learning the song stopped:</b> ${esc(m.error)}`);
      else if (m.type === 'done') {
        const lines = Transcribe.lines(m.chunks, src.duration);
        txEnd(lines.length ? '' : 'No singing was heard in this song, so its sections come from the music alone.');
        if (!lines.length) { if (!S.lyrics) { S.lyrics = { none: true, title: '', learned: true }; save(); showLyrics(); } return; }
        const f = S.found || {};
        useLyrics({ transcribed: true, artist: f.artist || '', title: f.title || '', lines, shift: 0, duration: src.duration, model: st.model });
        // the words find the song (and its timed lyrics, which then take their place)
        if (!S.found && !busy) findSong(auto);   // while the song opens, the Identifying step does this
      }
    };
    w.onerror = e => txEnd(`<b>The model couldn't start:</b> ${esc(e.message || 'unknown error')}`);
    w.postMessage({ type: 'run', model: st.model, device: st.device, dtype: st.dtype, external: st.external, audio, seconds: src.duration, chunks: total }, [audio.buffer]);
    return done;
  }
  function txEnd(msg) {
    if (txJob && txJob.worker) txJob.worker.terminate();
    const fin = txJob && txJob.finished; txJob = null; learnChip(''); if (fin) fin();
    if (msg) { txBox(`<div class="tx-row"><div>${msg}</div><button class="btn small" id="txBack">OK</button></div>`); $('txBack').onclick = txOffer; }
    else txOffer();
  }
  function lyricsTick(t) {
    if (!S.lyrPlaced || !S.lyrPlaced.length) return;
    let i = -1; for (let k = 0; k < S.lyrPlaced.length && S.lyrPlaced[k].t <= t + 0.05; k++) i = k;
    if (i === lyrNow) return; lyrNow = i;
    document.querySelectorAll('.lyr-line.now').forEach(b => b.classList.remove('now'));
    const b = i >= 0 && document.querySelector(`.lyr-line[data-i="${i}"]`); if (b) b.classList.add('now');
    // karaoke: the line being sung, big, with the next one under it; the list keeps the line in sight (only the list scrolls)
    const P = S.lyrPlaced, cur = i >= 0 ? P[i] : null, nx = P.slice(i + 1).find(p => p.text);
    const k = $('karaoke'), kn = $('kNow');
    k.hidden = !(cur && cur.text && playing);
    if (!k.hidden) {
      kn.textContent = cur.text; kn.classList.remove('in'); void kn.offsetWidth; kn.classList.add('in');
      $('kNext').textContent = nx ? 'Next: ' + nx.text : '';
    }
    if (b) { const list = $('lyrList'), top = b.offsetTop - list.offsetTop; if (top < list.scrollTop || top > list.scrollTop + list.clientHeight - b.offsetHeight) list.scrollTo({ top: Math.max(0, top - list.clientHeight / 3), behavior: 'smooth' }); }
  }
  $('lyrList').onclick = e => { const b = e.target.closest('.lyr-line'); if (b) { const p = S.lyrPlaced[+b.dataset.i]; play(Math.max(0, p.t - 0.3)); } };
  const nudge = dir => e => { if (!S.lyrics) return; S.lyrics.shift = Math.round(((S.lyrics.shift || 0) + dir * (e.shiftKey ? 1 : 0.1)) * 10) / 10; save(); placeLyrics(); showLyrics(); draw(); };
  $('lyrEarlier').onclick = nudge(-1); $('lyrLater').onclick = nudge(1);

  function fxApply(store = true) {
    if (!S.fx) return;
    if (fxLive) fxLive.apply(S.fx);
    if (store) save();
    fxShow();
  }
  // Controls built from the modules' own descriptions (name, unit, range, default), laid out as in the plugins:
  // the Audio Fixer's simple view (Weight, Air, Glue, Tone, Width, Volume; Clean, Smooth, Level) and its detailed
  // view (every band and tool), and Mid Verb's six knobs. Double-click a slider to put it back to its default.
  const fxCtl = [];
  const fmtVal = (p, v) => {
    if (p.flags & 8) return '';
    if (p.unit === 'dB') return `${v > 0.05 ? '+' : ''}${v.toFixed(1)} dB`;
    if (p.unit === 'Hz') return v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)} kHz` : `${Math.round(v)} Hz`;
    if (p.unit === 'ms') return `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`;
    if (p.unit === '%') return `${Math.round(v)}%`;
    if (p.unit === ':1') return `${v.toFixed(1)}:1`;
    if (p.unit === 's') return `${v.toFixed(1)} s`;
    return `${v > 0.5 ? '+' : ''}${Math.round(v)}`;
  };
  const ENUMS = { hum: ['Off', '50 Hz', '60 Hz'], lvl_tgt: ['-14 LUFS', '-16 LUFS', '-18 LUFS', '-23 LUFS'] };
  function fxControl(box, key, sym, label, hint, ends) {
    const mod = fxMods && fxModsReady[key]; if (!mod) return;
    const p = mod.params[mod.sym[sym]]; if (!p) return;
    const el = document.createElement('label'); el.className = 'fx-sl'; el.title = `${(hint || p.name).replace(/\.$/, '')}. Double-click for its default.`; el.dataset.sym = sym;
    const log = (p.flags & 1) && p.min > 0;
    const toPos = v => log ? Math.log(v / p.min) / Math.log(p.max / p.min) * 1000 : (v - p.min) / (p.max - p.min) * 1000;
    const fromPos = x => { const r = x / 1000; let v = log ? p.min * Math.pow(p.max / p.min, r) : p.min + r * (p.max - p.min);
      const st = p.unit === 'Hz' || p.unit === '%' || (p.unit === 'ms' && v >= 10) || p.unit === '' ? 1 : 0.1; return Math.round(v / st) * st; };
    const get = () => { const v = S.fx[key].v; return sym in v ? v[sym] : p.def; };
    const set = v => { S.fx[key].v[sym] = v; S.fx[key].on = true; fxApply(); };
    // a small moving picture of what it does (simple view and Mid Verb), then its name and value right above the slider
    const name = `${key}.${sym}`, pic = FxArt.has(name) ? '<canvas class="fx-art" aria-hidden="true"></canvas>' : '';
    el.classList.toggle('tile', !!pic);
    let refresh, art = null;
    if (p.flags & 8 || p.flags & 2) {
      const opts = ENUMS[sym] || ['Off', 'On'];
      el.innerHTML = `${pic}<span>${esc(label)}</span><output></output><select>${opts.map((o, i) => `<option value="${i}">${esc(o)}</option>`).join('')}</select>`;
      if (pic) art = FxArt.add(el.querySelector('canvas'), name);
      const sel = el.querySelector('select'); sel.onchange = () => set(+sel.value);
      refresh = () => { const i = Math.round(get()); sel.value = String(i); if (art) art.set(i / Math.max(1, opts.length - 1)); };
    } else {
      el.innerHTML = `${pic}<span>${esc(label)}</span><output></output><input type="range" min="0" max="1000" step="1">${ends ? `<div class="ends"><span>${ends[0]}</span><span>${ends[1]}</span></div>` : ''}`;
      if (pic) art = FxArt.add(el.querySelector('canvas'), name);
      const inp = el.querySelector('input'), out = el.querySelector('output');
      // the colour runs from the left, or from 0 in the middle where a setting goes both ways (Tone, Volume)
      const zero = !log && p.min < 0 && p.max > 0 ? toPos(0) / 1000 : 0;
      const paint = () => { const r = inp.value / 1000; inp.style.setProperty('--a', Math.min(r, zero)); inp.style.setProperty('--b', Math.max(r, zero)); };
      let held = false, glide = 0;
      const moveTo = to => { cancelAnimationFrame(glide); const from = +inp.value;
        // presets and double-clicks slide the cap over; small steps, hidden sliders and "reduce motion" go straight there
        if (Math.abs(to - from) < 8 || inp.offsetParent === null || matchMedia('(prefers-reduced-motion: reduce)').matches) { inp.value = to; paint(); return; }
        const t0 = performance.now(), step = () => { const q = Math.min(1, (performance.now() - t0) / 380); inp.value = from + (to - from) * (1 - Math.pow(1 - q, 3)); paint(); if (q < 1) glide = requestAnimationFrame(step); };
        glide = requestAnimationFrame(step); out.classList.remove('pop'); void out.offsetWidth; out.classList.add('pop'); };
      inp.onpointerdown = () => { cancelAnimationFrame(glide); held = true; el.classList.add('held'); };
      inp.onpointerup = inp.onpointercancel = inp.onlostpointercapture = () => { held = false; el.classList.remove('held'); };
      inp.oninput = () => { cancelAnimationFrame(glide); const r = inp.value / 1000, v = fromPos(+inp.value); out.textContent = fmtVal(p, v); paint(); if (art) { art.set(r); art.spark(r); } const was = held; held = true; set(v); held = was; };
      inp.ondblclick = () => { held = false; delete S.fx[key].v[sym]; fxApply(); };
      refresh = () => { const v = get(), to = toPos(v); out.textContent = fmtVal(p, v); if (held) return; moveTo(to); if (art) art.set(to / 1000); };
    }
    box.appendChild(el); fxCtl.push(refresh);
  }
  const fxRow = (box, n, title) => { const r = document.createElement('div'); r.className = `fx-row n${n}`; if (title) r.innerHTML = `<h4>${esc(title)}</h4>`; box.appendChild(r); return r; };
  const BAND_COL = ['#F2C200', '#E8508A', '#19A7BC', '#8F89FF'], BAND_NAME = ['Low', 'Low mid', 'High mid', 'High'];
  let fxModsReady = {};
  function buildFxControls(mods) {
    fxModsReady = mods;
    const simple = $('fxFixerSimple'), det = $('fxFixerDetail'), verb = $('fxVerbCtl');
    simple.innerHTML = det.innerHTML = verb.innerHTML = ''; fxCtl.length = 0; FxArt.clear('sound');
    let r = fxRow(simple, 6);
    fxControl(r, 'fixer', 'sub_amt', 'Weight', 'Deepens and fills out your bass');
    fxControl(r, 'fixer', 'air_amt', 'Air', 'Adds sparkle and air to your highs');
    fxControl(r, 'fixer', 'glue', 'Glue', 'Evens out loud and quiet parts');
    fxControl(r, 'fixer', 'tone', 'Tone', 'Tilts the overall balance', ['Darker', 'Brighter']);
    fxControl(r, 'fixer', 'width', 'Width', 'Spreads the stereo image');
    fxControl(r, 'fixer', 'output', 'Volume', 'Peaks are held under the ceiling');
    r = fxRow(simple, 4, 'Live tools');
    fxControl(r, 'fixer', 'clean', 'Clean', 'Removes rumble, hum and room noise');
    fxControl(r, 'fixer', 'smooth', 'Smooth', 'Softens harsh S sounds');
    fxControl(r, 'fixer', 'level', 'Level', 'Keeps your loudness on target');
    fxControl(r, 'fixer', 'lvl_tgt', 'Level target', 'The loudness Level aims for');
    r = fxRow(det, 9);
    fxControl(r, 'fixer', 'input', 'Input', 'Gain into the Fixer');
    fxControl(r, 'fixer', 'sub_freq', 'Weight from', 'The bass Weight builds on');
    fxControl(r, 'fixer', 'depth', 'Depth', 'Bass harmonics for small speakers');
    fxControl(r, 'fixer', 'air_freq', 'Air from', 'The highs Air builds on');
    fxControl(r, 'fixer', 'xover1', 'Split 1', 'Between the low and low-mid bands');
    fxControl(r, 'fixer', 'xover2', 'Split 2', 'Between the low-mid and high-mid bands');
    fxControl(r, 'fixer', 'xover3', 'Split 3', 'Between the high-mid and high bands');
    fxControl(r, 'fixer', 'ceiling', 'Ceiling', 'Peaks never go above this');
    fxControl(r, 'fixer', 'limiter', 'Limiter', 'The Fixer\'s own peak limiter');
    const bands = document.createElement('div'); bands.className = 'fx-bands'; det.appendChild(bands);
    for (let b = 1; b <= 4; b++) {
      const col = document.createElement('div'); col.className = 'fx-band'; col.style.setProperty('--bc', BAND_COL[b - 1]);
      col.innerHTML = `<h4>${BAND_NAME[b - 1]}</h4><div class="fx-gr" title="How much this band is being turned down right now"><i data-gr="gr${b}"></i></div>`;
      bands.appendChild(col);
      fxControl(col, 'fixer', `b${b}_thr`, 'Threshold'); fxControl(col, 'fixer', `b${b}_ratio`, 'Ratio');
      fxControl(col, 'fixer', `b${b}_att`, 'Attack'); fxControl(col, 'fixer', `b${b}_rel`, 'Release');
      fxControl(col, 'fixer', `b${b}_gain`, 'Level'); fxControl(col, 'fixer', `b${b}_width`, 'Width');
    }
    r = fxRow(det, 6, 'Live tools');
    fxControl(r, 'fixer', 'lowcut', 'Low cut', 'Takes out rumble below this');
    fxControl(r, 'fixer', 'hum', 'Hum', 'Mains hum to remove');
    fxControl(r, 'fixer', 'gate_thr', 'Gate opens at', 'Quieter than this is room noise');
    fxControl(r, 'fixer', 'gate_rel', 'Gate release', 'How gently the gate closes');
    fxControl(r, 'fixer', 'deess', 'S sounds at', 'Where Smooth listens for S sounds');
    fxControl(r, 'fixer', 'lvl_spd', 'Level speed', 'How fast Level follows the song');
    r = fxRow(verb, 6);
    fxControl(r, 'verb', 'mix', 'Mix', 'How much reverb you hear');
    fxControl(r, 'verb', 'length', 'Length', 'How long it rings out');
    fxControl(r, 'verb', 'predelay', 'Pre-delay', 'Gap before it starts');
    fxControl(r, 'verb', 'width', 'Width', 'Stereo spread of the reverb');
    fxControl(r, 'verb', 'lowcut', 'Low cut', 'Keeps the bass out of the reverb');
    fxControl(r, 'verb', 'highcut', 'High cut', 'Darker or brighter reverb');
    $('fxPreset').innerHTML = '<option value="">Your own settings</option>' + Effects.FIXER_PRESETS.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    $('fxVerbPreset').innerHTML = '<option value="">Your own settings</option>' + Effects.VERB_PRESETS.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    fxShow();
  }
  function fxShow() {
    if (!S.fx) return;
    $('fxFixerOn').checked = S.fx.fixer.on; $('fxVerbOn').checked = S.fx.verb.on;
    $('fxFixer').classList.toggle('off', !S.fx.fixer.on); $('fxVerb').classList.toggle('off', !S.fx.verb.on);
    $('chFixer').classList.toggle('on', !!S.fx.fixer.on); $('chVerb').classList.toggle('on', !!S.fx.verb.on);
    if (fxModsReady.fixer) {
      for (const [key, sel, desc, list] of [['fixer', 'fxPreset', 'fxPresetDesc', Effects.FIXER_PRESETS], ['verb', 'fxVerbPreset', 'fxVerbPresetDesc', Effects.VERB_PRESETS]]) {
        const id = Effects.presetOf(key, fxModsReady[key], S.fx[key]), pr = list.find(q => q.id === id);
        $(sel).value = id; $(desc).textContent = pr ? pr.desc : '';
      }
    }
    fxCtl.forEach(f => f());
    $('fxInfo').innerHTML = fxError ? `<b>The effects couldn't start:</b> ${esc(fxError)}` : Effects.anyOn(S.fx) ? 'On: heard while playing, and put into the saved song.' : 'Off: the saved song is the music as it is.';
  }
  setInterval(() => { // gain reduction per band, while playing
    if (!playing || !fxLive || $('fxFixerDetail').hidden) return;
    document.querySelectorAll('[data-gr]').forEach(i => { i.style.width = `${Math.min(100, (fxLive.meters[i.dataset.gr] || 0) / 12 * 100)}%`; });
  }, 100);
  $('fxView').onclick = e => { const b = e.target.closest('button'); if (!b) return; const d = b.dataset.v === 'detail';
    $('fxFixerSimple').hidden = d; $('fxFixerDetail').hidden = !d; [...$('fxView').children].forEach(x => x.classList.toggle('on', x === b)); };
  $('fxFixerOn').onchange = e => { S.fx.fixer.on = e.target.checked; fxApply(); };
  $('fxVerbOn').onchange = e => { S.fx.verb.on = e.target.checked; fxApply(); };
  $('fxPreset').onchange = e => { if (!e.target.value) return fxShow(); S.fx.fixer = Effects.applyPreset('fixer', S.fx.fixer, e.target.value); fxApply(); };
  $('fxVerbPreset').onchange = e => { if (!e.target.value) return fxShow(); S.fx.verb = Effects.applyPreset('verb', S.fx.verb, e.target.value); fxApply(); };
  const cmp = on => { $('fxCompare').classList.toggle('held', on); if (fxLive) fxLive.compare(on); };
  $('fxCompare').onpointerdown = e => { e.preventDefault(); $('fxCompare').setPointerCapture(e.pointerId); cmp(true); };
  $('fxCompare').onpointerup = $('fxCompare').onpointercancel = () => cmp(false);

  // ---------- fit to a length ----------
  let fitOptions = [], fitIdx = 0;
  function parseTime(v) { const m = String(v).trim().match(/^(\d+)(?::(\d{1,2}(?:\.\d*)?))?$/); if (!m) return NaN; return m[2] == null ? +m[1] : +m[1] * 60 + +m[2]; }
  function makeFit() {
    const target = parseTime($('fitTime').value);
    if (!(target > 5)) { $('fitInfo').innerHTML = '<b>Type a time like 2:30.</b>'; return; }
    fitOptions = Sections.fit(S.srcMap, S.chroma, S.sections, S.song.src.duration, target, { max: 4, judge: theoryCost }); fitIdx = 0;
    if (!fitOptions.length) { $('fitInfo').innerHTML = '<b>No good fit.</b> Try a time closer to the song\'s length.'; return; }
    useFit(0);
  }
  function useFit(k) {
    const o = fitOptions[k]; if (!o) return; fitIdx = k;
    applyEdit(() => Edit.cloneEdit(o.edit), `fit to ${$('fitTime').value.trim()}`);
    S.view.zoom = ZOOMS.length - 1; S.view.start = 0; refresh();
  }
  function showFit() {
    const el = $('fitList'); el.innerHTML = '';
    fitOptions.forEach((o, k) => {
      const b = document.createElement('button'); b.className = 'btn fit-opt' + (JSON.stringify(o.edit) === JSON.stringify(S.edit) ? ' lit' : '');
      b.innerHTML = `<b class="mono">${fmt(o.length, 0)}</b><span>${o.about}${o.bad ? '. <em>One join may not sound right.</em>' : ''}</span>`;
      b.onclick = () => useFit(k); el.appendChild(b);
    });
    $('fitInfo').innerHTML = fitOptions.length ? `${fitOptions.length} way${fitOptions.length > 1 ? 's' : ''} to fit, best first. Each starts again from the whole song; undo brings back your own edits.` : 'Type a run time and the app makes the cuts: whole sections and 8-counts, on the beat, keeping the key.';
  }
  function undo() { const u = S.undo.pop(); if (!u) return; S.redo.push({ src: S.srcMap, edit: S.edit, sections: S.sections, secAuto: S.secAuto, label: u.label }); S.srcMap = u.src; S.edit = u.edit; S.sections = u.sections; S.secAuto = u.secAuto || 0; S.sel = null; S.mode = null; after(now()); }
  function redo() { const r = S.redo.pop(); if (!r) return; S.undo.push({ src: S.srcMap, edit: S.edit, sections: S.sections, secAuto: S.secAuto, label: r.label }); S.srcMap = r.src; S.edit = r.edit; S.sections = r.sections; S.secAuto = r.secAuto || 0; S.sel = null; S.mode = null; after(now()); }
  const srcBeat = i => S.srcIndex[Math.max(0, Math.min(S.srcIndex.length - 1, i))];
  const fixes = {
    one: () => S.pick >= 0 && apply(m => Counts.setOne(m, srcBeat(S.pick)), '"This is the 1"'),
    restart: () => S.pick >= 0 && apply(m => Counts.restartHere(m, srcBeat(S.pick)), '"Restart the count"'),
    double: () => apply(Counts.doubleTime, 'double time'),
    half: () => apply(Counts.halfTime, 'half time'),
    steady: () => apply(m => S.sel ? Counts.steadyTempo(m, srcBeat(S.sel.a), Math.min(m.beats.length - 1, srcBeat(S.sel.b) + 1)) : Counts.steadyTempo(m), 'steady tempo'),
    reset: () => apply(() => Counts.clone(S.detected), 'back to the first mapping'),
  };

  // ---------- editing ----------
  /** The selection in edited seconds: from its first beat to the beat after it (a selection at the very start or
   *  end takes the lead-in or the tail with it). */
  function selRange(sel = S.sel) {
    const B = S.map.beats;
    return [sel.a === 0 ? 0 : B[sel.a], sel.b + 1 < B.length ? B[sel.b + 1] : S.song.duration];
  }
  const counts = n => `${n} count${n === 1 ? '' : 's'}`;
  const edits = {
    cut: () => { if (!S.sel) return; const [a, b] = selRange(); applyEdit(e => Edit.cut(e, a, b), `cut ${counts(S.sel.b - S.sel.a + 1)}`); },
    repeat: () => {
      if (!S.sel) return; const [a, b] = selRange(), n = S.sel.b - S.sel.a + 1, sel = { a: S.sel.b + 1, b: S.sel.b + n };
      applyEdit(e => Edit.repeat(e, a, b), `repeat ${counts(n)}`); S.sel = sel.b < S.map.beats.length ? sel : null; refresh();
    },
    fade: () => { if (!S.sel) return; const [a, b] = selRange(); applyEdit(e => Edit.fadeEnding(e, a, b), 'fade-out ending'); },
    fadeIn: () => { if (!S.sel) return; const [a, b] = selRange(); const n = S.sel.b - S.sel.a + 1; applyEdit(e => Edit.fadeStart(e, a, b), 'fade-in start'); S.sel = { a: 0, b: Math.min(n, S.map.beats.length) - 1 }; refresh(); },
    volume: db => { if (!S.sel) return; const [a, b] = selRange(), cur = Edit.volAt(S.edit.vol, Edit.toSource(S.edit, (a + b) / 2));
      const next = Math.max(-12, Math.min(9, Math.round(cur + db))), keep = { ...S.sel }; applyEdit(e => Edit.setVolume(e, a, b, next), `${db > 0 ? 'louder' : 'quieter'} (${next > 0 ? '+' : ''}${next} dB)`); S.sel = keep; refresh(); flash(`That part is now ${next === 0 ? 'back to its own level' : `${Math.abs(next)} dB ${next > 0 ? 'louder' : 'quieter'}`}.`); },
    move: () => { if (!S.sel) return; S.mode = S.mode === 'move' ? null : 'move'; refresh(); },
    word: () => { S.mode = S.mode === 'word' ? null : 'word'; S.word = null; S.sel = null; if (S.mode === 'word' && S.view.zoom > 2) { S.view.zoom = 1; S.view.start = now() - span() / 2; viewClamp(); } refresh(); },
    blur: type => {
      if (!S.word) return; const { a, b } = S.word;
      // the patch comes from the same spot one eight (or six) before, or after when there's none before
      let from = null;
      if (type === 'patch') { const s0 = Edit.toSource(S.edit, a), B = S.srcMap.beats, P = S.lay.P, i = Counts.nearestBeat(S.srcMap, s0);
        from = i - P >= 0 ? s0 + B[i - P] - B[i] : i + P < B.length ? s0 + B[i + P] - B[i] : null; }
      const keep = { ...S.word };
      applyEdit(e => Edit.setBlur(e, a, b, type, from), `${Edit.BLUR[type].name.toLowerCase()} on a word`);
      S.mode = 'word'; S.word = keep; S.wordType = type; showWordBox(); refresh(); play(Math.max(0, a - 1.5));
    },
    unblur: () => { if (!S.word) return; const { a, b } = S.word; applyEdit(e => Edit.setBlur(e, a, b, null), 'uncover the word'); S.word = null; S.mode = null; showWordBox(); refresh(); },
    moveTo: i => {   // put the selection before beat i (i = beats.length: at the very end)
      const [a, b] = selRange(), B = S.map.beats, t = i >= B.length ? S.song.duration : i === 0 ? 0 : B[i];
      if (t > a + 1e-6 && t < b - 1e-6) { S.mode = null; refresh(); return; }
      const n = S.sel.b - S.sel.a + 1, startAt = t >= b ? i - n : i;
      applyEdit(e => Edit.move(e, a, b, t), `move ${counts(n)}`);
      if (startAt >= 0 && startAt + n - 1 < S.map.beats.length) { S.sel = { a: startAt, b: startAt + n - 1 }; refresh(); }
    },
    original: () => applyEdit(() => Edit.whole(S.song.src.duration), 'back to the original song'),
    another: () => {
      const bad = S.checks.filter((c, q) => c.clash || c.jump || weakJoin((S.theory || [])[q])); if (!bad.length) return;
      const t = now(), c = bad.find(b => b.t >= t - 3) || bad[0];
      const one = e => Theory.joins(S.srcMap, S.chords, S.keys, e, S.secList, srcLyrics())[c.index - 1];
      const before = one(S.edit);
      let alt = Keys.anotherSpot(S.srcMap, S.chroma, S.edit, c.index, [], { cost: e => one(e).penalty });
      if (alt && !(c.clash || c.jump) && before && one(alt.edit).penalty >= before.penalty) alt = null;
      if (!alt) { flash(`No better spot within 4 ${S.lay.P === 6 ? 'six' : 'eight'}s of the join at ${fmt(c.t, 0)}. Undo it, or pick another place.`); return; }
      applyEdit(() => alt.edit, `move the join ${Math.abs(alt.shift)} ${S.lay.P === 6 ? 'six' : 'eight'}${Math.abs(alt.shift) > 1 ? 's' : ''} ${alt.shift > 0 ? 'later' : 'earlier'}`);
      const j = S.joins[c.index - 1]; if (j) { S.view.start = j.t - span() / 2; viewClamp(); play(Math.max(0, j.t - 2.5)); }
    },
  };
  /** Where a move would put the selection, for a click at edited time t: before the nearest 1 (or the nearest beat). */
  function dropAt(t) {
    const B = S.map.beats, snap = $('chkSnap').checked;
    if (t >= S.song.duration - 0.05 || (B.length && t > B[B.length - 1] + 0.25 * (B[B.length - 1] - B[B.length - 2]))) {
      if (!snap || S.lay.count[B.length - 1] === S.lay.P) return B.length;
    }
    let best = -1, bd = Infinity;
    for (let i = 0; i <= B.length; i++) {
      if (snap && i < B.length && S.lay.count[i] !== 1) continue;
      const ti = i < B.length ? B[i] : S.song.duration, dd = Math.abs(ti - t);
      if (dd < bd) { bd = dd; best = i; }
    }
    return best;
  }
  let joinIdx = -1;
  function hearJoin() {
    if (!S.joins.length) return;
    const t = now(), next = S.joins.findIndex(j => j.t > t + 2.6);
    joinIdx = next >= 0 ? next : 0;
    const j = S.joins[joinIdx], sp = span(); S.view.start = j.t - sp / 2; viewClamp();
    play(Math.max(0, j.t - 2.5));
  }
  // how strong the bass, middle and highs are right now (0 to 1), for the controls' pictures
  let bufC = null;
  const liveBands = () => { const n = anPost.frequencyBinCount; if (!bufC) bufC = new Uint8Array(n); anPost.getByteFrequencyData(bufC);
      const avg = (lo, hi) => { const q = ctx.sampleRate / 2 / n, a = Math.floor(lo / q), b = Math.min(n - 1, Math.ceil(hi / q)); let s = 0; for (let i = a; i <= b; i++) s += bufC[i]; return s / (b - a + 1) / 255; };
      const bass = avg(40, 140), mid = avg(300, 2500), high = avg(5000, 11000); return { bass: bass * bass, mid, high, level: (bass + mid) / 2 }; };
  // ---------- the Sound tab's live spectrum ----------
  let scopeOn = false;
  function fxScope() {
    if (scopeOn) return; scopeOn = true;
    const cvs = $('fxScope'), g = cvs.getContext('2d');
    let bufA = null, bufB = null, last = 0, peakHold = null;
    const css = getComputedStyle(document.documentElement), cA = css.getPropertyValue('--tape-3').trim() || '#19A7BC', cB = css.getPropertyValue('--tape-6').trim() || '#9A6BF7';
    const frame = now => {
      if (!scopeOn) return;
      if ($('fxScopeBox').offsetParent === null) { scopeOn = false; return; }   // the tab was left
      requestAnimationFrame(frame);
      if (now - last < 33) return; last = now;
      const d = Math.min(2, devicePixelRatio || 1), W = cvs.clientWidth, H = cvs.clientHeight;
      if (cvs.width !== Math.round(W * d) || cvs.height !== Math.round(H * d)) { cvs.width = Math.round(W * d); cvs.height = Math.round(H * d); }
      g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H);
      // grid: octaves and 12 dB lines
      const fx = f => Math.log(f / 30) / Math.log(18000 / 30) * W, dy = db => H * (1 - (db + 92) / 80);
      g.strokeStyle = 'rgba(255,255,255,.05)'; g.lineWidth = 1; g.fillStyle = 'rgba(151,160,184,.55)'; g.font = '10px ' + (css.getPropertyValue('--f-mono') || 'monospace');
      for (const f of [60, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]) { const x = Math.round(fx(f)) + 0.5; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); g.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), x + 3, H - 4); }
      for (let db = -84; db <= -12; db += 12) { const y = Math.round(dy(db)) + 0.5; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
      const live = playing && anPost;
      FxArt.frame(now, live ? liveBands() : null);
      $('fxScopeHint').hidden = !!live;
      if (!live) { $('fxChain').classList.remove('live'); return; }
      $('fxChain').classList.add('live');
      const sr = ctx.sampleRate, n = anPost.frequencyBinCount;
      if (!bufA || bufA.length !== n) { bufA = new Float32Array(n); bufB = new Float32Array(n); peakHold = new Float32Array(Math.ceil(W)).fill(-120); }
      const usePre = !!fxLive && (S.fx.fixer.on || S.fx.verb.on);
      if (usePre) anPre.getFloatFrequencyData(bufA); anPost.getFloatFrequencyData(bufB);
      // each point: the power over a 1/6 octave around it (smooth at the bottom, where bins are wide, and the top),
      // tilted 4.5 dB an octave so music looks about level
      const binOf = f => f / (sr / 2) * n;
      const curve = buf => { const pts = []; for (let x = 0; x <= W; x += 3) { const f = 30 * Math.pow(18000 / 30, x / W);
        const a = binOf(f / 1.0595), b = binOf(f * 1.0595); let pw = 0, c = 0;
        if (b - a < 1) { const i = Math.min(n - 2, Math.floor(binOf(f))), t = binOf(f) - i; pw = Math.pow(10, buf[i] / 10) * (1 - t) + Math.pow(10, buf[i + 1] / 10) * t; c = 1; }
        else for (let k = Math.max(0, Math.floor(a)); k <= Math.min(n - 1, Math.ceil(b)); k++) { pw += Math.pow(10, buf[k] / 10); c++; }
        const v = 10 * Math.log10(pw / Math.max(1, c) + 1e-13);
        pts.push([x, Math.max(0, Math.min(H, dy(v + 4.5 * Math.log2(f / 1000))))]); } return pts; };
      const after = curve(bufB);
      // what you hear: a glowing filled curve in the two module colours
      const grad = g.createLinearGradient(0, 0, W, 0); grad.addColorStop(0, cA); grad.addColorStop(1, cB);
      g.beginPath(); g.moveTo(0, H); after.forEach(([x, y]) => g.lineTo(x, y)); g.lineTo(W, H); g.closePath();
      const fill = g.createLinearGradient(0, 0, 0, H); fill.addColorStop(0, 'rgba(154,107,247,.5)'); fill.addColorStop(0.6, 'rgba(25,167,188,.16)'); fill.addColorStop(1, 'rgba(25,167,188,.03)');
      g.fillStyle = fill; g.fill();
      g.beginPath(); after.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y));
      g.strokeStyle = grad; g.lineWidth = 2; g.shadowColor = cB; g.shadowBlur = 12; g.stroke(); g.shadowBlur = 0;
      // the peaks fall back slowly
      after.forEach(([x, y], i) => { const v = H - y; peakHold[i] = Math.max(v, (peakHold[i] || 0) - 1.2); });
      g.fillStyle = 'rgba(233,236,245,.55)'; after.forEach(([x], i) => g.fillRect(x - 1, H - peakHold[i] - 1, 2, 1.5));
      // the song as it is: a thin grey line
      if (usePre) { const before = curve(bufA); g.beginPath(); before.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.strokeStyle = 'rgba(233,236,245,.45)'; g.lineWidth = 1.2; g.setLineDash([4, 3]); g.stroke(); g.setLineDash([]); }
    };
    requestAnimationFrame(frame);
  }
  // ---------- steps (tabs) ----------
  const TABS = ['counts', 'song', 'edit', 'sound', 'save'];
  function showTab(name) {
    if (!TABS.includes(name)) name = 'counts';
    document.querySelectorAll('#tabs button').forEach(b => { const on = b.dataset.tab === name; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    document.querySelectorAll('.tab-page').forEach(p => { p.hidden = p.dataset.tab !== name; });
    S.tab = name; if (S.map) editGuide();
    if (name === 'save') showSaveWhat();
    if (name === 'sound') fxScope();
  }
  document.querySelector('.savep').addEventListener('click', e => { const b = e.target.closest('button'); if (b) lastSaveBtn = b; }, true);
  $('tabs').onclick = e => { const b = e.target.closest('button[data-tab]'); if (b) showTab(b.dataset.tab); };
  // the studio step bar (shared kit): Music, Dance, Practise, Show
  if (window.SIMotion && $('studioSteps')) {
    document.documentElement.classList.add('si-studio');
    $('studioSteps').append(SIMotion.stepBar('music', {
      music:    { text: "You're here: step 1 of 4. Open a song, cut it to length and make it sound right." },
      dance:    { text: 'Save a .dance, then open it in the Choreography Workbook to make the counts, notes and formations.', label: 'Go to Save', run: () => showTab('save') },
      practise: { text: 'Dancers practise in SI Class Player from a practice copy made in the Workbook.' },
      show:     { text: 'On the night, Recital Show Player plays each number from its show copy, made in the Workbook.' }
    }));
  }

  // ---------- saving ----------
  let lastSaveBtn = null;
  const saveNote = html => {
    $('saveInfo').innerHTML = html;
    // a saved file gets a little party: sparkle from the button that saved it, and its card flashes
    if (/^(Saved|Sent)/.test(html) && lastSaveBtn && S.tab === 'save') {
      burst(lastSaveBtn); const c = lastSaveBtn.closest('.save-card, .save-more');
      if (c) { c.classList.remove('saved'); void c.offsetWidth; c.classList.add('saved'); }
    }
  };
  const baseName = () => S.song.name.replace(/\.[^.]+$/, '');
  const sizeText = n => n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`;
  /** The finished song: the edit, at the chosen speed, through the effects that are on. */
  async function renderFinal() {
    const edited = !Edit.isWhole(S.edit, S.song.src.duration), sr = S.song.src.sampleRate, r = rate(), sped = Math.abs(r - 1) > 0.001;
    let ch = S.song.rendered, polished = Effects.anyOn(S.fx);
    if (sped) {
      saveNote(`Changing the speed to ${Math.round(r * 100)}%…`);
      ch = await Effects.stretchOffline(ch, sr, r, STRETCH);
    }
    if (polished) {
      saveNote('Putting in the effects…');
      try { ch = await Effects.render(await fxModules(), ch, sr, S.fx, WORKLET); }
      catch (e) { alertNote(`The effects couldn't be put in (${e.message}); saving without them.`); polished = false; }
    }
    const tag = `${edited ? ' (edited)' : ''}${sped ? ` (${Math.round(r * 100)}%)` : ''}${polished ? ' (polished)' : ''}`;
    return { ch, sr, r, edited, sped, polished, tag };
  }
  /** The "sound already processed" note (DANCE-FORMAT.md): which of Audio Fixer and Mid Verb are in the saved music,
   *  with the preset used, so the players don't add them a second time. null when neither is. */
  function processedNote(f) {
    if (!f.polished) return null;
    const preset = (sel, on) => { if (!on) return undefined; const o = $(sel).selectedOptions[0]; return o && o.value && o.value !== 'fresh' ? o.textContent.trim() : true; };
    const n = { fixer: preset('fxPreset', S.fx.fixer.on), verb: preset('fxVerbPreset', S.fx.verb.on) };
    if (!n.fixer) delete n.fixer; if (!n.verb) delete n.verb;
    return n.fixer || n.verb ? { ...n, by: 'si-music-editor', version: appVersion } : null;
  }
  const wavOf = f => { const n = processedNote(f); return Edit.encodeWav(f.ch, f.sr, 24, n ? { comment: 'SI_PROCESSED=' + JSON.stringify(n) } : {}); };
  /** What will be saved, in a line. */
  function showSaveWhat() {
    if (!S.song) return;
    const r = rate(), fx = [];
    const pname = (sel, on, label) => { if (!on) return; const o = $(sel).selectedOptions[0]; fx.push(label + (o && o.value && o.value !== 'fresh' && o.value !== '' ? ` (${o.textContent})` : '')); };
    pname('fxPreset', S.fx.fixer.on, 'Audio Fixer'); pname('fxVerbPreset', S.fx.verb.on, 'Mid Verb');
    const pill = (t, c = '') => `<span class="sw ${c}">${esc(t)}</span>`;
    $('saveWhat').innerHTML = `The finished song: ${pill(fmt(S.song.duration / r, 0), 'len')}${Edit.isWhole(S.edit, S.song.src.duration) ? '' : pill('edited', 'ed')}${Math.abs(r - 1) > 0.001 ? pill(`${Math.round(r * 100)}% speed`, 'sp') : ''}${fx.length ? fx.map(x => pill(x, 'fx')).join('') : pill('no effects')}`;
  }
  const guard = fn => async () => { if (!S.song || saving) return; saving = true; try { await fn(); } catch (e) { alertNote(`Not saved: ${e.message}`); saveNote(''); } finally { saving = false; } };
  let saving = false, mp3Mod = null, appVersion = '';
  api.info().then(i => { appVersion = i.version; $('appVer').textContent = 'v' + i.version; $('appVer').title = `SI Music Editor ${i.version}`; }).catch(() => {});
  const keyNames = () => S.keys && S.keys.song >= 0 ? { name: Keys.keyName(S.keys.song), short: Keys.short(S.keys.song).replace('♯', '#').replace('♭', 'b') } : null;
  async function mp3Bytes(f) {
    mp3Mod = mp3Mod || WebAssembly.compile(new Uint8Array(await api.fxModule('si-mp3.wasm')));
    const t = Counts.tempo(S.map), k = keyNames(), found = S.found || {};
    // a true-peak limit at -1 dBTP first: an MP3 decoder rebuilds the waves between samples, and a song levelled to 98%
    // would clip there. LAME gets the float audio as it is (no dither: it has no fixed bit depth to dither to)
    const safe = Mp3.truePeak(f.ch, f.sr, -1).channels;
    const note = processedNote(f);
    const mp3 = await Mp3.encode(await mp3Mod, safe, f.sr, { kbps: 320, quality: 0,
      tags: { TIT2: found.title || baseName(), TPE1: found.artist || '', TALB: found.album || '', TBPM: t.bpm ? Math.round(t.bpm * f.r) : '', TKEY: k ? k.short : '', COMM: 'Edited with SI Music Editor' },
      onProgress: p => { saveNote(`Making the MP3… ${Math.round(p * 100)}%`); return new Promise(res => setTimeout(res, 0)); } });
    return note ? Mp3.addTxxx(mp3, 'SI_PROCESSED', JSON.stringify(note)) : mp3;
  }
  const saveSong = guard(async () => {
    const f = await renderFinal();
    saveNote('Writing the WAV file…');
    const where = await api.saveWav(`${baseName()}${f.tag}.wav`, wavOf(f));
    saveNote(where ? `Saved <b>${esc(where.split(/[\\/]/).pop())}</b> (24-bit WAV).` : '');
  });
  const saveMp3 = guard(async () => {
    showTab('save');
    const f = await renderFinal(), bytes = await mp3Bytes(f);
    const r = await api.saveFile('mp3', `${baseName()}${f.tag}.mp3`, { bytes });
    saveNote(r ? `Saved <b>${esc(r.path.split(/[\\/]/).pop())}</b> (${sizeText(r.size)}, MP3 320 kbps).` : '');
  });
  /** The .dance file's contents for the finished song f (music inside as WAV or MP3). */
  async function danceFile(f, kind, mp3) {
    const bytes = kind === 'mp3' ? mp3 || await mp3Bytes(f) : wavOf(f);
    const found = S.found || {}, title = found.title || baseName(), k = keyNames(), fx = [];
    if (S.fx.fixer.on) fx.push('SI Audio Fixer'); if (S.fx.verb.on) fx.push('SI Mid Verb');
    const runs = secRuns().map(r => ({ name: S.secList[r.k] ? S.secList[r.k].name : 'Section', label: S.secList[r.k] ? S.secList[r.k].label : '', a: r.a }));
    // one id per song, kept with the song: the Workbook and the players update the dance they have when it's saved again
    if (!S.danceUid) { S.danceUid = 'sme-' + (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2, 14)); save(); }
    const data = Dance.project({ uid: S.danceUid, map: S.map, rate: f.r, title, artist: found.artist || '', audioName: `${title}${f.tag}.${kind}`, duration: f.ch[0].length / f.sr,
      channels: f.ch, runs, lyrics: S.lyrPlaced || [], key: k, version: appVersion, effects: fx.join(', '), source: S.song.name, processed: processedNote(f) });
    return { kind: 'dance', name: `${title}${f.tag}.dance`, data, audio: { ext: kind, bytes } };
  }
  const saveDance = guard(async () => {
    showTab('save');
    const f = await renderFinal(), kind = $('danceAudio').value === 'mp3' ? 'mp3' : 'wav';
    const df = await danceFile(f, kind), data = df.data;
    saveNote('Writing the .dance file…');
    const r = await api.saveFile('dance', df.name, { data, audio: df.audio });
    saveNote(r ? `Saved <b>${esc(r.path.split(/[\\/]/).pop())}</b>${r.where ? ` in ${esc(r.where)}` : ''} (${sizeText(r.size)}): ${data.project.bpm} BPM, ${data.si.eights.length} eights, ${data.project.sections.length} sections${data.si.lyrics.length ? `, ${data.si.lyrics.length} lyric lines` : ''}.` : '');
  });
  /** The project: where the song is and everything done to it. The music file is never changed. */
  const projectData = () => ({ app: 'si-music-editor', kind: 'project', format: 1, saved: new Date().toISOString(), version: appVersion,
      song: { path: S.song.path, name: S.song.name, hash: S.song.hash, duration: S.song.src.duration },
      state: { engine: S.engine, note: S.note, map: S.srcMap, detected: S.detected, edit: S.edit, sections: S.sections, secAuto: S.secAuto, found: S.found, fx: S.fx, lyrics: S.lyrics, speed: S.speed, danceUid: S.danceUid } });
  /** Save the .dance file and open it in the Choreography Workbook (the app the computer opens .dance files with). */
  const sendWorkbook = guard(async () => {
    showTab('save');
    const f = await renderFinal(), df = await danceFile(f, $('danceAudio').value === 'mp3' ? 'mp3' : 'wav');
    saveNote('Writing the .dance file for the Choreography Workbook…');
    const w = await api.outWrite('', [df]), file = w.files[0].path;
    const err = await api.outOpen(file);
    S.lastSent = file;
    saveNote(err ? `<b>Saved, but it didn't open:</b> is the Choreography Workbook installed? The file is <b>${esc(file)}</b>. <button class="btn small" id="sentShow">Show the file</button> <button class="btn small" id="getWorkbook">Get the Choreography Workbook</button>`
      : `Sent to the Choreography Workbook: <b>${esc(file.split(/[\\/]/).pop())}</b> (${sizeText(w.files[0].size)}), also kept in ${esc(w.dir)}.`);
    const sh = $('sentShow'); if (sh) sh.onclick = () => api.outShow(file);
    const gw = $('getWorkbook'); if (gw) gw.onclick = () => api.openLink('https://github.com/leeerickson/Choreography-Workbook/releases/latest');
  });
  /** Email: the picked formats are written to a folder, then sent from the computer's email (see main.js out:mail). */
  const SEND_KINDS = { mp3: 'MP3', dance: '.dance', wav: 'WAV', counts: 'Counts text', project: 'Project' };
  const sendMail = guard(async () => {
    const pick = [...document.querySelectorAll('#sendKinds input:checked')].map(x => x.value);
    if (!pick.length) { $('sendInfo').innerHTML = '<b>Pick at least one kind of file to send.</b>'; return; }
    const to = $('sendTo').value.trim();
    if (to && !to.split(/[,;\s]+/).filter(Boolean).every(a => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a))) { $('sendInfo').innerHTML = '<b>That email address doesn\'t look right.</b> You can also leave it empty and fill it in in your email.'; return; }
    const f = await renderFinal(), files = [], found = S.found || {}, title = found.title || baseName();
    let mp3 = null;
    if (pick.includes('mp3') || (pick.includes('dance') && $('sendDanceMp3').checked)) { mp3 = await mp3Bytes(f); }
    $('sendInfo').textContent = 'Getting the files ready…';
    if (pick.includes('mp3')) files.push({ kind: 'mp3', name: `${baseName()}${f.tag}.mp3`, bytes: mp3 });
    if (pick.includes('dance')) files.push(await danceFile(f, $('sendDanceMp3').checked ? 'mp3' : 'wav', mp3));
    if (pick.includes('wav')) files.push({ kind: 'wav', name: `${baseName()}${f.tag}.wav`, bytes: wavOf(f) });
    if (pick.includes('counts')) files.push({ kind: 'text', name: `${baseName()} counts.txt`, text: countsText() });
    if (pick.includes('project')) files.push({ kind: 'project', name: `${baseName()}.simusic`, data: projectData() });
    const w = await api.outWrite(`To send/${title}`, files), total = w.files.reduce((a, x) => a + x.size, 0);
    const note = $('sendMsg').value.trim();
    const body = `${note ? note + '\n\n' : ''}${title}${found.artist ? ' by ' + found.artist : ''}, ${fmt(f.ch[0].length / f.sr, 0)}.\nAttached: ${w.files.map(x => x.path.split(/[\\/]/).pop()).join(', ')}.\n\nMade with SI Music Editor.`;
    const r = await api.outMail({ to, subject: `${title}: music for class`, body, files: w.files.map(x => x.path) });
    S.lastSend = { to, files: w.files, dir: w.dir, how: r.how };
    const big = total > 20 * 1048576 ? ` <b>That's ${sizeText(total)}:</b> many email services stop at 20 to 25 MB, so send the MP3 or a .dance with MP3 inside, or share the folder.` : '';
    $('sendInfo').innerHTML = (r.how === 'share' ? `Pick Mail (or Messages, AirDrop) to send <b>${w.files.length} file${w.files.length > 1 ? 's' : ''}</b> (${sizeText(total)}).`
      : `Your email is open with the message written. <b>Drag the ${w.files.length} file${w.files.length > 1 ? 's' : ''}</b> (${sizeText(total)}) into it from the folder that opened: ${esc(w.dir)}.`) + big
      + ` <button class="btn small" id="sendShow">Show the files</button>`;
    $('sendShow').onclick = () => api.outShow(w.files[0].path);
  });
  const saveProject = guard(async () => {
    const data = projectData();
    const r = await api.saveFile('project', S.projectPath || `${baseName()}.simusic`, { data });
    if (r) S.projectPath = r.path;
    saveNote(r ? `Saved the project <b>${esc(r.path.split(/[\\/]/).pop())}</b>. Your music file wasn't changed.` : '');
  });
  /** Open a project: find its song (where it was, or next to the project, or ask), then put everything back. */
  async function openProject(file) {
    let p; try { p = await api.readProject(file); } catch (e) { alertNote(`Couldn't open the project: ${e.message}`); return; }
    const song = await api.findProjectSong(p.song && p.song.path, p.dir);
    if (!song) return;
    await open(song, p);
  }
  let flashTimer = 0;
  function flash(text) { const el = $('joinInfo'); el.innerHTML = `<b>${text}</b>`; clearTimeout(flashTimer); flashTimer = setTimeout(() => { if (el.innerHTML === `<b>${text}</b>`) refresh(); }, 4000); }

  // ---------- drawing ----------
  const cv = $('cv'), ov = $('ov');
  function fit(c) { const r = c.getBoundingClientRect(), d = window.devicePixelRatio || 1; const w = Math.round(r.width * d), h = Math.round(r.height * d); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } return d; }
  function span() { // seconds shown in the counts lane
    const t = Counts.tempo(S.map), per = t.bpm ? 60 / t.bpm : 0.5;
    if (!isFinite(ZOOMS[S.view.zoom])) return S.song.duration;
    return Math.min(S.song.duration, ZOOMS[S.view.zoom] * S.lay.P * per + per * 0.5);
  }
  function viewClamp() { const sp = span(); S.view.start = Math.max(0, Math.min(S.view.start, S.song.duration - sp)); }
  let raf = 0;
  function loop() { cancelAnimationFrame(raf); const tick = () => { if (!playing) { draw(); return; } follow(); draw(); raf = requestAnimationFrame(tick); }; raf = requestAnimationFrame(tick); }
  // While playing, the playhead runs to FOLLOW of the way across, stays there, and the timeline scrolls under it.
  // The sound clock moves in small uneven steps, so the picture runs on a smoothed copy of it (smT).
  const FOLLOW = 0.4; let smT = 0, smAt = 0, holdTo = 0;
  const shownT = () => playing ? smT : now();
  const holdView = () => { holdTo = performance.now() + 2500; };   // scrolled by hand: leave the view there for a moment
  function follow() {
    const ms = performance.now(), dt = Math.min(0.25, (ms - smAt) / 1000), real = now(), guess = smT + dt * (stretchOn ? rate() : 1); smAt = ms;
    smT = Math.abs(guess - real) > 0.1 ? real : Math.min(S.song.duration, guess + (real - guess) * 0.08);
    const sp = span(); let f = (smT - S.view.start) / sp;
    if (drag || secDrag || scrub || wordDrag || ovDrag || ms < holdTo) return;   // never pull the view from under the mouse
    if (S.mode === 'move' || S.mode === 'word') { if (f > 0.86 || f < 0) S.view.start = smT - sp * 0.12; viewClamp(); return; }   // picking a spot: keep still, turn the page
    if (f >= 0 && f <= FOLLOW) return;
    if (f < 0) f = 0.12; else if (f > 1.5) f = FOLLOW; else f += (FOLLOW - f) * (1 - Math.exp(-dt * 5));
    const px = sp / Math.max(1, cv.width);   // whole pixels, so the waveform doesn't shimmer
    S.view.start = Math.round((smT - f * sp) / px) * px; viewClamp();
  }

  function draw() {
    if (!S.song || !S.map || $('editor').hidden) return;
    viewClamp();
    drawLane(); drawOverview();
    const t = now(); $('tNow').textContent = fmt(t); lyricsTick(t);
    const i = Math.max(0, Counts.nearestBeat(S.map, t + 0.0001) - (S.map.beats[Counts.nearestBeat(S.map, t + 0.0001)] > t + 0.02 ? 1 : 0));
    const before = t < S.map.beats[0] - 0.1;
    $('nowEight').textContent = before ? `The counting starts at ${fmt(S.map.beats[S.map.anchors[0]] ?? S.map.beats[0])}` : phraseName(i);
    const cnt = before ? '' : String(S.lay.count[i]);
    if ($('nowCount').textContent !== cnt) { $('nowCount').textContent = cnt; if (playing && cnt) { const el = $('nowCount'); el.classList.remove('pop', 'pop-one'); void el.offsetWidth; el.classList.add(cnt === '1' ? 'pop-one' : 'pop'); } }
    $('nowCount').style.color = !before && S.lay.count[i] === 1 ? TAPES[(((S.lay.phrase[i] % 6) + 6) % 6)] : '';
    // the bouncing count ball on the Counts tab
    const bn = $('beatBallN');
    if (cnt && bn.textContent !== cnt) {
      bn.textContent = cnt; const ball = $('beatBall');
      ball.style.setProperty('--bc', TAPES[(((S.lay.phrase[i] % 6) + 6) % 6)]);
      if (playing) { ball.classList.remove('hit', 'hit-one'); void ball.offsetWidth; ball.classList.add(cnt === '1' ? 'hit-one' : 'hit'); }
    }
  }

  function drawLane() {
    const d = fit(cv), W = cv.width, g = cv.getContext('2d'), SEC = 24 * d, H = cv.height - SEC;
    const t0 = S.view.start, sp = span(), x = t => (t - t0) / sp * W;
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, cv.height);
    // sections strip
    for (const r of secRuns()) {
      const it = S.secList[r.k]; if (!it) continue;
      const xa = x(r.a === 0 ? 0 : S.map.beats[r.a]), xb = r.b < S.map.beats.length ? x(S.map.beats[r.b]) : x(S.song.duration);
      if (xb < 0 || xa > W) continue;
      g.fillStyle = secCol(it.label); g.globalAlpha = 0.28; g.fillRect(xa + d, 2 * d, xb - xa - 2 * d, SEC - 6 * d);
      g.globalAlpha = 1; g.fillRect(xa + d, 2 * d, 3 * d, SEC - 6 * d);
      g.fillStyle = '#E9ECF5'; g.font = `650 ${11.5 * d}px Inter, sans-serif`; g.textBaseline = 'middle'; g.textAlign = 'left';
      const label = xb - xa > 90 * d ? it.name : it.name.replace(/(\w)\w+/, '$1');
      if (xb - xa > 26 * d) g.fillText(label, Math.max(xa, 0) + 9 * d, SEC / 2 - d);
    }
    g.translate(0, SEC);
    const laneH = S.lyrSpans && S.lyrSpans.length ? 24 * d : 0;   // the lyrics lane along the bottom
    const tcH = 18 * d;   // the timecode along the very bottom
    const band = 30 * d, numY = band + 26 * d, waveTop = band + 40 * d, waveH = H - waveTop - 8 * d - laneH - tcH, mid = waveTop + waveH / 2;
    const B = S.map.beats, lay = S.lay;
    const first = Math.max(0, Counts.nearestBeat(S.map, t0) - 2), last = Math.min(B.length - 1, Counts.nearestBeat(S.map, t0 + sp) + 2);
    // phrase blocks (top band) and tinted columns
    for (let i = first; i <= last; i++) {
      if (lay.count[i] !== 1 && i !== first) continue;
      let j = i + 1; while (j < B.length && lay.count[j] !== 1) j++;
      const xa = x(B[i]), xb = j < B.length ? x(B[j]) : x(S.song.duration), col = TAPES[(((lay.phrase[i] % 6) + 6) % 6)];
      g.fillStyle = col; g.globalAlpha = lay.phrase[i] < 0 ? 0.35 : 0.9; g.fillRect(xa + 1 * d, 2 * d, xb - xa - 2 * d, band - 6 * d);
      g.globalAlpha = 0.055; g.fillRect(xa, band, xb - xa, H - band);
      g.globalAlpha = 1; g.fillStyle = '#0E1119'; g.font = `700 ${12 * d}px Archivo, sans-serif`; g.textBaseline = 'middle'; g.textAlign = 'left';
      let label = phraseName(i).toUpperCase();
      const k = keyAt(i), kp = i > 0 ? keyAt(i - 1) : -2;
      if (k >= 0 && k !== kp && S.keys.key.some(v => v !== S.keys.key[0])) label += `  ·  ${Keys.keyName(k)}`;
      if (xb - xa > 60 * d) g.fillText(label, Math.max(xa, 0) + 8 * d, band / 2);
      else if (xb - xa > 22 * d && lay.phrase[i] >= 0) { g.textAlign = 'center'; g.fillText(String(lay.phrase[i] + 1), (xa + xb) / 2, band / 2); }
    }
    // selection
    if (S.sel) {
      const xa = x(B[S.sel.a]), xb = S.sel.b + 1 < B.length ? x(B[S.sel.b + 1]) : x(S.song.duration);
      g.fillStyle = 'rgba(143,137,255,.20)'; g.fillRect(xa, band, xb - xa, H - band);
      g.strokeStyle = '#8F89FF'; g.lineWidth = 2 * d; g.strokeRect(xa + d, band + d, xb - xa - 2 * d, H - band - 2 * d);
    }
    // waveform
    const pk = S.song.peaks, pr = S.song.peakRate, tShown = shownT();
    // the waveform in light: played music in the studio colours, the rest in a soft steel blue
    const top = mid - waveH / 2, bot = mid + waveH / 2;
    const gPlayed = g.createLinearGradient(0, top, 0, bot); gPlayed.addColorStop(0, '#E8508A'); gPlayed.addColorStop(0.5, '#A9A4FF'); gPlayed.addColorStop(1, '#19A7BC');
    const gAhead = g.createLinearGradient(0, top, 0, bot); gAhead.addColorStop(0, '#3E4766'); gAhead.addColorStop(0.5, '#7883A6'); gAhead.addColorStop(1, '#3E4766');
    for (let px = 0; px < W; px++) {
      const ta = t0 + px / W * sp, tb = t0 + (px + 1) / W * sp;
      let a = Math.floor(ta * pr), b = Math.max(a + 1, Math.floor(tb * pr)), lo = 0, hi = 0;
      for (let k = a; k < b && k < pk.mn.length; k++) { if (k < 0) continue; if (pk.mn[k] < lo) lo = pk.mn[k]; if (pk.mx[k] > hi) hi = pk.mx[k]; }
      const played = playing || playFrom > 0 ? ta < tShown : false;
      g.fillStyle = played ? gPlayed : gAhead;
      g.fillRect(px, mid - hi * waveH / 2, 1, Math.max(1, (hi - lo) * waveH / 2));
    }
    // beat lines and counts
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    const beatPx = B.length > 1 ? (B[Math.min(B.length - 1, first + 1)] - B[first]) / sp * W : W, dense = beatPx < 16 * d;
    for (let i = first; i <= last; i++) {
      const xi = x(B[i]), c = lay.count[i];
      if (xi < -40 * d || xi > W + 40 * d) continue;
      const one = c === 1, half = c === lay.P / 2 + 1, col = TAPES[(((lay.phrase[i] % 6) + 6) % 6)];
      if (dense) {   // zoomed far out: only the 1s, as thin lines
        if (!one && i !== S.pick) continue;
        g.strokeStyle = one ? col : '#fff'; g.lineWidth = 1.5 * d; g.beginPath(); g.moveTo(xi, band); g.lineTo(xi, H); g.stroke();
        if (beatPx * lay.P > 26 * d && one) { g.fillStyle = col; g.font = `800 ${14 * d}px "JetBrains Mono", monospace`; g.fillText('1', xi, numY); }
        continue;
      }
      g.strokeStyle = one ? col : half ? 'rgba(233,236,245,.55)' : 'rgba(233,236,245,.22)';
      g.lineWidth = (one ? 3 : half ? 1.5 : 1) * d;
      g.beginPath(); g.moveTo(xi, one ? band : waveTop - 4 * d); g.lineTo(xi, H); g.stroke();
      g.fillStyle = one ? col : half ? '#E9ECF5' : '#97A0B8';
      g.font = `${one ? 800 : 600} ${(one ? 20 : 15) * d}px "JetBrains Mono", monospace`;
      g.fillText(String(c), xi, numY);
      if (i === S.pick) {
        g.strokeStyle = '#fff'; g.lineWidth = 2 * d; g.beginPath(); g.arc(xi, numY - 6 * d, 14 * d, 0, Math.PI * 2); g.stroke();
        g.setLineDash([4 * d, 4 * d]); g.beginPath(); g.moveTo(xi, waveTop); g.lineTo(xi, H); g.stroke(); g.setLineDash([]);
      }
    }
    // lyrics lane: every sung line as a bar from where it starts to where it ends, moving with the edits; a line
    // an edit cuts in the middle shows a red end (or a red start for the part after the cut)
    if (laneH) {
      const ly = H - tcH - laneH, lh = laneH - 6 * d, yy = ly + 3 * d;
      g.fillStyle = 'rgba(10,12,19,.92)'; g.fillRect(0, ly, W, laneH);
      g.fillStyle = 'rgba(245,215,110,.25)'; g.fillRect(0, ly, W, d);
      g.font = `600 ${11.5 * d}px Inter, sans-serif`; g.textAlign = 'left'; g.textBaseline = 'middle';
      for (const p of S.lyrSpans) {
        const xa = x(p.t), xb = Math.max(xa + 2 * d, x(p.end));
        if (xb < 0 || xa > W) continue;
        const on = now() >= p.t && now() < p.end && (playing || playFrom > 0);
        const gr = g.createLinearGradient(xa, 0, xb, 0);
        gr.addColorStop(0, on ? 'rgba(245,215,110,.55)' : 'rgba(245,215,110,.30)'); gr.addColorStop(1, on ? 'rgba(245,215,110,.30)' : 'rgba(245,215,110,.12)');
        g.fillStyle = gr; g.fillRect(xa, yy, xb - xa - d, lh);
        g.fillStyle = p.cutStart ? '#FF6B6B' : '#F5D76E'; g.fillRect(xa, yy, 2 * d, lh);
        if (p.cutEnd) { g.fillStyle = '#FF6B6B'; g.fillRect(xb - 3 * d, yy, 3 * d, lh); }
        const room = xb - xa - 10 * d;
        if (room > 18 * d) {
          let txt = (p.cutStart ? '…' : '') + p.text;
          if (g.measureText(txt).width > room) { while (txt.length > 2 && g.measureText(txt + '…').width > room) txt = txt.slice(0, -1); txt = txt.replace(/\s+$/, '') + '…'; }
          g.fillStyle = p.cutStart || p.cutEnd ? '#FFD0C8' : '#F3F4FA'; g.fillText(txt, xa + 6 * d, yy + lh / 2);
        }
      }
      g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    }
    // timecode: the edited song's time (as on the play bar) at a round step for the zoom, with small ticks between
    {
      const ty = H - tcH, secPx = sp / W, STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
      const step = STEPS.find(v => v / secPx >= 74 * d) || 600, minor = step / (step === 15 || step === 0.25 ? 3 : step === 0.1 ? 2 : 5);
      const dec = step < 1 ? (step < 0.25 ? 1 : 2) : 0;
      g.fillStyle = 'rgba(8,10,16,.94)'; g.fillRect(0, ty, W, tcH);
      g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(0, ty, W, d);
      g.fillStyle = 'rgba(151,160,184,.55)';
      for (let v = Math.max(0, Math.floor(t0 / minor) * minor); v <= t0 + sp; v += minor) { const xv = x(v); if (xv >= 0) g.fillRect(Math.round(xv), ty + d, d, 3 * d); }
      g.font = `600 ${10 * d}px "JetBrains Mono", monospace`; g.textBaseline = 'middle'; g.textAlign = 'left';
      for (let k = Math.max(0, Math.floor(t0 / step)); k * step <= t0 + sp; k++) {
        const v = +(k * step).toFixed(3), xv = Math.round(x(v)); if (xv < -60 * d) continue;
        g.fillStyle = 'rgba(233,236,245,.8)'; g.fillRect(xv, ty + d, d, tcH - 2 * d);
        g.fillStyle = 'rgba(214,219,232,.88)'; g.fillText(fmt(v, dec), xv + 4 * d, ty + tcH / 2 + d);
      }
      g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    }
    // chord names where the chord changes
    if (S.chords && !dense) {
      g.font = `700 ${11 * d}px "JetBrains Mono", monospace`; g.textAlign = 'left'; g.textBaseline = 'middle';
      const cy = waveTop + 10 * d; let lastX = -1e9, prev = -2;
      for (let i = Math.max(0, first - 1); i <= last; i++) {
        const c = S.chords[S.srcIndex[i]], xi = x(B[i]);
        if (c === prev) continue; prev = c; if (c < 0 || xi < lastX) continue;
        const txt = Theory.name(c), w = g.measureText(txt).width + 8 * d;
        g.fillStyle = 'rgba(14,16,24,.7)'; g.fillRect(xi + 2 * d, cy - 7 * d, w, 14 * d);
        g.fillStyle = '#9FE3EE'; g.fillText(txt, xi + 6 * d, cy); lastX = xi + w + 6 * d;
      }
      g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    }
    // joins: where two pieces of the song meet
    for (let q = 0; q < S.joins.length; q++) {
      const j = S.joins[q], ck = S.checks[q] || {}, th = (S.theory || [])[q], warn = ck.clash || ck.jump || weakJoin(th), col = warn ? '#F5B83D' : '#E9ECF5';
      const xj = x(j.t); if (xj < -20 * d || xj > W + 20 * d) continue;
      g.strokeStyle = col; g.globalAlpha = 0.8; g.lineWidth = 1.5 * d; g.setLineDash([3 * d, 4 * d]);
      g.beginPath(); g.moveTo(xj, waveTop); g.lineTo(xj, H); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
      g.fillStyle = col; g.beginPath(); g.moveTo(xj - 6 * d, H); g.lineTo(xj, H - 8 * d); g.lineTo(xj + 6 * d, H); g.fill();
      g.font = `600 ${10.5 * d}px Inter, sans-serif`; g.textAlign = 'left'; g.fillText(ck.clash ? 'JOIN · KEY CHANGE?' : ck.jump ? 'JOIN · TEMPO?' : th && th.line ? 'JOIN · CUTS WORDS' : th && th.motion.score < 0.4 ? 'JOIN · CHORDS?' : th && th.chordA >= 0 && th.chordB >= 0 ? `JOIN · ${Theory.name(th.chordA)} → ${Theory.name(th.chordB)}` : 'JOIN', xj + 8 * d, H - 3 * d); g.textAlign = 'center';
    }
    if (secDrag && secDrag.moved) {
      const r = secDrag.run; g.fillStyle = 'rgba(143,137,255,.16)'; g.fillRect(x(runT0(r)), band, x(runT1(r)) - x(runT0(r)), H - band);
    }
    const dropIdx = secDrag && secDrag.moved ? secDrag.to : S.mode === 'move' ? moveHover : -1;
    if (dropIdx >= 0) {
      const xm = dropIdx < B.length ? x(dropIdx === 0 ? 0 : B[dropIdx]) : x(S.song.duration);
      g.fillStyle = '#8F89FF'; g.fillRect(xm - 2 * d, band, 4 * d, H - band);
      g.beginPath(); g.moveTo(xm - 8 * d, band); g.lineTo(xm + 8 * d, band); g.lineTo(xm, band + 10 * d); g.fill();
    }
    if (hover >= first && hover <= last && hover !== S.pick) { const xi = x(B[hover]); g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1.5 * d; g.beginPath(); g.arc(xi, numY - 6 * d, 14 * d, 0, Math.PI * 2); g.stroke(); }
    // covered words (hatched pink), and the word being picked
    for (const w of blurSpans()) { const xa = x(w.a), xb = x(w.b); if (xb < 0 || xa > W) continue;
      g.fillStyle = 'rgba(232,80,138,.22)'; g.fillRect(xa, waveTop, xb - xa, waveH);
      g.save(); g.beginPath(); g.rect(xa, waveTop, xb - xa, waveH); g.clip(); g.strokeStyle = 'rgba(232,80,138,.55)'; g.lineWidth = d;
      for (let hx = xa - waveH; hx < xb; hx += 7 * d) { g.beginPath(); g.moveTo(hx, waveTop + waveH); g.lineTo(hx + waveH, waveTop); g.stroke(); } g.restore();
      g.fillStyle = '#E8508A'; g.font = `700 ${10 * d}px Inter, sans-serif`; g.textAlign = 'left'; if (xb - xa > 30 * d) g.fillText(Edit.BLUR[w.type].name.split(' ')[0], xa + 3 * d, waveTop + 12 * d); }
    if (S.word && S.mode === 'word') { const xa = x(S.word.a), xb = x(S.word.b);
      g.fillStyle = 'rgba(245,215,110,.25)'; g.fillRect(xa, waveTop, Math.max(2 * d, xb - xa), waveH);
      g.strokeStyle = '#F5D76E'; g.lineWidth = 1.5 * d; g.setLineDash([5 * d, 3 * d]); g.strokeRect(xa, waveTop, Math.max(2 * d, xb - xa), waveH); g.setLineDash([]); }
    // playhead, with a handle on top to drag it
    const tp = shownT(), xp = x(tp);
    if (xp >= 0 && xp <= W) {
      g.shadowColor = 'rgba(169,164,255,.9)'; g.shadowBlur = 12 * d; g.fillStyle = '#fff'; g.fillRect(xp - d, band, 2 * d, H - band); g.shadowBlur = 0;
      g.fillStyle = scrub ? '#F5D76E' : '#fff'; g.beginPath(); g.roundRect(xp - 6 * d, band - 4 * d, 12 * d, 10 * d, 3 * d); g.fill();
      g.beginPath(); g.moveTo(xp - 6 * d, band + 6 * d); g.lineTo(xp + 6 * d, band + 6 * d); g.lineTo(xp, band + 12 * d); g.fill();
    }
    sparkles(g, d, xp, W, waveTop, waveH, tp);
    S.loupe = null;
    if (scrub && xp >= 0 && xp <= W) loupe(g, d, xp, W, waveTop, tp, waveH);   // only while the playhead is held (Lee)
    g.setTransform(1, 0, 0, 1, 0, 0);
  }
  /** The loupe over the playhead while paused: about half a second of the music around it, close up, with the beats, for
      exact edits. Its middle line is the playhead; at the ends of the view the box stays inside and the line moves off the middle. */
  /** The magnifying glass on the playhead while paused: a square glass with a bevelled frame over the middle of the
   *  waveform, showing what is under it twice as close as the timeline, across and up and down. */
  const LOUPE_ZOOM = 2;
  function loupe(g, d, xp, W, top, t, waveH) {
    const ch = S.song.rendered; if (!ch) return;
    const side = Math.round(Math.max(90 * d, Math.min(150 * d, waveH * 0.92))), bev = 7 * d, sr = S.song.buffer.sampleRate;
    const lx = Math.max(0, Math.min(W - side, xp - side / 2)), ly = top + (waveH - side) / 2, mid = top + waveH / 2;
    const ix = lx + bev, iy = ly + bev, iw = side - 2 * bev, ih = side - 2 * bev;   // the glass inside the frame
    const secPx = span() / W / LOUPE_ZOOM;                                           // seconds per pixel in the glass
    const tA = t - (xp - ix) * secPx, tB = tA + iw * secPx;
    S.loupe = { x: lx / d, w: side / d, playX: xp / d, zoom: LOUPE_ZOOM, secs: tB - tA };
    g.save();
    // the frame: a raised bevel, light from the top left
    g.shadowColor = 'rgba(0,0,0,.65)'; g.shadowBlur = 16 * d; g.shadowOffsetY = 4 * d;
    const fr = g.createLinearGradient(lx, ly, lx + side, ly + side);
    fr.addColorStop(0, scrub ? '#FFF2B8' : '#E6E9F5'); fr.addColorStop(0.45, scrub ? '#C9A43A' : '#8A90AC'); fr.addColorStop(1, '#2A2F42');
    g.fillStyle = fr; g.beginPath(); g.roundRect(lx, ly, side, side, 6 * d); g.fill();
    g.shadowColor = 'transparent'; g.shadowBlur = 0; g.shadowOffsetY = 0;
    // the bevel's inner edge, dark from the top left so the glass sits in it
    const inner = g.createLinearGradient(ix, iy, ix + iw, iy + ih);
    inner.addColorStop(0, '#11141d'); inner.addColorStop(1, '#585f7a');
    g.fillStyle = inner; g.beginPath(); g.roundRect(ix - 1.5 * d, iy - 1.5 * d, iw + 3 * d, ih + 3 * d, 4 * d); g.fill();
    // the glass
    g.beginPath(); g.roundRect(ix, iy, iw, ih, 3 * d); g.clip();
    g.fillStyle = 'rgba(9,12,19,.96)'; g.fillRect(ix, iy, iw, ih);
    g.strokeStyle = 'rgba(255,255,255,.06)'; g.lineWidth = d; g.beginPath(); g.moveTo(ix, mid); g.lineTo(ix + iw, mid); g.stroke();
    // beats in the glass, with their counts
    const B = S.map.beats; let bi = Math.max(0, Counts.nearestBeat(S.map, tA) - 1);
    g.font = `700 ${9 * d}px Inter, sans-serif`; g.textAlign = 'left';
    for (; bi < B.length && B[bi] < tB; bi++) { if (B[bi] < tA) continue; const bx = ix + (B[bi] - tA) / secPx, one = S.lay.count[bi] === 1;
      g.fillStyle = one ? TAPES[(((S.lay.phrase[bi] % 6) + 6) % 6)] : 'rgba(255,255,255,.2)'; g.fillRect(bx - (one ? d : d / 2), iy, one ? 2 * d : d, ih);
      g.fillText(String(S.lay.count[bi]), bx + 3 * d, iy + ih - 6 * d); }
    // the waveform, twice the timeline's size both ways (the timeline draws a sample of 1 at half the lane's height)
    const n = ch[0].length, cw = 1.5 * d, cols = Math.ceil(iw / cw), amp = waveH / 2 * LOUPE_ZOOM;
    const gPlayed = g.createLinearGradient(0, iy, 0, iy + ih); gPlayed.addColorStop(0, '#E8508A'); gPlayed.addColorStop(0.5, '#A9A4FF'); gPlayed.addColorStop(1, '#19A7BC');
    for (let c = 0; c < cols; c++) {
      const ta = tA + c * cw * secPx, a = Math.floor(ta * sr), b = Math.max(a + 1, Math.floor((ta + cw * secPx) * sr)); let lo = 0, hi = 0;
      for (let k = Math.max(0, a); k < Math.min(n, b); k++) { let v = 0; for (const q of ch) v += q[k]; v /= ch.length; if (v < lo) lo = v; if (v > hi) hi = v; }
      g.fillStyle = ta < t ? gPlayed : '#6b7697';
      g.fillRect(ix + c * cw, mid - hi * amp, Math.max(d, cw - 0.4 * d), Math.max(d, (hi - lo) * amp));
    }
    // the playhead through the glass
    g.fillStyle = '#fff'; g.shadowColor = 'rgba(169,164,255,.9)'; g.shadowBlur = 8 * d; g.fillRect(xp - d, iy, 2 * d, ih); g.shadowBlur = 0;
    // labels on a soft band
    g.fillStyle = 'rgba(9,12,19,.7)'; g.fillRect(ix, iy, iw, 15 * d);
    g.font = `600 ${9.5 * d}px "JetBrains Mono", monospace`; g.textBaseline = 'alphabetic';
    g.textAlign = 'left'; g.fillStyle = 'rgba(233,236,245,.9)'; g.fillText(fmt(t, 2), ix + 5 * d, iy + 11 * d);
    g.textAlign = 'right'; g.fillStyle = 'rgba(151,160,184,.95)'; g.fillText(`${LOUPE_ZOOM}×`, ix + iw - 5 * d, iy + 11 * d);
    // the glass shine: a soft sheen across the top left
    const sh = g.createLinearGradient(ix, iy, ix + iw * 0.7, iy + ih * 0.7);
    sh.addColorStop(0, 'rgba(255,255,255,.16)'); sh.addColorStop(0.35, 'rgba(255,255,255,.04)'); sh.addColorStop(0.36, 'rgba(255,255,255,0)');
    g.fillStyle = sh; g.fillRect(ix, iy, iw, ih);
    g.restore();
    // a thin highlight on the frame's top and left edges
    g.save(); g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = d; g.beginPath();
    g.moveTo(lx + 3 * d, ly + side - 6 * d); g.lineTo(lx + 0.5 * d, ly + 6 * d); g.quadraticCurveTo(lx + 0.5 * d, ly + 0.5 * d, lx + 6 * d, ly + 0.5 * d); g.lineTo(lx + side - 6 * d, ly + 0.5 * d); g.stroke();
    g.restore();
  }
  /** Sparkles from the playhead while the song plays, in the colour of the eight it's in; a burst on every 1. */
  let sparks = [], sparkT = 0, sparkBeat = -1, sparkView = 0;
  function sparkles(g, d, xp, W, top, h, t) {
    const nowMs = performance.now(), dt = Math.min(0.05, (nowMs - (sparkT || nowMs)) / 1000); sparkT = nowMs;
    if (!playing) { sparks = []; sparkBeat = -1; return; }
    if (xp >= 0 && xp <= W) {
      const bi = Math.max(0, Counts.nearestBeat(S.map, t) - (S.map.beats[Counts.nearestBeat(S.map, t)] > t ? 1 : 0));
      const col = TAPES[(((S.lay.phrase[bi] % 6) + 6) % 6)] || '#A9A4FF';
      const emit = (k, burst) => { for (let q = 0; q < k; q++) { const a = Math.random() * Math.PI * 2, v = (burst ? 60 + Math.random() * 140 : 15 + Math.random() * 50) * d;
        sparks.push({ x: xp, y: top + Math.random() * h, vx: Math.cos(a) * v - (burst ? 0 : 25 * d), vy: Math.sin(a) * v - 20 * d, life: 0, max: 0.5 + Math.random() * (burst ? 0.9 : 0.6), r: (1.5 + Math.random() * (burst ? 3.5 : 2.2)) * d, col: Math.random() < 0.25 ? '#fff' : col }); } };
      emit(dt > 0 ? 2 : 0, false);
      if (bi !== sparkBeat) { if (sparkBeat >= 0 && S.lay.count[bi] === 1) emit(22, true); else if (sparkBeat >= 0) emit(5, true); sparkBeat = bi; }
    }
    if (sparks.length > 400) sparks.splice(0, sparks.length - 400);
    // the stars stay with the music as the timeline scrolls
    const roll = (S.view.start - sparkView) / span() * W; sparkView = S.view.start; if (Math.abs(roll) < W * 0.1) for (const p of sparks) p.x -= roll;
    g.save(); g.globalCompositeOperation = 'lighter';
    sparks = sparks.filter(p => (p.life += dt) < p.max);
    for (const p of sparks) {
      p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 40 * d * dt; p.vx *= 0.98;
      const f = 1 - p.life / p.max, r = p.r * (0.5 + f);
      g.globalAlpha = f; g.fillStyle = p.col; g.shadowColor = p.col; g.shadowBlur = 8 * d;
      // a four-point star
      g.beginPath(); g.moveTo(p.x, p.y - r * 2); g.quadraticCurveTo(p.x, p.y, p.x + r * 2, p.y); g.quadraticCurveTo(p.x, p.y, p.x, p.y + r * 2); g.quadraticCurveTo(p.x, p.y, p.x - r * 2, p.y); g.quadraticCurveTo(p.x, p.y, p.x, p.y - r * 2); g.fill();
    }
    g.restore();
  }

  function drawOverview() {
    const d = fit(ov), W = ov.width, H = ov.height, g = ov.getContext('2d'), dur = S.song.duration, x = t => t / dur * W;
    g.clearRect(0, 0, W, H);
    const B = S.map.beats, lay = S.lay, strip = 8 * d;
    for (let i = 0; i < B.length; i++) {
      if (lay.count[i] !== 1 && i !== 0) continue;
      let j = i + 1; while (j < B.length && lay.count[j] !== 1) j++;
      g.fillStyle = TAPES[(((lay.phrase[i] % 6) + 6) % 6)]; g.globalAlpha = lay.phrase[i] < 0 ? 0.35 : 0.85;
      g.fillRect(x(B[i]) + 0.5 * d, H - strip, (j < B.length ? x(B[j]) : W) - x(B[i]) - d, strip);
    }
    g.globalAlpha = 1;
    const pk = S.song.peaks, per = pk.mn.length / W, mid = (H - strip) / 2, h = (H - strip - 4 * d) / 2;
    for (let px = 0; px < W; px++) {
      let lo = 0, hi = 0; for (let k = Math.floor(px * per); k < Math.floor((px + 1) * per); k++) { if (pk.mn[k] < lo) lo = pk.mn[k]; if (pk.mx[k] > hi) hi = pk.mx[k]; }
      g.fillStyle = px / W * dur < now() ? '#8F89FF' : '#4a5470'; g.fillRect(px, mid - hi * h, 1, Math.max(1, (hi - lo) * h));
    }
    if (S.lyrSpans && S.lyrSpans.length) for (const p of S.lyrSpans) { g.fillStyle = p.cutStart || p.cutEnd ? 'rgba(255,107,107,.9)' : 'rgba(245,215,110,.75)'; g.fillRect(x(p.t), H - strip - 3 * d, Math.max(d, x(p.end) - x(p.t) - d), 2 * d); }
    S.joins.forEach((j, q) => { const ck = S.checks[q] || {}; g.fillStyle = ck.clash || ck.jump || weakJoin((S.theory || [])[q]) ? '#F5B83D' : '#E9ECF5'; g.fillRect(x(j.t) - d, 0, 2 * d, 6 * d); });
    if (S.edit.fadeOut) { const xf = x(S.song.duration - S.edit.fadeOut); const gr = g.createLinearGradient(xf, 0, W, 0); gr.addColorStop(0, 'rgba(14,17,25,0)'); gr.addColorStop(1, 'rgba(14,17,25,.75)'); g.fillStyle = gr; g.fillRect(xf, 0, W - xf, H - strip); }
    const xa = x(S.view.start), xb = x(S.view.start + span());
    g.strokeStyle = 'rgba(233,236,245,.8)'; g.lineWidth = 1.5 * d; g.strokeRect(xa, 1, xb - xa, H - 2); g.fillStyle = 'rgba(233,236,245,.07)'; g.fillRect(xa, 0, xb - xa, H);
    g.fillStyle = '#fff'; g.fillRect(x(now()) - d / 2, 0, d, H);
  }

  // ---------- mouse ----------
  let hover = -1, drag = null, moveHover = -1, secDrag = null, scrub = false, wordDrag = null;
  /** Is the pointer on the playhead (the line or its handle)? Then it can be dragged. */
  const onPlayhead = e => { if (!S.song) return false; const r = cv.getBoundingClientRect(), y = e.clientY - r.top; if (y < 24) return false;
    return Math.abs(e.clientX - r.left - (now() - S.view.start) / span() * r.width) < (e.pointerType === 'touch' ? 16 : 7); };   // a fingertip is wider than the mouse
  const runT0 = r => (r.a === 0 ? 0 : S.map.beats[r.a]), runT1 = r => (r.b < S.map.beats.length ? S.map.beats[r.b] : S.song.duration);
  /** Where a dragged section would go: before the nearest section start, or before the nearest 1 if that's much closer. */
  function secDropAt(t) {
    const B = S.map.beats, starts = secRuns().map(r => r.a).concat([B.length]);
    let best = -1, bd = Infinity;
    for (const i of starts) { const ti = i < B.length ? (i === 0 ? 0 : B[i]) : S.song.duration, dd = Math.abs(ti - t); if (dd < bd) { bd = dd; best = i; } }
    const one = dropAt(t), tOne = one < B.length ? B[one] : S.song.duration;
    if (Math.abs(tOne - t) < bd * 0.4) best = one;
    const r = secDrag && secDrag.run; if (r && best > r.a && best < r.b) return -1;   // inside itself: no move
    return best;
  }
  /** A section's new start while its flag is dragged: the nearest 1 (or beat) inside the song's neighbouring sections. */
  function edgeTarget(t) {
    const i = dropAt(t); return i >= S.map.beats.length ? -1 : i;
  }
  /** Whole counts of 8 around beats a..b (when "Whole eights" is on). */
  function snapSel(a, b) {
    if (!$('chkSnap').checked) return { a, b };
    const c = S.lay.count, n = c.length;
    while (a > 0 && c[a] !== 1) a--;
    while (b + 1 < n && c[b + 1] !== 1) b++;
    return { a, b };
  }
  const timeAt = e => { const r = cv.getBoundingClientRect(); return S.view.start + (e.clientX - r.left) / r.width * span(); };
  const cellAt = t => { const B = S.map.beats; let i = Counts.nearestBeat(S.map, t); if (B[i] > t && i > 0) i--; return Math.max(0, i); };
  // pointer events, so a finger works like the mouse (the phone app); a second finger is left to pinch and pan
  cv.addEventListener('pointermove', e => {
    if (!S.map || !e.isPrimary) return;
    if (secDrag) {
      if (Math.abs(e.clientX - secDrag.x) > 5) secDrag.moved = true;
      if (secDrag.moved) { const to = secDrag.edge ? edgeTarget(timeAt(e)) : secDropAt(timeAt(e)); if (to !== secDrag.to) { secDrag.to = to; draw(); } }
      return;
    }
    if (scrub) { seek(Math.max(0, Math.min(S.song.duration, timeAt(e)))); draw(); return; }
    if (wordDrag) { const t = Math.max(0, Math.min(S.song.duration, timeAt(e))); S.word = { a: Math.min(t, wordDrag.t), b: Math.max(t, wordDrag.t) }; draw(); return; }
    if (S.mode === 'word') { cv.style.cursor = 'text'; return; }
    const top = e.clientY - cv.getBoundingClientRect().top < 24;
    if (!top && !drag && onPlayhead(e)) { cv.style.cursor = 'ew-resize'; }
    else if (top) { const t = timeAt(e), run = secRuns().find(r => runT0(r) <= t && runT1(r) > t); const edge = run && run.a > 0 && Math.abs((t - runT0(run)) * cv.getBoundingClientRect().width / span()) < 8; cv.style.cursor = edge ? 'ew-resize' : 'grab'; }
    else cv.style.cursor = '';
    if (S.mode === 'move') { const m = dropAt(timeAt(e)); if (m !== moveHover) { moveHover = m; draw(); } return; }
    if (drag) {
      const c = cellAt(timeAt(e));
      if (c !== drag.cell || Math.abs(e.clientX - drag.x) > 6) { if (!drag.moved && S.tab !== 'edit') showTab('edit'); drag.moved = true; S.sel = snapSel(Math.min(drag.cell, c), Math.max(drag.cell, c)); refresh(); }
      return;
    }
    const h = Counts.nearestBeat(S.map, timeAt(e)); if (h !== hover) { hover = h; draw(); }
  });
  cv.addEventListener('pointerleave', () => { hover = -1; moveHover = -1; draw(); });
  cv.addEventListener('pointerdown', e => {
    if (!S.map || e.button !== 0 || !e.isPrimary) return;
    if (S.mode === 'move') { const i = dropAt(timeAt(e)); moveHover = -1; edits.moveTo(i); return; }
    if (S.mode === 'word' && e.clientY - cv.getBoundingClientRect().top >= 24) { const t = timeAt(e); wordDrag = { t }; S.word = { a: t, b: t }; draw(); return; }
    if (onPlayhead(e)) { scrub = true; draw(); return; }
    if (e.clientY - cv.getBoundingClientRect().top < 24) {
      const t = timeAt(e), runs = secRuns(), run = runs.find(r => runT0(r) <= t && runT1(r) > t);
      if (!run) return;
      // near a flag (the left edge of a section): drag it to change where the section starts; elsewhere: drag the section
      const pxPerSec = cv.getBoundingClientRect().width / span(), nearEdge = run.a > 0 && Math.abs((t - runT0(run)) * pxPerSec) < 8 && S.secList[run.k] && S.srcIndex[run.a] === S.secList[run.k].a;
      secDrag = { run, x: e.clientX, y: e.clientY, moved: false, edge: nearEdge, to: -1 };
      return;
    }
    drag = { cell: cellAt(timeAt(e)), x: e.clientX, moved: false };
  });
  // a pinch (phone-ui.js) or the system taking the touch: whatever was being dragged is dropped, nothing changes
  window.addEventListener('pointercancel', () => { if (scrub || wordDrag || secDrag || drag || ovDrag) { scrub = false; wordDrag = null; secDrag = null; drag = null; ovDrag = false; draw(); } });
  window.addEventListener('pointerup', e => {
    if (!e.isPrimary) return;
    if (scrub) { scrub = false; draw(); return; }
    if (wordDrag) { wordDrag = null; if (!S.word || S.word.b - S.word.a < 0.05) S.word = null; S.wordType = null; showWordBox(); refresh(); if (S.word) play(Math.max(0, S.word.a - 1)); return; }
    if (secDrag) {
      const d = secDrag; secDrag = null; draw();
      if (!d.moved) { secMenu(d.run, d.x, d.y + 8); return; }
      if (d.to < 0) return;
      if (d.edge) sec.moveStart(d.run.k, d.to);
      else { S.sel = { a: d.run.a, b: d.run.b - 1 }; edits.moveTo(d.to); }
      return;
    }
    if (!drag) return; const d = drag; drag = null;
    if (d.moved) { refresh(); return; }
    const i = Counts.nearestBeat(S.map, timeAt(e));
    S.pick = i; S.sel = null; seek(S.map.beats[i]); refresh();
  });
  cv.addEventListener('dblclick', e => { if (S.map) play(S.map.beats[Counts.nearestBeat(S.map, timeAt(e))]); });
  cv.addEventListener('wheel', e => {
    if (!S.map) return; e.preventDefault();
    if (e.ctrlKey || e.metaKey) { zoom(e.deltaY > 0 ? 1 : -1); return; }
    S.view.start += (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / cv.clientWidth * span(); holdView(); viewClamp(); draw();
  }, { passive: false });
  let ovDrag = false;
  const ovTime = e => { const r = ov.getBoundingClientRect(); return (e.clientX - r.left) / r.width * S.song.duration; };
  ov.addEventListener('pointerdown', e => { if (!S.map || !e.isPrimary) return; ovDrag = true; S.view.start = ovTime(e) - span() / 2; viewClamp(); draw(); });
  window.addEventListener('pointermove', e => { if (ovDrag && e.isPrimary) { S.view.start = ovTime(e) - span() / 2; viewClamp(); draw(); } });
  window.addEventListener('pointerup', e => { if (ovDrag && e.isPrimary) { ovDrag = false; holdView(); if (!playing) seek(Math.max(0, ovTime(e))); } });
  function zoom(dir) { if (!S.map) return; const c = S.view.start + span() / 2; S.view.zoom = Math.max(0, Math.min(ZOOMS.length - 1, S.view.zoom + dir)); S.view.start = c - span() / 2; refresh(); }

  // ---------- buttons, keys, menu, drop ----------
  const pickFile = async () => { const f = await api.pickSong(); if (f) open(f); };
  $('btnOpen').onclick = pickFile; $('btnOpen2').onclick = pickFile;
  $('btnPlay').onclick = () => playing ? (stop(), draw()) : play();
  $('btnHome').onclick = () => { seek(0); S.view.start = 0; draw(); };
  $('btnZoomIn').onclick = () => zoom(-1); $('btnZoomOut').onclick = () => zoom(1);
  function zoomAll() {
    if (!S.map) return;
    if (isFinite(ZOOMS[S.view.zoom])) { zoomBefore = S.view.zoom; S.view.zoom = ZOOMS.length - 1; S.view.start = 0; refresh(); }
    else { S.view.zoom = zoomBefore; const t = playing || playFrom > 0 ? now() : Math.max(0, (S.map.beats[S.map.anchors[0]] || 0) - 0.4), sp = span(); S.view.start = playing || playFrom > 0 ? t - sp * 0.3 : t; refresh(); }
  }
  $('btnZoomAll').onclick = zoomAll;
  $('btnUndo').onclick = undo; $('btnRedo').onclick = redo;
  $('fxOne').onclick = fixes.one; $('fxRestart').onclick = fixes.restart; $('fxDouble').onclick = fixes.double;
  $('fxHalf').onclick = fixes.half; $('fxSteady').onclick = fixes.steady; $('fxReset').onclick = fixes.reset;
  $('musicVol').oninput = e => { audio(); musicGain.gain.value = +e.target.value; barPaint(); };
  $('clickVol').oninput = e => { audio(); clickGain.gain.value = +e.target.value; barPaint(); };
  $('chkClick').addEventListener('change', barPaint);
  for (const id of ['clickVol', 'speed', 'musicVol']) { const el = $(id), box = el.closest('label'), off = () => box.classList.remove('held'); el.addEventListener('pointerdown', () => box.classList.add('held')); for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(ev, off); }
  barPaint();
  $('btnExport').onclick = exportCounts;
  $('fitQuick').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; $('fitTime').value = b.dataset.t; burst(b); $('fitGo').click(); });
  $('edCut').onclick = edits.cut; $('edMove').onclick = edits.move; $('edRepeat').onclick = edits.repeat; $('edFade').onclick = edits.fade;
  $('edFadeIn').onclick = edits.fadeIn; $('edBlur').onclick = edits.word; $('edLouder').onclick = () => edits.volume(3); $('edQuieter').onclick = () => edits.volume(-3);
  $('edOriginal').onclick = edits.original;
  $('findId').onclick = () => findSong(false); $('findGo').onclick = findTyped; $('findQ').onkeydown = e => { if (e.key === 'Enter') findTyped(); };
  $('fitGo').onclick = makeFit; $('fitTime').onkeydown = e => { if (e.key === 'Enter') makeFit(); }; $('edTry').onclick = edits.another; $('edHear').onclick = hearJoin; $('btnSave').onclick = saveSong; $('saveMp3').onclick = saveMp3; $('saveDance').onclick = saveDance; $('saveProject').onclick = saveProject; $('sendWorkbook').onclick = sendWorkbook; $('sendGo').onclick = sendMail;
  $('chkSnap').onchange = () => { if (S.sel && S.map) S.sel = snapSel(S.sel.a, S.sel.b); refresh(); };
  async function exportCounts() {
    if (!S.map) return;
    // at another speed every time is stretched, so the sheet matches the saved song
    await api.saveText(S.song.name.replace(/\.[^.]+$/, '') + ' counts.txt', countsText());
  }
  function countsText() {
    const r = rate(), m = { ...S.map, beats: S.map.beats.map(b => b / r) }, lp = (S.lyrPlaced || []).map(p => ({ ...p, t: p.t / r }));
    return Counts.asText(m, S.song.name) + (Math.abs(r - 1) > 0.001 ? `\nSpeed: ${Math.round(r * 100)}% (times are for the song at this speed)\n` : '')
      + (lp.length ? `\n\nLyrics (${S.lyrics.transcribed ? 'written down from the singing; check the words' : `${S.lyrics.artist} – ${S.lyrics.title}, LRCLIB`})\n${Lyrics.asText(lp)}\n` : '');
  }
  document.addEventListener('keydown', e => {
    if (e.target.matches('input[type=text],textarea')) return;
    if (e.code === 'Space') { e.preventDefault(); $('btnPlay').click(); }
    else if (e.key === 'Home') { $('btnHome').click(); }
    else if (e.key === '1' && !e.ctrlKey && !e.metaKey) fixes.one();
    else if (e.key === 'Escape') { if (S.mode) { S.mode = null; S.word = null; showWordBox(); } else S.sel = null; refresh(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel) { e.preventDefault(); edits.cut(); }
    else if ((e.key === 'd' || e.key === 'D') && (e.ctrlKey || e.metaKey) && S.sel) { e.preventDefault(); edits.repeat(); }
    else if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey && S.sel) edits.move();
    else if ((e.key === 'b' || e.key === 'B') && !e.ctrlKey && !e.metaKey && S.map) edits.word();
    else if ((e.key === 'j' || e.key === 'J') && !e.ctrlKey && !e.metaKey) hearJoin();
    else if ((e.key === 't' || e.key === 'T') && !e.ctrlKey && !e.metaKey) edits.another();
    else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && S.map) {
      e.preventDefault();
      const dir = e.key === 'ArrowRight' ? 1 : -1, step = e.shiftKey ? S.lay.P : 1;
      S.pick = Math.max(0, Math.min(S.map.beats.length - 1, (S.pick < 0 ? Counts.nearestBeat(S.map, now()) : S.pick) + dir * step));
      const t = S.map.beats[S.pick]; if (t < S.view.start || t > S.view.start + span()) S.view.start = t - span() * 0.3;
      seek(t); refresh();
    }
  });
  api.onMenu(cmd => ({
    open: pickFile, 'export-counts': exportCounts, 'save-song': saveSong, 'save-mp3': saveMp3, 'save-dance': saveDance, 'save-project': saveProject, undo, redo,
    cut: edits.cut, move: edits.move, repeat: edits.repeat, 'fade-out': edits.fade, original: edits.original, 'hear-join': hearJoin, 'another-spot': edits.another,
    'set-one': fixes.one, 'restart-here': fixes.restart, double: fixes.double, half: fixes.half, steady: fixes.steady,
    reanalyse: async () => { if (!S.song) return; stop(); await analyse(); S.undo = []; S.redo = []; rebuild(); showEditor(); },
    'check-updates': () => checkUpdates(true), 'zoom-in': () => zoom(-1), 'zoom-out': () => zoom(1), 'zoom-all': zoomAll,
  }[cmd] || (() => {}))());
  api.onOpenFile(open);

  // ---------- updates ----------
  // Like the other studio tools: a newer version on GitHub is offered in a card (never while music plays);
  // Download, then Install (the installer replaces the app). Checked 15 s after start and every 6 hours.
  const upd = { checking: false, shown: '' };
  function updCard(text, acts = []) {
    $('updText').innerHTML = text; const box = $('updActs'); box.innerHTML = '';
    for (const a of acts) { const b = document.createElement('button'); b.className = 'btn' + (a.primary ? ' primary' : ''); b.textContent = a.label; b.onclick = a.fn; box.appendChild(b); }
    $('updCard').hidden = false;
  }
  $('updClose').onclick = () => { $('updCard').hidden = true; };
  async function checkUpdates(byHand) {
    if (upd.checking) return; upd.checking = true;
    try {
      const r = await api.updateCheck(!byHand);
      if (!r.ok) { if (byHand) updCard(`<b>Couldn't check for updates.</b> ${esc(r.error)}`); return; }
      if (!r.available) { if (byHand) updCard(`<b>You have the newest version</b> (${esc(r.current)}).`); return; }
      const key = `${r.version}-${r.build}`;
      if (!byHand && (upd.shown === key || playing)) return;   // once per version, and not while music plays
      upd.shown = key;
      const acts = r.canDownload ? [{ label: 'Download', primary: true, fn: downloadUpdate }] : [];
      acts.push({ label: 'What\'s new', fn: () => api.updatePage() });
      updCard(`<b>A new version of SI Music Editor is out:</b> ${esc(r.version)}${r.build ? ` (build ${r.build})` : ''}${r.test ? ', a test build' : ''}. You have ${esc(r.current)}.`, acts);
    } catch (e) { if (byHand) updCard(`<b>Couldn't check for updates.</b> ${esc(e.message || e)}`); }
    finally { upd.checking = false; }
  }
  async function downloadUpdate() {
    updCard('Downloading the new version…');
    const r = await api.updateDownload();
    if (!r.ok) { updCard(`<b>The download didn't finish:</b> ${esc(r.error)}`, [{ label: 'Try again', primary: true, fn: downloadUpdate }]); return; }
    const mac = /^Mac/.test(navigator.platform);
    updCard(`<b>The new version is downloaded.</b> ${mac ? 'Install opens it: drag the app into Applications.' : 'Install closes SI Music Editor and runs the installer.'} Your songs, counts and edits are kept.`,
      [{ label: 'Install', primary: true, fn: installUpdate }]);
  }
  async function installUpdate() {
    if (playing) stop();
    if (S.song) await save();
    const r = await api.updateInstall();
    if (!r.ok) updCard(`<b>Couldn't install:</b> ${esc(r.error)}`);
  }
  api.onUpdateProgress(p => { if (p) $('updText').textContent = `Downloading the new version… ${Math.round(p * 100)}%`; });
  setTimeout(() => checkUpdates(false), 15000);
  setInterval(() => checkUpdates(false), 6 * 3600 * 1000);
  S.checkUpdates = checkUpdates;
  // start-up: load the effect modules while the splash screen shows, then tell the main process the editor is ready
  (async () => {
    api.bootStep('effects');
    try { buildFxControls(await fxModules()); } catch (e) { fxError = e.message; }
    api.bootDone();
    // the song-learning model: downloaded once, at start-up
    const st = await api.txState();
    if (!st.installed && !st.noAuto) setTimeout(() => getModel().then(ok => ok && learnSong()), 3000);
  })();
  const drop = $('drop');
  window.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  window.addEventListener('dragleave', e => { if (!e.relatedTarget) drop.classList.remove('over'); });
  window.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) open(api.fileFromDrop(f)); });
  window.addEventListener('resize', draw);
  S.findSong = findSong; S.findLinks = findLinks; S.showFound = showFound;
  S.sec = sec; S.makeFit = makeFit; S.useFit = useFit; S.secRuns = secRuns; S.fitOptions = () => fitOptions;
  S.open = open; S.play = play; S.stop = stop; S.fixes = fixes; S.edits = edits; S.selRange = selRange; S.snapSel = snapSel; S.dropAt = dropAt; S.saveSong = saveSong; S.saveMp3 = saveMp3; S.saveDance = saveDance; S.saveProject = saveProject; S.showTab = showTab; S.findLyrics = findLyrics; S.transcribe = transcribe; S.txOffer = txOffer; S.getModel = getModel; S.learnSong = learnSong; S.fxReady = () => fxReady; S.fxApply = fxApply; S.stretchRender = async () => Effects.stretchOffline(S.song.rendered, S.song.src.sampleRate, rate(), STRETCH); S.setSpeed = setSpeed; S.fxRender = async () => Effects.render(await fxModules(), S.song.rendered, S.song.src.sampleRate, S.fx, WORKLET); S.hearJoin = hearJoin; S.spanSec = () => span(); S.busyWords = busyWords; S.sendWorkbook = sendWorkbook; S.sendMail = sendMail; S.busyFact = busyFact; S.undoFn = undo; S.draw = draw; S.refresh = refresh; S.now = now; S.seek = seek; S.isPlaying = () => playing; S.audioState = () => ctx ? ctx.state + ' ' + ctx.currentTime.toFixed(2) : 'none';
})();
