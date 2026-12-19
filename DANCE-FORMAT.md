# The .dance file

A `.dance` file carries one dance between the SI studio apps and between people: a teacher
sends it to another teacher, to dancers, or to the show computer. The same file opens in every
app, and each app keeps what it doesn't use, so nothing is lost on the way.

    SI Music Editor  →  Choreography Workbook  →  SI Class Player (practise)
       (music)            (dance, rehearse)    →  Recital Show Player (showtime)

This page is kept the same in each app's repository (SI Music Editor, Choreography Workbook,
SI Class Player, Recital Show Player). Change it in all of them together.

## The zip

A `.dance` file is a zip with:

| Path | What |
| --- | --- |
| `project.json` | the dance, below (UTF-8 JSON) |
| `media/audio.<ext>` | the music (mp3, m4a, wav, ogg, flac…), optional |
| `media/video.<ext>` | a rehearsal video, optional |

A file without media is a "plan only" copy: the person who opens it already has the song, and
the app asks for it (or matches it by name and length).

## project.json

    {
      "app": "choreo-workbook",       // always this, whichever app wrote it
      "format": 1,
      "exported": "2026-12-18T19:20:00.000Z",
      "project": { … },              // the dance
      "si":      { … },              // optional: what the SI Music Editor knows about the music
      "studio":  { … }               // optional: what kind of copy this is
    }

Readers must ignore fields they don't know and keep them when they write the file again.

### project

| Field | What |
| --- | --- |
| `uid` | the dance's id; stays the same through every copy and edit. Apps use it to update a dance they already have instead of adding a second one. |
| `updated` | ms since 1970 of the last change |
| `base` | the `updated` this copy started from (for "newer / older / both changed" when a copy comes back) |
| `title`, `style` | text |
| `bpm` | tempo, beats per minute |
| `offset` | seconds into the music where count 1 of the first 8-count is |
| `beats` | optional: every beat's time in seconds from count 1 on (beat 0 = `offset`). When present it wins over `bpm`, so songs that change tempo keep their counts. |
| `phrase` | counts per 8-count (8, or 6 for 3/4) |
| `sections` | `[{ name, start }]`, `start` = the 8-count it begins on (1 = the first) |
| `notes` | `{ "<8-count>": "text" }` |
| `dancers` | `[{ id, name, color }]` |
| `formations` | `[{ id, name, at, travel, pos, props?, paths?, timing?, face?, ease?, note? }]`; `at` = beat number the formation is reached on (beat 0 = count 1 of 8-count 1), `travel` = beats spent getting there, `pos` = `{ dancerId: [x, y] }` in feet: x from centre, stage left is +x; y from the front edge, upstage is +y |
| `props` | `[{ id, kind, name, … }]` set pieces |
| `stage` | `{ w, d, spike, labels, floor, bg? }` in feet |
| `peaks` | 1600 numbers 0..1, the waveform |
| `audio` | `{ name, duration, demo?, processed? }`; `processed`: see *Sound already processed* below |
| `video` | `{ name, offset, mirror }` or null |

Beat `b` (counted from 0) is count `b % phrase + 1` of 8-count `floor(b / phrase) + 1`.
Without `beats`, beat `b` is at `offset + b × 60 / bpm` seconds.

### si (from the SI Music Editor)

Everything is in the finished song's time (after cuts and speed).

| Field | What |
| --- | --- |
| `app`, `version` | `"si-music-editor"`, its version |
| `source`, `artist`, `title` | the song it was made from |
| `meter`, `countsPer` | `"4/4"` or `"3/4"`, counts per 8 |
| `bpm`, `speed` | tempo after speed, speed (1 = as recorded) |
| `key`, `keyShort` | e.g. `"A minor"`, `"Am"` |
| `beats` | every beat in seconds, including any pickup before count 1 |
| `counts` | the count of each beat (1–8; 0 = before the first 8-count) |
| `eights` | `[{ n, t }]` each 8-count and when its count 1 is |
| `sections` | `[{ name, label, t0, t1 }]` with times |
| `lyrics` | `[{ t, text, eight, count }]` |
| `effects`, `duration` | text, seconds |

Apps that read `si.beats` copy the beats from `project.offset` on into `project.beats`.

### studio (what kind of copy)

| Field | What |
| --- | --- |
| `kind` | `"teacher"` (a full copy to edit), `"student"` (for practice), or `"show"` (for the show computer) |
| `from` | the app that wrote it: `"si-music-editor"`, `"choreo-workbook"`, `"si-class-player"`, `"recital-show-player"` |
| `teacher` | the teacher's or studio's name, optional |
| `dancer` | for a student copy made for one dancer: that dancer's `id`, so the player can highlight them |
| `message` | a note to whoever opens it, optional |

A file with no `studio` block is a teacher copy.

### Sound already processed

When the SI Music Editor saves a song with SI Audio Fixer or SI Mid Verb switched on, those effects
are already in the music. The players must not add them a second time.

`project.audio.processed` says which ones, with the preset used (or `true`):

```json
"processed": { "fixer": "OrbitalDebris Default", "verb": "Studio Booth", "by": "si-music-editor", "version": "0.28.0" }
```

A missing `processed`, or a missing or `false` `fixer`/`verb`, means that effect is not in the music.

The same note goes into music files the Music Editor saves:

- **MP3**: an ID3v2 `TXXX` frame, description `SI_PROCESSED`, UTF-8 text (encoding byte 3), with the same
  JSON as above.
- **WAV**: a `LIST`/`INFO` chunk, before the `data` chunk, with an `ICMT` comment holding `SI_PROCESSED=` and the same JSON.

What the players do: while such a song plays, **Recital Show Player** and **SI Class Player** turn their own
Audio Fixer and/or Mid Verb off (only the ones in the note) and show why; for every other song they use
the teacher's settings as before. The **Choreography Workbook** has no effects; it keeps the note when it
saves the dance again.

## What each app does with it

- **SI Music Editor** writes the music, `bpm`, `offset`, `sections`, `peaks` and `si`. Saving the
  same song again keeps its `uid`. It notes the effects already in the music (`audio.processed`).
- **Choreography Workbook** opens and writes everything. It reads `si.beats` into `project.beats`.
  It can save a teacher, student or show copy.
- **SI Class Player** opens any `.dance` for practice: counts and sections on the waveform, loop a
  section, jump to an 8-count, the notes, and the formations as a small stage picture. It doesn't
  change the dance.
- **Recital Show Player** adds the dance to the show with its counts and sections. Opening a newer
  copy of a dance it already has (same `uid`) updates it instead of adding a second one.
