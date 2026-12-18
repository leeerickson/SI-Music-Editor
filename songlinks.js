// SI Music Editor: finding a song online (main process). Which song is this (from the words sung in it, written
// down on the computer, and from its file name and tags, checked against LRCLIB's lyrics), and where can a teacher
// buy or stream it (iTunes Search for the store page, then Odesli / song.link for the same song on Spotify, Apple
// Music, Amazon, YouTube Music...). Only a few words, the song's name and its length are sent; never the music.
'use strict';
const UA = 'SI-Music-Editor (https://github.com/leeerickson/SI-Music-Editor)';

let fetchFn = (...a) => fetch(...a);
/** Tests only: answer the web requests with canned replies (test/fake-net.js). */
const setFetch = f => { fetchFn = f; };
async function getJSON(url, opts = {}) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), opts.timeout || 15000);
  try {
    const r = await fetchFn(url, { ...opts, signal: ctl.signal, headers: { 'User-Agent': UA, Accept: 'application/json', ...(opts.headers || {}) } });
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch (_) { body = null; }
    if (!r.ok && !(body && body.status === 'error')) { const e = new Error(`${new URL(url).host} answered ${r.status}`); e.status = r.status; throw e; }
    return body;
  } finally { clearTimeout(timer); }
}

// ---------- where to buy or stream ----------
const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\(.*?\)|\[.*?\]|feat\..*$|ft\..*$/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** iTunes Store search: songs matching the words. */
async function itunes(term, country = 'US') {
  const j = await getJSON(`https://itunes.apple.com/search?${new URLSearchParams({ term, entity: 'song', limit: '10', country })}`);
  return (j && j.results || []).map(r => ({ title: r.trackName, artist: r.artistName, album: r.collectionName, url: r.trackViewUrl, art: r.artworkUrl100, price: r.trackPrice, currency: r.currency, ms: r.trackTimeMillis, explicit: r.trackExplicitness === 'explicit' }));
}
/** The best iTunes match for an artist and title (and length, if known). */
function bestMatch(list, artist, title, seconds) {
  const na = norm(artist), nt = norm(title);
  let best = null, bs = -1;
  for (const r of list) {
    let s = 0;
    if (norm(r.title) === nt) s += 3; else if (norm(r.title).includes(nt) || nt.includes(norm(r.title))) s += 1.5;
    if (norm(r.artist) === na) s += 3; else if (na && (norm(r.artist).includes(na) || na.includes(norm(r.artist)))) s += 1.5;
    if (seconds && r.ms) s += Math.max(0, 1 - Math.abs(r.ms / 1000 - seconds) / 20);
    if (s > bs) { bs = s; best = r; }
  }
  return bs >= 3 ? best : null;
}
const PLATFORMS = [
  ['itunes', 'iTunes Store', 'buy'], ['amazonStore', 'Amazon', 'buy'],
  ['appleMusic', 'Apple Music', 'stream'], ['spotify', 'Spotify', 'stream'], ['amazonMusic', 'Amazon Music', 'stream'],
  ['youtubeMusic', 'YouTube Music', 'stream'], ['youtube', 'YouTube', 'stream'], ['deezer', 'Deezer', 'stream'], ['tidal', 'TIDAL', 'stream'],
];
/** The same song on every service (Odesli / song.link), from a link to it on any one service. */
async function odesli(url) {
  const j = await getJSON(`https://api.song.link/v1-alpha.1/links?${new URLSearchParams({ url, userCountry: 'US' })}`);
  if (!j || !j.linksByPlatform) return null;
  const ent = j.entitiesByUniqueId && j.entitiesByUniqueId[j.entityUniqueId] || {};
  const links = [];
  for (const [id, name, kind] of PLATFORMS) if (j.linksByPlatform[id] && j.linksByPlatform[id].url) links.push({ id, name, kind, url: j.linksByPlatform[id].url });
  return { title: ent.title, artist: ent.artistName, art: ent.thumbnailUrl, page: j.pageUrl, links };
}
/** Search pages, for when a store has no direct link. */
function searchLinks(artist, title) {
  const q = encodeURIComponent(`${artist} ${title}`.trim());
  return [
    { id: 'itunes', name: 'iTunes Store', kind: 'buy', url: `https://music.apple.com/us/search?term=${q}`, search: true },
    { id: 'amazonStore', name: 'Amazon', kind: 'buy', url: `https://www.amazon.com/s?k=${q}&i=digital-music`, search: true },
    { id: 'spotify', name: 'Spotify', kind: 'stream', url: `https://open.spotify.com/search/${q}`, search: true },
    { id: 'youtubeMusic', name: 'YouTube Music', kind: 'stream', url: `https://music.youtube.com/search?q=${q}`, search: true },
  ];
}
/** Where to buy or stream a song: from its artist and title, or from a link (Spotify, Apple Music, YouTube...). */
async function whereToBuy({ artist, title, url, seconds }) {
  let found = null, store = null, notes = [];
  if (url) {
    try { found = await odesli(url); } catch (e) { notes.push(e.message); }
    if (found) { artist = artist || found.artist; title = title || found.title; }
  }
  if (!found || !found.links.some(l => l.id === 'itunes')) {
    try { store = bestMatch(await itunes(`${artist || ''} ${title || ''}`.trim()), artist, title, seconds); } catch (e) { notes.push(e.message); }
    if (store && !found) { try { found = await odesli(store.url); } catch (e) { notes.push(e.message); } }
  }
  const links = found ? found.links.slice() : [];
  if (store && !links.some(l => l.id === 'itunes')) links.unshift({ id: 'itunes', name: 'iTunes Store', kind: 'buy', url: store.url });
  for (const s of searchLinks(artist || '', title || '')) if (!links.some(l => l.id === s.id)) links.push(s);
  return {
    title: title || (found && found.title) || '', artist: artist || (found && found.artist) || '',
    art: (store && store.art) || (found && found.art) || '', price: store && store.price != null ? `${store.price} ${store.currency}` : '',
    explicit: !!(store && store.explicit), page: found && found.page || '', links, notes,
  };
}
// ---------- lyrics (LRCLIB, https://lrclib.net: free, open, often timed to the music) ----------
const LRCLIB = 'https://lrclib.net/api';
const lrcPick = r => r && { id: r.id, title: r.trackName, artist: r.artistName, album: r.albumName, duration: r.duration, instrumental: !!r.instrumental, synced: r.syncedLyrics || '', plain: r.plainLyrics || '' };
/** Lyrics for a song: the exact match first (artist, title, length), then the closest search result, timed ones first. */
async function lyrics({ artist, title, album, seconds }) {
  if (!title) return { none: true };
  const q = { track_name: title, artist_name: artist || '' };
  if (album) q.album_name = album;
  if (seconds) q.duration = String(Math.round(seconds));
  if (artist && seconds) {
    try { const r = await getJSON(`${LRCLIB}/get?${new URLSearchParams(q)}`); if (r && r.id && (r.syncedLyrics || r.plainLyrics || r.instrumental)) return lrcPick(r); }
    catch (e) { if (e.status !== 404) throw e; }
  }
  const list = await getJSON(`${LRCLIB}/search?${new URLSearchParams(artist ? { track_name: title, artist_name: artist } : { q: title })}`) || [];
  const nt = norm(title), na = norm(artist);
  const score = r => (norm(r.trackName) === nt ? 3 : 0) + (na && norm(r.artistName) === na ? 3 : 0) + (r.syncedLyrics ? 2 : r.plainLyrics ? 1 : 0)
    - (seconds && r.duration ? Math.min(3, Math.abs(r.duration - seconds) / 4) : 0);
  const best = list.filter(r => r.syncedLyrics || r.plainLyrics).sort((a, b) => score(b) - score(a))[0];
  return best && score(best) >= 3 ? lrcPick(best) : { none: true };
}
// ---------- which song is this: its words, file name and tags ----------
/** Guesses at the song's name from its file name and tags. "03 - Nomanisone Island_National Movers.mp3" gives
 *  "Nomanisone Island" (and the artist after an underscore or " - ", when it looks like one). */
