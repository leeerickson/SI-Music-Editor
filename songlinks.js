// SI Music Editor: finding a song online (main process). Which song is this (AcoustID, from a fingerprint made on
// the computer), and where can a teacher buy or stream it (iTunes Search for the store page, then Odesli / song.link
// for the same song on Spotify, Apple Music, Amazon, YouTube Music...). Only the fingerprint, the song's length and
// the song's name are sent; never the music.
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

// ---------- AcoustID ----------
const ACOUSTID = 'https://api.acoustid.org/v2';
/** Identify a song from its Chromaprint fingerprint. Returns { matches: [{ title, artist, score, id }] } or { error, code }. */
async function identify({ fingerprint, duration, client, user }) {
  const form = new URLSearchParams({ client, duration: String(Math.round(duration)), fingerprint, meta: 'recordings+releasegroups+compress', format: 'json' });
  if (user) form.set('user', user);
  const j = await getJSON(`${ACOUSTID}/lookup`, { method: 'POST', body: form, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  if (!j || j.status !== 'ok') return { error: (j && j.error && j.error.message) || 'AcoustID didn\'t answer', code: j && j.error && j.error.code };
  const seen = new Map();
  for (const r of j.results || []) for (const rec of r.recordings || []) {
    if (!rec.title) continue;
    const artist = (rec.artists || []).map(a => a.name + (a.joinphrase || '')).join('').replace(/\s*$/, '') || (rec.artists || []).map(a => a.name).join(', ');
    const key = (artist + ' - ' + rec.title).toLowerCase(), n = (rec.releasegroups || []).length;
    const prev = seen.get(key);
    if (!prev || r.score > prev.score || (r.score === prev.score && n > prev.n)) seen.set(key, { title: rec.title, artist, score: r.score, id: rec.id, n });
  }
  const matches = [...seen.values()].sort((a, b) => b.score - a.score || b.n - a.n).slice(0, 5).map(({ n, ...m }) => m);
  return { matches };
}
/** Ask AcoustID for a user key for this computer: the teacher approves it on acoustid.org. */
async function requestLink({ client, device }) {
  const q = new URLSearchParams({ client, device: device || 'SI Music Editor', format: 'json' });
  const j = await getJSON(`${ACOUSTID}/user/request_link?${q}`);
  if (!j || j.status !== 'ok') return { error: (j && j.error && j.error.message) || 'AcoustID didn\'t answer' };
  return { user: j.user.apikey, code: j.user.link.code, url: j.user.link.url, expires: j.user.link.expires };
}
async function linkStatus({ client, user }) {
  const j = await getJSON(`${ACOUSTID}/user/link_status?${new URLSearchParams({ client, user, format: 'json' })}`);
  if (!j || j.status !== 'ok') return { status: 'unknown', error: j && j.error && j.error.message };
  return { status: (j.user && (j.user.status || j.user.link_status)) || j.link_status || 'unknown' };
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
const isSpotify = s => /^https:\/\/(open|play)\.spotify\.com\/(intl-[a-z]+\/)?track\/[A-Za-z0-9]+/.test(String(s).trim());

module.exports = { lyrics, setFetch, identify, requestLink, linkStatus, itunes, bestMatch, odesli, searchLinks, whereToBuy, isSpotify, norm };
