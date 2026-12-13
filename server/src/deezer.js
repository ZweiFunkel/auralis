import { db } from './db.js';
import { nameKey } from './util.js';

// Deezer's public API (no key): artist photo, most popular tracks and related artists. Cached for a week.
const API = 'https://api.deezer.com';
const TTL = 7 * 86400e3, TTL_MISS = 6 * 3600e3;
const J = async (p) => {
  const r = await fetch(API + p, { signal: AbortSignal.timeout(6000), headers: { 'User-Agent': 'Auralis' } });
  if (!r.ok) throw new Error(`deezer ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || 'deezer error');
  return j;
};
const inflight = new Map();

// album cover from Deezer: the artist has to match exactly, the title exactly or as a part of the other
export async function deezerAlbumCover(artist, title) {
  try {
    // the field search sometimes finds nothing for names it knows: then the plain search
    let s = await J(`/search/album?q=${encodeURIComponent(`artist:"${artist}" album:"${title}"`)}&limit=10`);
    if (!s.data?.length) s = await J(`/search/album?q=${encodeURIComponent(`${artist} ${title}`)}&limit=15`);
    const want = nameKey(title), who = nameKey(artist);
    const mine = (s.data || []).filter((x) => nameKey(x.artist?.name) === who);
    const hit = mine.find((x) => nameKey(x.title) === want) || mine.find((x) => want && (nameKey(x.title).includes(want) || want.includes(nameKey(x.title))));
    return hit?.cover_xl || hit?.cover_big || null;
  } catch { return null; }
}

// last resort for albums Deezer does not know by title (compilations, samplers): the cover of the album a song of it is on, same artist and song title
export async function deezerTrackCover(artist, title) {
  try {
    let s = await J(`/search/track?q=${encodeURIComponent(`artist:"${artist}" track:"${title}"`)}&limit=10`);
    if (!s.data?.length) s = await J(`/search/track?q=${encodeURIComponent(`${artist} ${title}`)}&limit=15`);
    const want = nameKey(title), who = nameKey(artist);
    const hit = (s.data || []).find((x) => nameKey(x.artist?.name) === who && (nameKey(x.title_short || x.title) === want || nameKey(x.title) === want));
    return hit?.album?.cover_xl || hit?.album?.cover_big || null;
  } catch { return null; }
}

export function deezerArtist(name) {
  const key = `dz:${nameKey(name)}`;
  const hit = db.prepare('SELECT json, fetched FROM artist_info WHERE key=?').get(key);
  if (hit) {
    const v = JSON.parse(hit.json);
    if (Date.now() - hit.fetched < (v ? TTL : TTL_MISS)) return Promise.resolve(v);
  }
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    let out = null;
    try {
      const s = await J(`/search/artist?q=${encodeURIComponent(name)}&limit=5`);
      // several artists can share a name key ("Adele" and "Adele & Andy"): an exact spelling wins, then the one with the most fans
      const same = (s.data || []).filter((x) => nameKey(x.name) === nameKey(name));
      let a = same.sort((x, y) => (String(y.name).toLowerCase() === String(name).toLowerCase()) - (String(x.name).toLowerCase() === String(name).toLowerCase()) || (y.nb_fan || 0) - (x.nb_fan || 0))[0];
      if (same.length > 1) {
        // several artists with this name: take the one whose hits contain songs we have of this artist (fans only break a tie)
        const mine = new Set(db.prepare('SELECT t.title FROM tracks t JOIN artists ar ON ar.id=t.artist_id WHERE ar.norm=?').all(nameKey(name)).map((r) => nameKey(r.title)));
        let best = null;
        for (const c of same.slice(0, 4)) {
          const top = await J(`/artist/${c.id}/top?limit=50`).catch(() => ({ data: [] }));
          const hit = (top.data || []).filter((t) => mine.has(nameKey(t.title_short || t.title))).length;
          if (!best || hit > best.hit || (hit === best.hit && (c.nb_fan || 0) > (best.c.nb_fan || 0))) best = { c, hit };
        }
        if (best) a = best.c;
      }
      if (a) {
        const [top, rel] = await Promise.all([J(`/artist/${a.id}/top?limit=50`).catch(() => ({ data: [] })), J(`/artist/${a.id}/related?limit=14`).catch(() => ({ data: [] }))]);
        out = {
          id: a.id, name: a.name, picture: a.picture_xl || a.picture_big || null,
          top: (top.data || []).map((t) => t.title_short || t.title),
          related: (rel.data || []).map((r) => ({ name: r.name, picture: r.picture_big || r.picture_medium || null })),
        };
      }
    } catch { return null; } // network trouble: do not cache, try again next time
    finally { inflight.delete(key); }
    db.prepare('INSERT INTO artist_info(key,json,fetched) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched=excluded.fetched').run(key, JSON.stringify(out), Date.now());
    return out;
  })();
  inflight.set(key, p);
  return p;
}

// "Song (Remastered 2011)" / "Song - Live" -> "song"
export const titleKey = (t) => nameKey(String(t).replace(/\s*[([-].*$/, '')) || nameKey(t);

// free-text search for the "request" page: songs, albums and artists from Deezer's catalog (much fuller than MusicBrainz)
export async function deezerSearch(q) {
  const enc = encodeURIComponent(q);
  const [tr, al, ar] = await Promise.all([
    J(`/search/track?q=${enc}&limit=30`).catch(() => ({ data: [] })),
    J(`/search/album?q=${enc}&limit=20`).catch(() => ({ data: [] })),
    J(`/search/artist?q=${enc}&limit=8`).catch(() => ({ data: [] })),
  ]);
  return {
    tracks: (tr.data || []).map((x) => ({ id: x.id, title: x.title, artist: x.artist?.name || '', album: x.album?.title || '', cover: x.album?.cover_medium || null, duration: x.duration || 0 })),
    albums: (al.data || []).map((x) => ({ deezerId: x.id, title: x.title, artist: x.artist?.name || '', cover: x.cover_medium || null, total: x.nb_tracks || 0, type: x.record_type || '' })),
    artists: (ar.data || []).map((x) => ({ deezerId: x.id, name: x.name, image: x.picture_medium || null, fans: x.nb_fan || 0 })),
  };
}