function nameHints({ name, tags } = {}) {
  const out = [], add = (artist, title) => { title = String(title || '').trim(); artist = String(artist || '').trim(); if (title.length >= 2 && !out.some(h => norm(h.title) === norm(title) && norm(h.artist) === norm(artist))) out.push({ artist, title }); };
  // the file name: the whole of it and its parts ("_" and " - " split them), CamelCase made into words, with track
  // numbers, dates and studio notes ("Mastered", "Solo", "Jr Teen Large Group", "need to slow down") trimmed off the ends
  const NOISE = /^(e?mastered|master|hd|final|radio|edit|mix|remix|cut|ending|need|to|fix|slow|down|speed|up|v\d+|solo|duet|trio|group|large|small|team|line|class|jr|junior|teen|teens|mini|senior|ballet|tap|jazz|lyrical|contemporary|acro|hip|hop|ballroom|dyw|pt|studio|track|disc|\d+)$/i;
  const clean = x => {
    let w = x.replace(/e?mastered|new[\s_]*ending|need[\s_]*to[\s_]*[a-z]+[\s_]*[a-z]*/gi, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/([A-Za-z])(\d{4,})/g, '$1 $2')
      .replace(/^(disc\s*\d+\s+)?\d{1,3}[\s.-]+/i, '').replace(/[-]+/g, ' ').split(/\s+/).filter(Boolean);
    while (w.length && NOISE.test(w[0])) w.shift();
    while (w.length && NOISE.test(w[w.length - 1].replace(/[,.]$/, ''))) w.pop();
    return w.join(' ').replace(/\b(radio edit|new ending)\b/gi, '').replace(/\s+/g, ' ').trim();
  };
  if (tags && tags.title && !/^track\s*\d+$/i.test(tags.title.trim())) add(tags.artist, String(tags.title).replace(/^\d{1,3}\s*[-.]\s*/, '').trim());
  const base = String(name || '').replace(/\.[a-z0-9]{2,4}$/i, '');
  const cands = [clean(base.replace(/_+/g, ' ')), ...base.split(/\s+-\s+|_+/).map(clean)].filter(x => x.length >= 2 && /[a-z]{2}/i.test(x));
  cands.forEach(x => add('', x));
  return out.slice(0, 4);
}
const STOP = new Set('the and you your for that this with are was but not all can get got its it\'s she her him his they them our out now just one when what who how have has had will from into oh ooh yeah baby la na da'.split(' '));
const wordsOf = text => new Set(norm(text).split(' ').filter(w => w.length >= 3 && !STOP.has(w)));
/** How much of what was sung (the transcript) is in a candidate's lyrics, 0-1. */
function wordMatch(sung, lyricsText) {
  const S = wordsOf(sung), L = wordsOf(lyricsText); if (S.size < 4 || !L.size) return 0;
  let n = 0; for (const w of S) if (L.has(w)) n++;
  return n / S.size;
}
/** The lines sung most (a chorus, often with the title in it): the best words to search with. */
function hookLines(lines) {
  const count = new Map();
  for (const l of lines) { const k = norm(l); if (k.split(' ').length >= 2) count.set(k, (count.get(k) || 0) + 1); }
  return [...count].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).slice(0, 3).map(([k]) => k.split(' ').slice(0, 7).join(' '));
}
/** The phrases sung most (2 to 4 words, or a word sung again and again): songs are mostly named after their hook, and
 *  the stores search titles, not lyrics, so these are the searches that find a song from its words. */
