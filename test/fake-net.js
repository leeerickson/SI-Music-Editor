/* SI Music Editor tests: canned web answers for songlinks.js (AcoustID, iTunes Search, Odesli), so the tests never
 * go online. Used by test/unit-test.js and, through SME_FAKE_NET, by the app test. The data is made up. */
'use strict';
const state = { approved: false, calls: [] };
const json = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
const SONG = { trackName: 'Rodeo In Space', artistName: 'The Test Band', collectionName: 'Made Up', trackViewUrl: 'https://music.apple.com/us/album/rodeo-in-space/1?i=2',
  artworkUrl100: '', trackPrice: 1.29, currency: 'USD', trackTimeMillis: 150000, trackExplicitness: 'notExplicit' };
const ODESLI = {
  entityUniqueId: 'SPOTIFY_SONG::abc', pageUrl: 'https://song.link/s/abc',
  entitiesByUniqueId: { 'SPOTIFY_SONG::abc': { title: 'Rodeo In Space', artistName: 'The Test Band', thumbnailUrl: '' } },
  linksByPlatform: {
    spotify: { url: 'https://open.spotify.com/track/abc' }, appleMusic: { url: 'https://music.apple.com/us/album/1?i=2' },
    itunes: { url: 'https://music.apple.com/us/album/rodeo-in-space/1?i=2&app=itunes' }, amazonStore: { url: 'https://amazon.com/dp/B0TEST' },
    youtube: { url: 'https://www.youtube.com/watch?v=test' },
  },
};
async function fetchFake(url, opts = {}) {
  const u = new URL(url), body = opts.body ? new URLSearchParams(String(opts.body)) : null;
  state.calls.push(u.host + u.pathname);
  if (u.host === 'api.github.com' && /\/releases$/.test(u.pathname)) return json([
    { tag_name: 'model-v1', html_url: 'https://github.com/x/releases/tag/model-v1', assets: [] },
    { tag_name: 'v0.8.1', html_url: 'https://github.com/x/releases/tag/v0.8.1', assets: [] },
    { tag_name: 'v99.1.0-build7', prerelease: true, html_url: 'https://github.com/x/releases/tag/v99.1.0-build7',
      assets: [{ name: 'SI-Music-Editor-Setup-99.1.0.exe', size: 1, browser_download_url: 'https://example.invalid/a.exe' }, { name: 'SI-Music-Editor-99.1.0-mac.dmg', size: 1, browser_download_url: 'https://example.invalid/a.dmg' }, { name: 'SI-Music-Editor-99.1.0.AppImage', size: 1, browser_download_url: 'https://example.invalid/a.AppImage' }] },
    { tag_name: 'v99.2.0-build9', draft: true, html_url: '', assets: [] }]);
  if (u.host === 'api.acoustid.org') {
    if (u.pathname === '/v2/lookup') {
      if (!body.get('fingerprint') || !body.get('client')) return json({ status: 'error', error: { code: 2, message: 'missing parameter' } }, 400);
      if (!body.get('user') || !state.approved) return json({ status: 'error', error: { code: 21, message: 'user key required' } }, 400);
      return json({ status: 'ok', results: [{ score: 0.97, id: 'r1', recordings: [
        { id: 'rec1', title: 'Rodeo In Space', artists: [{ name: 'The Test Band' }], releasegroups: [{}, {}] },
        { id: 'rec2', title: 'Rodeo In Space', artists: [{ name: 'The Test Band' }], releasegroups: [{}] },
        { id: 'rec3', title: 'Rodeo In Space (Remix)', artists: [{ name: 'The Test Band', joinphrase: ' feat. ' }, { name: 'DJ Fake' }] }] }] });
    }
    if (u.pathname === '/v2/user/request_link') return json({ status: 'ok', user: { apikey: 'testUserKey123', link: { code: 'ABCD-1234', url: 'https://acoustid.org/link?code=ABCD-1234', expires: 600 } } });
    if (u.pathname === '/v2/user/link_status') { state.approved = true; return json({ status: 'ok', user: { status: 'approved' } }); }
  }
  if (u.host === 'itunes.apple.com') {
    const term = (u.searchParams.get('term') || '').toLowerCase();
    return json({ resultCount: 1, results: term.includes('rodeo') ? [SONG] : [] });
  }
  if (u.host === 'api.song.link') return json(ODESLI);
  if (u.host === 'lrclib.net') {
    const lrc = { id: 42, trackName: 'Rodeo In Space', artistName: 'The Test Band', albumName: 'Made Up', duration: 40, instrumental: false,
      plainLyrics: 'Up in the sky\nWe ride tonight', syncedLyrics: '[00:02.00] Up in the sky\n[00:06.00] We ride tonight\n[00:10.00] Count it in\n[00:20.00] Round we go\n[00:30.00] Space rodeo\n[00:38.00]' };
    if (u.pathname === '/api/get') return /rodeo/i.test(u.searchParams.get('track_name')) && /test band/i.test(u.searchParams.get('artist_name')) ? json(lrc) : json({ code: 404, name: 'TrackNotFound' }, 404);
    if (u.pathname === '/api/search') return json(/rodeo/i.test(u.searchParams.get('track_name') || u.searchParams.get('q') || '') ? [{ ...lrc, id: 43, duration: 200 }, lrc] : []);
  }
  return json({ error: 'not found' }, 404);
}
module.exports = fetchFake;
module.exports.state = state;
