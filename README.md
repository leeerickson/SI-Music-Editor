# SI Music Editor

A music editor for dance teachers. Open a song, see it in counts of 8, highlight the counts to cut, move or repeat, and get a finished track that still counts cleanly and doesn't jump. Then polish it with Audio Fixer and Mid Verb.

Part of the Streaming Idiot studio tools (Recital Show Player, Choreography Workbook, SI Class Player, SI Storage, SI Screensaver).

## What works now (0.13)

- **Beat mapping** with [Beat This!](https://github.com/CPJKU/beat_this) (ISMIR 2024, MIT licence), run inside the app with onnxruntime-web; no internet needed. A simpler onset-based beat finder takes over if the model can't run.
- **Counts of 8** drawn on the waveform, each 8 in its own colour, the 1s as tall lines. 3/4 songs are counted in 6s. A short bar restarts the count at the next bar.
- **Count-along click** while playing (higher click on the 1 and the 5).
- **One-click fixes:** This is the 1, Restart the count here, Double time, Half time, Steady tempo, Undo/Redo, Back to the first mapping. Fixes are remembered per song.
- **Counts as text** (File, Save Counts As Text).
- **Cut, Move, Repeat and Fade out** whole 8-counts (or any counts, with "Whole eights" off). The original file is never changed: an edit is a list of pieces of the song. At each join both pieces are lined up on the beat, cut just before the drum hit, crossfaded (12 ms over a hit, 50 ms for soft music) and gently level matched, so the beat and the counts carry on evenly. Join markers, "Hear the next join" (J), undo for every edit, and the edit is remembered per song.
- **Save edited song** as a 24-bit WAV at the song's own sample rate (Ctrl S).
- **Keys** (`app/js/keys.js`): the key of every 8-count (chroma with tuning correction, Krumhansl-Kessler profiles, named only when the music is clear about it), the song's key, and the places where the song changes key. Every join is checked: the harmony of the two 8-counts before it against the two after it (compared with how much the song itself changes from one 8 to the next) and the tempo on both sides. A join that would sound like a sudden key change or tempo jump is marked, and **Try another spot** (T) moves it a few 8-counts earlier or later, cutting the same amount, to where both sides match.
- Opens on the **whole song**; Ctrl 0 (or Whole song) zooms in to where the counts start, and zoom goes from one 8 to 32.
- **Speed** slider (50% to 150%) slows down or speeds up the song without changing the key, using [Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/) (MIT, `app/vendor/signalsmith`, the same build as SI Class Player). The BPM shows the new tempo, the click and counts follow it, it is kept per song, and the saved song and counts sheet are made at that speed. Double-click the slider for normal speed.
- **Sections** (`app/js/sections.js`): the song is cut at whole 8-counts where the band changes (instruments and loudness) and where what the music repeats changes (each 8-count's chords beat by beat, compared with every other 8-count in the song), preferring sections of 2, 4 or 8 eights. Sections that come back are grouped and named from what they do: the chorus is the loud, bright part that comes back most; the verse comes back with new words; a short part that builds into each chorus is the pre-chorus; a part heard once after the first chorus is the bridge; plus Intro, Instrumental, Break and Outro. With timed lyrics it also uses the words: a chorus repeats its lines, a verse doesn't, an instrumental has none, and when lyrics arrive the sections are found again (unless the teacher has named or moved them). Back-to-back choruses are split at the chorus's own length. Tested on made-up songs with a known form (`test/synth-song.js`). Drag a section by its flag in the strip above the counts to move it (it lands before another section or on a 1), or drag the left edge of a flag to change where that section starts. Click a section to rename it, select it (then cut, move or repeat it), start a new section at the picked beat, or join it with the one before. Names are kept per song and carried through edits.
- **Fit to a length:** type a run time and the app offers up to four edits that come close: whole sections taken out (or a chorus played again for a longer time), 8-counts trimmed from a long section, and the song's own ending kept or a fade-out on an 8. Every join is on the beat and checked for key and tempo.

- **Find this song:** The app identifies the song by itself while it maps the beats (or press "Identify this song"; it never opens a web page on its own, so the one-time AcoustID sign-in starts from that button). It makes a [Chromaprint](https://github.com/acoustid/chromaprint) fingerprint of the first two minutes (`app/js/chromaprint.js`, a JS port of Chromaprint 1.5.1, MIT, checked against `fpcalc` in CI) and asks [AcoustID](https://acoustid.org) which recording it is. Or paste a Spotify (or Apple Music, YouTube...) link, or type "artist - song". The app then shows where to buy it (iTunes Store, Amazon) and stream it (Apple Music, Spotify, Amazon Music, YouTube Music...), from the iTunes Search API and [Odesli](https://odesli.co); store searches fill any gaps. Only the fingerprint, the length and the song's name are sent, never the music.
  - AcoustID needs an application key, which goes in `package.json` under `"acoustid": { "client": "..." }` (register at https://acoustid.org/new-application; `SME_ACOUSTID_CLIENT` overrides it for development). AcoustID is free for non-commercial use.
  - From 2027 AcoustID also wants a user key: the first time, the app opens acoustid.org so the teacher can sign in (free) and approve SI Music Editor; after that it's remembered on that computer.

- **Polish the sound** with **SI Audio Fixer** and **SI Mid Verb**, the Broadcast plugins from [SI-VST-Plugins](https://github.com/leeerickson/SI-VST-Plugins) built as WebAssembly modules (`app/modules`, run by `app/js/si-module-worklet.js`, the same modules as Recital Show Player and SI Class Player). Every control of the plugins, built from the modules' own parameter list with the plugins' own defaults and presets: the Audio Fixer's simple view (Weight, Air, Glue, Tone, Width, Volume; Clean, Smooth, Level, Level target) and detailed view (Input, Weight from, Depth, Air from, the three splits, Ceiling, Limiter, all four bands with their gain-reduction meters, Low cut, Hum, Gate, S sounds, Level speed), Mid Verb's six controls, and "Hold for the original". Double-click a slider for its default. Heard live while playing; the saved song is rendered through them at its own sample rate, with the reverb's ring-out (the Fixer's own limiter holds the peaks; a look-ahead safety limiter at -0.1 dB catches the rest) (`app/js/effects.js`). A new song starts with both on: Audio Fixer's **Gentle Music Master** and Mid Verb's **Studio Booth**; kept per song.

- **Lyrics on the counts:** once a song is identified or named, its lyrics come from [LRCLIB](https://lrclib.net) (free and open; timed lyrics where they exist). Each line is drawn where it starts on the counts and listed as "Eight 3 · 5"; lines follow the edits (cut lines go, repeated lines show twice), Earlier/Later nudges them for a recording that starts at a different point, click a line to play from it, and the counts sheet lists them (`app/js/lyrics.js`).
- **Start-up splash** like Recital Show Player's, showing each step while the editor, effects and beat finder load.

Next: MP3 export.

- **Steps as tabs**, in the order the work is done, under the play bar: 1 Counts, 2 Song and lyrics, 3 Edit (cut, move, repeat, fit to a length), 4 Sound (Audio Fixer, Mid Verb), 5 Save. Dragging across the counts opens the Edit tab.
- **Save** (`app/js/mp3.js`, `app/js/dance.js`, `zipfile.js`):
  - **MP3** with LAME 3.100 built to WebAssembly (`app/modules/si-mp3.wasm`, made by `tools/mp3/build.sh` from the official release, LGPL): 320 kbps constant bit rate, LAME's highest quality setting (`-q 0`), joint stereo, the song's own sample rate (44.1 or 48 kHz; other rates go to 44.1), an Info/LAME tag for the exact length and gapless playback (the beats stay where they were), and ID3v2 title, artist, album, BPM and key tags.
  - **.dance** for the Choreography Workbook and Recital Show Player: the same zip they write (`project.json` with `app: "choreo-workbook"`, format 1, plus `media/audio.wav` or `.mp3`). The project has the title, BPM and where count 1 starts at the saved speed, counts per 8, the sections by 8-count number and the Workbook's waveform. An extra `si` block has every beat time, its count, the 8-counts, sections with times, key, lyrics placed on counts, speed and effects.
  - **Project** (`.simusic`, JSON): where the song is and everything done to it (counts, edits, sections, speed, effects, lyrics, song info). The music file is never changed. Opening a project finds the song where it was or next to the project, or asks; a different recording gets a warning.
  - A lossless 24-bit WAV and the counts as text are still there.
  All of them are the finished song: the edit, at the chosen speed, through the effects that are on.

## Development

```
npm ci --ignore-scripts && node build/ci-install.js
node build/get-model.js --ref     # the beat model (from the model-v1 release) and test reference data
npm start
npm test                          # Linux: xvfb-run -a npm test
```

- `analyser.js` runs in an Electron utility process: log-mel spectrogram (`app/js/beatcore.js`, matches Beat This! to 0.0001), the model in 1500-frame chunks, a dynamic-programming beat tracker, bar and phrase finding.
- `songlinks.js` (main process) talks to AcoustID, iTunes Search and Odesli; the tests answer for them with `test/fake-net.js`.
- `app/js/counts.js` holds the counts-of-8 logic and the fixes, `app/js/edit.js` the edits, the joins and the WAV writer (pure functions, unit-tested).
- The ONNX model is made from the official checkpoint by `.github/workflows/model.yml` (`tools/export_beat_this.py`), which also writes the reference data the tests compare against.
- `npm run vendor` rebuilds `app/vendor` (onnxruntime-web). `npm run icons` redraws the icon from `tools/icon.svg`.

Builds: `.github/workflows/build.yml` tests on Windows and macOS and builds installers; pushes to main publish a prerelease. Signing follows Recital Show Player (Azure Artifact Signing for Windows, Developer ID + notarization for Mac) and switches on when the repository variables `AZURE_SIGNING_ACCOUNT` / `APPLE_TEAM_ID` and their secrets are set.

Licence: GPL-3.0.