function hookPhrases(lines, max = 6) {
  const count = new Map();
  for (const l of lines) {
    const w = norm(l).split(' ').filter(Boolean), seen = new Set();
    for (let n = 1; n <= 4; n++) for (let i = 0; i + n <= w.length; i++) {
      const g = w.slice(i, i + n);
      if (STOP.has(g[0]) || STOP.has(g[n - 1]) || g.every(x => x.length < 3 || STOP.has(x))) continue;
      if (n === 1 && g[0].length < 5) continue;
      const k = g.join(' '); if (seen.has(k)) continue; seen.add(k);   // once per line
      count.set(k, (count.get(k) || 0) + 1);
    }
  }
  const ranked = [...count].filter(([, c]) => c >= 2).map(([k, c]) => [k, c * (1 + 0.35 * (k.split(' ').length - 1))]).sort((a, b) => b[1] - a[1]);
  const out = [];
  for (const [k] of ranked) { if (out.some(o => o.includes(k) || k.includes(o))) continue; out.push(k); if (out.length >= max) break; }
  return out;
}
/** Share of the sung lines (3+ real words) that are mostly (60%+) in the lyrics: a dance edit, a cover or a medley
 *  keeps whole lines of a song even when much of what was sung is from elsewhere or misheard. */
function lineMatch(lines, lyricsText) {
  const L = wordsOf(lyricsText); if (!L.size) return { share: 0, n: 0 };
  let tried = 0, n = 0; const seen = new Set();
  for (const l of lines) {
    const k = norm(l); if (seen.has(k)) continue; seen.add(k);
    const w = [...wordsOf(l)]; if (w.length < 3) continue;
    tried++; if (w.filter(x => L.has(x)).length / w.length >= 0.6) n++;
  }
  return { share: tried ? n / tried : 0, n };
}
/** Which song this is. lines = the words written down from the singing (may be empty: an instrumental, or no
 *  transcriber yet); hints = guesses from the file. Candidates come from LRCLIB and the iTunes Store; with words, the
 *  one whose lyrics hold most of what was sung wins (at least 40%); without, a hint must match a song's title and
 *  length. Returns { artist, title, lyrics (LRCLIB's, if any), score, how } or { none: true }. */
