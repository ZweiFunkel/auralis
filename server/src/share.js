import { db, getSetting } from './db.js';
import { nameKey } from './util.js';
import { titleKey } from './deezer.js';

// "Share" gives links to PUBLIC streaming services only (Spotify, Tidal, ...). Nothing here ever points at this server or its files.
const DAY = 86400e3;
const J = async (u, headers = {}) => {
  const r = await fetch(u, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'Auralis', ...headers } });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
};
const q = encodeURIComponent;

function fallback(artist, title) {
  const s = `${artist} ${title}`.trim();
  return {
    exact: false,
    spotify: `https://open.spotify.com/search/${q(s)}`,
    tidal: `https://tidal.com/search?q=${q(s)}`,
    youtube: `https://music.youtube.com/search?q=${q(s)}`,
    apple: `https://music.apple.com/de/search?term=${q(s)}`,
    deezer: `https://www.deezer.com/search/${q(s)}`,
    songlink: null,
  };
}

// Spotify "client credentials" (no user login): needs the app's client id + secret in the admin settings. Without them: search links.
let spTok = { v: null, exp: 0 };
async function spotifyToken() {
  const id = getSetting('spotify_client_id', ''), secret = getSetting('spotify_client_secret', '');
  if (!id || !secret) return null;
  if (spTok.v && spTok.exp > Date.now() + 30e3) return spTok.v;
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', signal: AbortSignal.timeout(8000),
    headers: { Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Error('spotify auth ' + r.status);
  const j = await r.json();
  spTok = { v: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return spTok.v;
}
async function spotifyFind(kind, artist, title, code) {
  const tok = await spotifyToken();
  if (!tok) return null;
  const tries = [];
  if (code) tries.push(kind === 'track' ? `isrc:${code}` : `upc:${code}`);
  tries.push(`${kind}:${title} artist:${artist}`);
  for (const query of tries) {
    const j = await J(`https://api.spotify.com/v1/search?type=${kind}&limit=5&q=${q(query)}`, { Authorization: 'Bearer ' + tok });
    const items = j[kind + 's']?.items || [];
    const hit = items.find((x) => titleKey(x.name) === titleKey(title) && x.artists?.some((a) => nameKey(a.name) === nameKey(artist))) || (query.startsWith('isrc:') || query.startsWith('upc:') ? items[0] : null);
    if (hit?.external_urls?.spotify) return hit.external_urls.spotify;
  }
  return null;
}

export async function resolve(kind, artist, title, code) {
  const key = `share:${kind}:${nameKey(artist)}|${titleKey(title)}:${getSetting('spotify_client_secret', '') ? 's' : 'n'}`;
  const hit = db.prepare('SELECT json, fetched FROM artist_info WHERE key=?').get(key);
  if (hit && Date.now() - hit.fetched < 30 * DAY) return JSON.parse(hit.json);
  const out = fallback(artist, title);
  if (code) out.spotify = `https://open.spotify.com/search/${q((kind === 'track' ? 'isrc:' : 'upc:') + code)}`, out.precise = true;
  let complete = true;
  try { // Deezer: free, no key, gives an exact link
    const s = await J(`https://api.deezer.com/search/${kind}?q=${q(artist + ' ' + title)}&limit=10`);
    const found = (s.data || []).find((x) => nameKey(x.artist?.name) === nameKey(artist) && titleKey(x.title || x.title_short) === titleKey(title));
    if (found?.link) out.deezer = found.link;
    if (found?.id) { // Spotify needs no login for a search by ISRC/UPC: it lists exactly this recording / release
      const d = await J(`https://api.deezer.com/${kind}/${found.id}`);
      const c = kind === 'track' ? d.isrc : d.upc;
      if (c) { out.spotify = `https://open.spotify.com/search/${q((kind === 'track' ? 'isrc:' : 'upc:') + c)}`; out.precise = true; }
    }
  } catch { complete = false; }
  try { const sp = await spotifyFind(kind, artist, title, code); if (sp) { out.spotify = sp; out.exact = true; } } catch (e) { if (e.message !== '403') complete = false; } // 403: the Spotify app owner has no Premium, keep the ISRC link
  if (complete) db.prepare('INSERT INTO artist_info(key,json,fetched) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched=excluded.fetched').run(key, JSON.stringify(out), Date.now());
  return out;
}

export function shareRoutes(api) {
  api.get('/share/track/:id', async (req, reply) => {
    const t = db.prepare('SELECT t.title, t.isrc, ar.name artist FROM tracks t JOIN artists ar ON ar.id=t.artist_id WHERE t.id=?').get(+req.params.id);
    if (!t) return reply.code(404).send({ error: 'not found' });
    return { title: t.title, artist: t.artist, text: `${t.artist} – ${t.title}`, ...(await resolve('track', t.artist, t.title, t.isrc)) };
  });
  api.get('/share/album/:id', async (req, reply) => {
    const a = db.prepare('SELECT al.title, ar.name artist FROM albums al JOIN artists ar ON ar.id=al.artist_id WHERE al.id=?').get(+req.params.id);
    if (!a) return reply.code(404).send({ error: 'not found' });
    return { title: a.title, artist: a.artist, text: `${a.artist} – ${a.title}`, ...(await resolve('album', a.artist, a.title, null)) };
  });
}
