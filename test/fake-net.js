/* SI Music Editor tests: canned web answers for songlinks.js (AcoustID, iTunes Search, Odesli), so the tests never
 * go online. Used by test/unit-test.js and, through SME_FAKE_NET, by the app test. The data is made up. */
'use strict';
const state = { approved: false, calls: [], hf: [] };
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
const HF_TREE = [
  { type: 'directory', path: 'onnx' },
  ...['README.md', 'added_tokens.json', 'config.json', 'generation_config.json', 'merges.txt', 'normalizer.json', 'preprocessor_config.json',
    'special_tokens_map.json', 'tokenizer.json', 'tokenizer_config.json', 'vocab.json'].map((p, i) => ({ type: 'file', path: p, size: 200 + i * 37 })),
  ...[['encoder_model.onnx', 9000], ['encoder_model_fp16.onnx', 3000], ['encoder_model_fp16.onnx_data', 70000], ['encoder_model_quantized.onnx', 4000],
    ['decoder_model_merged.onnx', 8000], ['decoder_model_merged_q4.onnx', 5000], ['decoder_model_merged_quantized.onnx', 6000], ['decoder_model.onnx', 7000]]
    .map(([p, n]) => ({ type: 'file', path: 'onnx/' + p, size: n, lfs: { size: n } })),
];
// a file's made-up bytes: JSON files are JSON, the rest a pattern that names the file
function hfBytes(f) {
  if (/\.json$/.test(f.path)) { const s = JSON.stringify({ file: f.path, pad: '' }); return Buffer.from(s.slice(0, -2) + ' '.repeat(f.size - s.length) + '"}'); }
  const b = Buffer.alloc(f.size); for (let i = 0; i < f.size; i++) b[i] = (i * 7 + f.path.length) & 255; return b;
}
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
    if (term.includes('neon')) return json({ resultCount: 1, results: [{ trackName: 'Shiny Neon Night', artistName: 'The Test Band', collectionName: 'Made Up', trackTimeMillis: 241000, trackViewUrl: 'https://music.apple.com/us/album/x/1?i=9' }] });
    return json({ resultCount: 1, results: term.includes('rodeo') ? [SONG] : [] });
  }
  if (u.host === 'api.song.link') return json(ODESLI);
  // Hugging Face: a made-up Whisper with the file names transformers.js models use (tiny sizes)
  if (u.host === 'huggingface.co') {
    if (u.pathname === '/api/models/onnx-community/whisper-large-v3-turbo/tree/main') return json(HF_TREE);
    const m = u.pathname.match(/^\/onnx-community\/whisper-large-v3-turbo\/resolve\/main\/(.+)$/);
    const f = m && HF_TREE.find(x => x.type === 'file' && x.path === decodeURIComponent(m[1]));
    if (f) { state.hf.push(f.path); return new Response(hfBytes(f)); }
    return json({ error: 'Entry not found' }, 404);
  }
  if (u.host === 'lrclib.net') {
    const lrc = { id: 42, trackName: 'Rodeo In Space', artistName: 'The Test Band', albumName: 'Made Up', duration: 40, instrumental: false,
      plainLyrics: 'Up in the sky\nWe ride tonight', syncedLyrics: '[00:02.00] Up in the sky\n[00:06.00] We ride tonight\n[00:10.00] Count it in\n[00:20.00] Round we go\n[00:30.00] Space rodeo\n[00:38.00]' };
    // a song found from its words (the made-up transcriber's lines are in it)
    const hold = { id: 77, trackName: 'Hold On To The Sky', artistName: 'The Test Band', albumName: 'Made Up', duration: 40, instrumental: false,
      plainLyrics: 'Hold on to the sky\nWe dance till the morning\nTurn it around\nHold on to the sky', syncedLyrics: '[00:02.00] Hold on to the sky\n[00:06.20] We dance till the morning\n[00:20.40] Turn it around\n[00:30.00] Hold on to the sky' };
    const asked = `${u.searchParams.get('track_name') || ''} ${u.searchParams.get('q') || ''}`.toLowerCase();
    if (/hold on/.test(asked)) return json(u.pathname === '/api/get' ? hold : [hold]);
    // one song of a medley, found from a hook (its title) and a few whole lines; its title search finds nothing in LRCLIB
    const neon = { id: 88, trackName: 'Shiny Neon Night', artistName: 'The Test Band', albumName: 'Made Up', duration: 241, instrumental: false,
      plainLyrics: 'Lights are flashing on the boulevard\nShiny neon night\nEverybody moving with a beating heart\nShiny neon night\nTake my hand and spin me round the floor\nWe were born to shine', syncedLyrics: '' };
    if (u.pathname === '/api/get' && /neon/.test(asked)) return json(neon);
    if (u.pathname === '/api/get') return /rodeo/i.test(u.searchParams.get('track_name')) && /test band/i.test(u.searchParams.get('artist_name')) ? json(lrc) : json({ code: 404, name: 'TrackNotFound' }, 404);
    if (u.pathname === '/api/search') return json(/rodeo/i.test(u.searchParams.get('track_name') || u.searchParams.get('q') || '') ? [{ ...lrc, id: 43, duration: 200 }, lrc] : []);
  }
  return json({ error: 'not found' }, 404);
}
module.exports = fetchFake;
module.exports.state = state;
module.exports.HF_TREE = HF_TREE;