async function findByWords({ lines = [], hints = [], seconds } = {}) {
  const sung = lines.join(' '), cands = new Map(), notes = [];
  const addLrc = (r, from) => { if (r && r.id && !cands.has('l' + r.id)) cands.set('l' + r.id, { artist: r.artistName, title: r.trackName, duration: r.duration, lrc: r, from }); };
  const tryIt = async fn => { try { await fn(); } catch (e) { notes.push(e.message); } };
  for (const h of hints.slice(0, 3)) await tryIt(async () => {
    const list = await getJSON(`${LRCLIB}/search?${new URLSearchParams(h.artist ? { track_name: h.title, artist_name: h.artist } : { q: h.title })}`) || [];
    list.slice(0, 8).forEach(r => addLrc(r, 'name'));
  });
  // the hook phrases, as titles, in LRCLIB and the store
  if (sung) for (const ph of hookPhrases(lines, 5)) await tryIt(async () => {
    (await getJSON(`${LRCLIB}/search?${new URLSearchParams({ track_name: ph })}`) || []).slice(0, 5).forEach(r => addLrc(r, 'words'));
    for (const it of (await itunes(ph)).slice(0, 4)) {
      const k = 'i' + norm(it.artist + ' ' + it.title);
      if (![...cands.values()].some(c => norm(c.artist) === norm(it.artist) && norm(c.title) === norm(it.title)) && !cands.has(k)) cands.set(k, { artist: it.artist, title: it.title, duration: it.ms / 1000, from: 'words' });
    }
  });
  if (sung) for (const hook of hookLines(lines)) await tryIt(async () => {
    (await getJSON(`${LRCLIB}/search?${new URLSearchParams({ q: hook })}`) || []).slice(0, 8).forEach(r => addLrc(r, 'words'));
    // the store knows songs by their title, which is often what the chorus sings
    for (const it of (await itunes(hook)).slice(0, 3)) {
      const k = 'i' + norm(it.artist + ' ' + it.title);
      if (![...cands.values()].some(c => norm(c.artist) === norm(it.artist) && norm(c.title) === norm(it.title)) && !cands.has(k)) cands.set(k, { artist: it.artist, title: it.title, duration: it.ms / 1000, from: 'words' });
    }
  });
  const near = c => !seconds || !c.duration || Math.abs(c.duration - seconds) < 25;
  let best = null;
  // fetching every candidate's lyrics takes a while: the ones whose title is sung, or that the hooks found, go first
  const sungN = ' ' + norm(sung) + ' ';
  const list = [...cands.values()].map(c => ({ c, pri: (sungN.includes(' ' + norm(c.title) + ' ') ? 2 : 0) + (c.lrc ? 1 : 0) + (near(c) ? 0.5 : 0) }))
    .sort((a, b) => b.pri - a.pri).slice(0, 24).map(x => x.c);
  for (const c of list) {
    let score;
    if (sung) {
      if (!c.lrc) { await tryIt(async () => { const r = await lyrics({ artist: c.artist, title: c.title, seconds }); if (!r.none) c.lrc = { syncedLyrics: r.synced, plainLyrics: r.plain, id: r.id, trackName: r.title, artistName: r.artist, duration: r.duration, instrumental: r.instrumental }; }); }
      const text = c.lrc ? (c.lrc.plainLyrics || String(c.lrc.syncedLyrics || '').replace(/\[[^\]]*\]/g, ' ')) : '';
      const wm = wordMatch(sung, text), lm = lineMatch(lines, text), titled = sungN.includes(' ' + norm(c.title) + ' ');
      // most of the words, or several whole lines (an edit, a cover, a medley), with the title sung helping
      const ok = wm >= 0.4 || (lm.n >= 3 && lm.share >= 0.2) || (titled && lm.n >= 2);
      if (!ok) continue;
      score = Math.max(wm, 0.3 + lm.share) + (titled ? 0.1 : 0) + (near(c) ? 0.05 : -0.05);
    } else {
      const h = hints.find(h => norm(h.title) === norm(c.title) || (norm(c.title).startsWith(norm(h.title)) && norm(h.title).length >= 5));
      if (!h || !near(c) || (h.artist && norm(h.artist) !== norm(c.artist) && !norm(c.artist).includes(norm(h.artist)))) continue;
      score = 0.5 + (c.duration && seconds ? Math.max(0, 0.5 - Math.abs(c.duration - seconds) / 50) : 0);
    }
    if (!best || score > best.score) best = { ...c, score };
  }
  if (!best) return { none: true, notes, tried: cands.size };
  return { artist: best.artist, title: best.title, score: Math.round(best.score * 100) / 100, how: sung ? 'words' : 'name', lyrics: best.lrc ? lrcPick(best.lrc) : null, notes };
}
const isSpotify = s => /^https:\/\/(open|play)\.spotify\.com\/(intl-[a-z]+\/)?track\/[A-Za-z0-9]+/.test(String(s).trim());

module.exports = { lyrics, setFetch, nameHints, findByWords, wordMatch, lineMatch, hookPhrases, hookLines, itunes, bestMatch, odesli, searchLinks, whereToBuy, isSpotify, norm };
