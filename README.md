# SI Music Editor

A music editor for dance teachers. Open a song, see it in counts of 8, highlight the counts to cut, move or repeat, and get a finished track that still counts cleanly and doesn't jump. Then polish it with Audio Fixer and Mid Verb.

Part of the Streaming Idiot studio tools (Recital Show Player, Choreography Workbook, SI Class Player, SI Storage, SI Screensaver).

## What works now (0.1)

- **Beat mapping** with [Beat This!](https://github.com/CPJKU/beat_this) (ISMIR 2024, MIT licence), run inside the app with onnxruntime-web; no internet needed. A simpler onset-based beat finder takes over if the model can't run.
- **Counts of 8** drawn on the waveform, each 8 in its own colour, the 1s as tall lines. 3/4 songs are counted in 6s. A short bar restarts the count at the next bar.
- **Count-along click** while playing (higher click on the 1 and the 5).
- **One-click fixes:** This is the 1, Restart the count here, Double time, Half time, Steady tempo, Undo/Redo, Back to the first mapping. Fixes are remembered per song.
- **Counts as text** (File, Save Counts As Text).

Next: cut / move / repeat 8-counts with beat-aligned crossfades, key and tempo checks at joins, then Audio Fixer and Mid Verb, WAV/MP3 export, and finding a song to buy from a Spotify link.

## Development

```
npm ci --ignore-scripts && node build/ci-install.js
node build/get-model.js --ref     # the beat model (from the model-v1 release) and test reference data
npm start
npm test                          # Linux: xvfb-run -a npm test
```

- `analyser.js` runs in an Electron utility process: log-mel spectrogram (`app/js/beatcore.js`, matches Beat This! to 0.0001), the model in 1500-frame chunks, a dynamic-programming beat tracker, bar and phrase finding.
- `app/js/counts.js` holds the counts-of-8 logic and the fixes (pure functions, unit-tested).
- The ONNX model is made from the official checkpoint by `.github/workflows/model.yml` (`tools/export_beat_this.py`), which also writes the reference data the tests compare against.
- `npm run vendor` rebuilds `app/vendor` (onnxruntime-web). `npm run icons` redraws the icon from `tools/icon.svg`.

Builds: `.github/workflows/build.yml` tests on Windows and macOS and builds installers; pushes to main publish a prerelease. Signing follows Recital Show Player (Azure Artifact Signing for Windows, Developer ID + notarization for Mac) and switches on when the repository variables `AZURE_SIGNING_ACCOUNT` / `APPLE_TEAM_ID` and their secrets are set.

Licence: GPL-3.0.
