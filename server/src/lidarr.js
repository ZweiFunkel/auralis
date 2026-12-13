// Asks Lidarr to fetch albums for songs we don't have. Field names follow the Lidarr v1 API; verify against your Lidarr version
// (Swagger at <lidarr>/api/v1 docs) if a request is rejected - errors are stored in wanted.note and shown in the UI.
import { db, getSetting, setSetting } from './db.js';
import { norm, addWishes, likeWishes } from './wanted.js';

const URL_ = (process.env.LIDARR_URL || '').replace(/\/$/, '');
const KEY = process.env.LIDARR_API_KEY || '';
export const lidarrConfigured = !!(URL_ && KEY);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Lidarr's metadata server (api.lidarr.audio) throws sporadic 500s: retry reads a few times
async function L(path, opts = {}) {
  for (let i = 0; ; i++) {
    try { return await Lraw(path, opts); } catch (e) {
      const transient = e.status >= 500 || e.name === 'TimeoutError' || e.cause?.code === 'ECONNRESET';
      if (i < 3 && transient && (opts.method || 'GET') === 'GET') { await sleep(900 * (i + 1)); continue; }
      throw e;
    }
  }
}

export const lidarrApi = (path) => L(path);

async function Lraw(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${URL_}/api/v1${path}`, {
    method, headers: { 'X-Api-Key': KEY, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw Object.assign(new Error(`Lidarr ${res.status}: ${(await res.text()).slice(0, 300)}`), { status: res.status });
  return res.status === 204 ? null : res.json();
}

let defaults;
async function getDefaults() {
  if (defaults) return defaults;
  const [roots, quals, metas] = await Promise.all([L('/rootfolder'), L('/qualityprofile'), L('/metadataprofile')]);
  const pick = (list, name) => list.find((x) => x.name === name) || list[0];
  if (!roots[0] || !quals[0] || !metas[0]) throw new Error('Lidarr: root folder / quality profile / metadata profile missing');
  defaults = {
    root: (process.env.LIDARR_ROOT || roots[0].path),
    q: pick(quals, process.env.LIDARR_QUALITY_PROFILE).id,
    m: pick(metas, process.env.LIDARR_METADATA_PROFILE).id,
  };
  return defaults;
}

async function findAlbum(artist, album, title) {
  const terms = [album && `${artist} ${album}`, `${artist} ${title}`].filter(Boolean);
  for (const term of terms) {
    const res = await L(`/album/lookup?term=${encodeURIComponent(term)}`);
    const a = norm(artist);
    const same = res.filter((r) => norm(r.artist?.artistName) === a || norm(r.artist?.artistName).includes(a) || a.includes(norm(r.artist?.artistName)));
    const pick = same.find((r) => album && norm(r.title) === norm(album)) || same[0];
    if (pick) return pick;
  }
  return null;
}

async function requestAlbum({ artist, album, title }) {
  const pick = await findAlbum(artist, album, title);
  if (!pick) return { status: 'notfound', note: 'not in Lidarr/MusicBrainz lookup' };
  return requestPicked(pick);
}

// pick = an object returned by Lidarr's /album/lookup
async function requestPicked(pick, userId) {
  if (pick.id) {
    // known to Lidarr already: make sure it is monitored and trigger a search
    await L('/album/monitor', { method: 'PUT', body: { albumIds: [pick.id], monitored: true } });
    await L('/command', { method: 'POST', body: { name: 'AlbumSearch', albumIds: [pick.id] } });
    wishAlbumTracks(pick.id, pick, userId).catch(() => {});
    return { status: 'requested' };
  }
  const d = await getDefaults();
  let created = null;
  try {
    created = await L('/album', {
      method: 'POST',
      body: {
        ...pick, monitored: true, anyReleaseOk: true, addOptions: { searchForNewAlbum: true },
        artist: {
          ...pick.artist, qualityProfileId: d.q, metadataProfileId: d.m, rootFolderPath: d.root, monitored: true,
          monitorNewItems: 'none', addOptions: { monitor: 'none', searchForMissingAlbums: false },
        },
      },
    });
  } catch (e) {
    if (!/already|exists/i.test(e.message)) throw e;
  }
  // the artist was added as "monitor none", which can switch the new album off again: turn it on and search, explicitly
  let id = created?.id;
  if (!id && pick.foreignAlbumId) id = (await L(`/album?foreignAlbumId=${encodeURIComponent(pick.foreignAlbumId)}`).catch(() => []))[0]?.id;
  if (id) {
    await L('/album/monitor', { method: 'PUT', body: { albumIds: [id], monitored: true } });
    await L('/command', { method: 'POST', body: { name: 'AlbumSearch', albumIds: [id] } });
    wishAlbumTracks(id, pick, userId).catch(() => {});
  }
  return { status: 'requested' };
}

// every song of a requested album is also handed over as a wish (Lidarr needs a moment to load the track list of a new album)
async function wishAlbumTracks(albumId, pick, userId) {
  const artist = pick.artist?.artistName || '';
  for (let i = 0; i < 8; i++) {
    const tracks = await L(`/track?albumId=${albumId}`).catch(() => []);
    if (tracks.length) {
      const ids = addWishes(tracks.filter((t) => !JUNK_TITLE.test(t.title)).map((t) => ({ title: t.title, artist, album: pick.title })), 'discover');
      if (userId) likeWishes(userId, ids, 'album'); // requested = in the playlist "Meine Anfragen" (greyed out until it arrives)
      console.log(JSON.stringify({ t: new Date().toISOString(), event: 'discover_wishes', album: pick.title, tracks: tracks.length, wishes: ids.length }));
      return ids.length;
    }
    await sleep(8000);
  }
  return 0;
}
// "add to my music" for an album that is already requested
export async function saveAlbumForUser(foreignAlbumId, userId) {
  const a = (await L(`/album?foreignAlbumId=${encodeURIComponent(foreignAlbumId)}`).catch(() => []))[0];
  if (!a?.id) throw Object.assign(new Error('album not in Lidarr'), { status: 404 });
  return wishAlbumTracks(a.id, { title: a.title, artist: a.artist || { artistName: '' } }, userId);
}

// does this release have more songs than we hold? (audio plays come in parts: "Teil 01 ... Teil 08") -> { foreignAlbumId, total } or null
export async function albumTotal(artist, title) {
  const res = await L('/album/lookup?term=' + encodeURIComponent(artist + ' ' + title)).catch(() => []);
  const a = res.find((x) => norm(x.title) === norm(title) && norm(x.artist?.artistName || '') === norm(artist)) || res.find((x) => norm(x.title) === norm(title));
  if (!a) return null;
  const total = a.statistics?.trackCount || Math.max(0, ...(a.releases || []).map((r) => r.trackCount || 0));
  return total ? { foreignAlbumId: a.foreignAlbumId, total } : null;
}

// Lidarr does not know the release: Deezer's track list is the second opinion
export async function deezerAlbumTotal(artist, title) {
  const r = await (await fetch('https://api.deezer.com/search/album?q=' + encodeURIComponent(artist + ' ' + title) + '&limit=10', { signal: AbortSignal.timeout(15000) })).json();
  const a = (r.data || []).find((x) => norm(x.title) === norm(title) && norm(x.artist?.name || '') === norm(artist)) || (r.data || []).find((x) => norm(x.title) === norm(title));
  if (!a) return null;
  const full = await (await fetch('https://api.deezer.com/album/' + a.id, { signal: AbortSignal.timeout(15000) })).json();
  return full.nb_tracks ? { deezerId: a.id, total: full.nb_tracks } : null;
}
// every song of a Deezer album becomes a wish (-> library service) and lands in the user's "Meine Anfragen"
export async function wishAlbumFromDeezer(deezerId, userId) {
  const al = await (await fetch('https://api.deezer.com/album/' + deezerId, { signal: AbortSignal.timeout(15000) })).json();
  const tracks = ((await (await fetch('https://api.deezer.com/album/' + deezerId + '/tracks?limit=200', { signal: AbortSignal.timeout(15000) })).json()).data || []);
  const ids = addWishes(tracks.map((t) => ({ title: t.title, artist: al.artist?.name || t.artist?.name || '', album: al.title, isrc: t.isrc })), 'discover');
  if (userId) likeWishes(userId, ids, 'album');
  return ids.length;
}

// ---- "discover": search the web via Lidarr (MusicBrainz), request albums/artists, show download progress ----
const img = (list, type) => list?.find((i) => i.coverType === type)?.remoteUrl || list?.[0]?.remoteUrl || null;

export async function discover(term) {
  const enc = encodeURIComponent(term);
  const [albums, artists] = await Promise.all([L(`/album/lookup?term=${enc}`), L(`/artist/lookup?term=${enc}`)]);
  return {
    albums: albums.slice(0, 40).map((a) => ({
      foreignAlbumId: a.foreignAlbumId, title: a.title, artist: a.artist?.artistName, foreignArtistId: a.artist?.foreignArtistId,
      year: a.releaseDate ? +a.releaseDate.slice(0, 4) : null, type: a.albumType, cover: img(a.images, 'cover'),
      inLidarr: !!a.id, have: a.statistics?.trackFileCount ?? 0, total: a.statistics?.trackCount ?? 0,
    })),
    artists: artists.slice(0, 12).map((a) => ({
      foreignArtistId: a.foreignArtistId, name: a.artistName, info: a.disambiguation || a.artistType || '', image: img(a.images, 'poster') || img(a.images, 'fanart'),
      inLidarr: !!a.id,
    })),
  };
}

export async function requestAlbumById(foreignAlbumId, userId) {
  const res = await L(`/album/lookup?term=${encodeURIComponent(`lidarr:${foreignAlbumId}`)}`);
  if (!res[0]) throw Object.assign(new Error('album not found'), { status: 404 });
  return requestPicked(res[0], userId);
}

export async function requestArtistById(foreignArtistId) {
  const res = await L(`/artist/lookup?term=${encodeURIComponent(`lidarr:${foreignArtistId}`)}`);
  const a = res[0];
  if (!a) throw Object.assign(new Error('artist not found'), { status: 404 });
  if (a.id) {
    await L(`/artist/editor`, { method: 'PUT', body: { artistIds: [a.id], monitored: true } });
    await L('/command', { method: 'POST', body: { name: 'ArtistSearch', artistId: a.id } });
    return { status: 'requested' };
  }
  const d = await getDefaults();
  await L('/artist', {
    method: 'POST',
    body: { ...a, qualityProfileId: d.q, metadataProfileId: d.m, rootFolderPath: d.root, monitored: true, monitorNewItems: 'all', addOptions: { monitor: 'all', searchForMissingAlbums: true } },
  });
  return { status: 'requested' };
}

// ---- following: Lidarr monitors the artist's future releases and downloads them by itself ----
async function lookupArtist({ name, mbid }) {
  if (mbid) return (await L(`/artist/lookup?term=${encodeURIComponent(`lidarr:${mbid}`)}`))[0] || null;
  const res = await L(`/artist/lookup?term=${encodeURIComponent(name)}`);
  return res.find((x) => norm(x.artistName) === norm(name)) || null;
}

export async function followInLidarr({ name, mbid }) {
  const a = await lookupArtist({ name, mbid });
  if (!a) return { status: 'notfound' };
  if (a.id) {
    await L('/artist/editor', { method: 'PUT', body: { artistIds: [a.id], monitored: true, monitorNewItems: 'all' } });
  } else {
    const d = await getDefaults();
    await L('/artist', {
      method: 'POST',
      body: { ...a, qualityProfileId: d.q, metadataProfileId: d.m, rootFolderPath: d.root, monitored: true, monitorNewItems: 'all', addOptions: { monitor: 'future', searchForMissingAlbums: false } },
    });
  }
  return { status: 'following', mbid: a.foreignArtistId };
}

// safety net: every followed artist must be monitored for new releases in Lidarr (a follow made while Lidarr was down, or before this existed, would be missed)
export async function reconcileFollows(follows) {
  const all = await L('/artist');
  const by = new Map(all.map((a) => [norm(a.artistName), a]));
  const todo = follows.filter((f) => { const a = by.get(f.key); return !a || !a.monitored || a.monitorNewItems !== 'all'; });
  const out = { followed: follows.length, fixed: 0, notFound: [], failed: 0 };
  for (const f of todo) {
    try {
      const r = await followInLidarr({ name: f.name, mbid: f.mbid });
      if (r.status === 'following') out.fixed++; else out.notFound.push(f.name);
    } catch { out.failed++; }
    await new Promise((r) => setTimeout(r, 2500)); // gentle: Lidarr looks artists up on MusicBrainz
  }
  return out;
}

export async function unfollowInLidarr({ name, mbid }) {
  const a = await lookupArtist({ name, mbid });
  if (a?.id) await L('/artist/editor', { method: 'PUT', body: { artistIds: [a.id], monitorNewItems: 'none' } });
}

// bio, picture, genres for the artist profile page (cached by the caller)
export async function artistInfo({ name, mbid }) {
  const a = await lookupArtist({ name, mbid });
  if (!a) return null;
  const pick = (t) => a.images?.find((i) => i.coverType === t)?.remoteUrl || null;
  return {
    mbid: a.foreignArtistId, name: a.artistName, bio: a.overview || '', image: pick('poster') || pick('fanart') || a.images?.[0]?.remoteUrl || null, banner: pick('fanart'),
    genres: a.genres || [], status: a.status || '', type: a.artistType || '', links: (a.links || []).slice(0, 8).map((l) => ({ name: l.name, url: l.url })),
  };
}

// Lidarr's default metadata profile only allows studio albums. "Download everything" needs one that allows every release type.
let allProfileId = null;
async function ensureAllProfile() {
  if (allProfileId) return allProfileId;
  const list = await L('/metadataprofile');
  const have = list.find((p) => p.name === 'Auralis Alles');
  if (have) return (allProfileId = have.id);
  const schema = await L('/metadataprofile/schema');
  const allow = (arr) => arr.map((t) => ({ ...t, allowed: true }));
  const created = await L('/metadataprofile', {
    method: 'POST',
    body: { ...schema, name: 'Auralis Alles', primaryAlbumTypes: allow(schema.primaryAlbumTypes), secondaryAlbumTypes: allow(schema.secondaryAlbumTypes), releaseStatuses: allow(schema.releaseStatuses) },
  });
  return (allProfileId = created.id);
}

async function waitCommand(id, timeoutMs = 90000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const c = await L(`/command/${id}`);
    if (c.status === 'completed' || c.status === 'failed') return c.status;
    await sleep(2000);
  }
  return 'timeout';
}

// admin: everything an artist has released (all release types, all albums monitored, then searched)
export async function downloadWholeArtist({ name, mbid }) {
  const a = await lookupArtist({ name, mbid });
  if (!a) { const n = await wishArtistFromDeezer(name).catch(() => 0); return { status: n ? 'wishes' : 'notfound', songs: n }; }
  const profile = await ensureAllProfile();
  let id = a.id;
  if (!id) {
    const d = await getDefaults();
    const added = await L('/artist', {
      method: 'POST',
      body: { ...a, qualityProfileId: d.q, metadataProfileId: profile, rootFolderPath: d.root, monitored: true, monitorNewItems: 'all', addOptions: { monitor: 'all', searchForMissingAlbums: true } },
    });
    wishArtistAlbums(added.id, a.artistName || name).then((n) => n || wishArtistFromDeezer(name)).catch(() => {});
    return { status: 'requested', id: added.id };
  }
  await L('/artist/editor', { method: 'PUT', body: { artistIds: [id], monitored: true, monitorNewItems: 'all', metadataProfileId: profile } });
  // the new profile only takes effect after Lidarr refreshes the artist: wait for it, then monitor everything it found
  const refresh = await L('/command', { method: 'POST', body: { name: 'RefreshArtist', artistId: id } });
  await waitCommand(refresh.id);
  const ids = (await L(`/album?artistId=${id}`)).map((x) => x.id);
  if (ids.length) await L('/album/monitor', { method: 'PUT', body: { albumIds: ids, monitored: true } });
  await L('/command', { method: 'POST', body: { name: 'ArtistSearch', artistId: id } });
  wishArtistAlbums(id, a.artistName || name).then((n) => n || wishArtistFromDeezer(name)).catch(() => {});
  return { status: 'requested', albums: ids.length };
}

// every song of every album of the artist becomes a wish as well (then the library service gets them too); waits while Lidarr loads a new artist
// only real releases: albums / EPs / singles, no live, compilation, remix, demo, karaoke or instrumental versions, and each song once
const JUNK_ALBUM = /\b(live|compilation|remix(es)?|demo|karaoke|instrumental|tribute|bootleg|mixtape|dj.?mix|soundtrack)\b/i;
const JUNK_TITLE = /\b(karaoke|instrumental|demo|live (at|in|from)|remix|acoustic version|sped up|slowed|8d)\b|\(live\b/i;
const goodAlbum = (al) => ['Album', 'EP', 'Single'].includes(al.albumType || 'Album') && !(al.secondaryTypes || []).length && !JUNK_ALBUM.test(al.title || '');
const baseTitle = (s) => norm(String(s).replace(/\s*[([-]\s*(remaster(ed)?|deluxe|bonus|\d{4} .*|single version|album version|radio edit).*$/i, ''));
async function wishArtistAlbums(artistId, artistName) {
  let albums = [];
  for (let i = 0; i < 12 && !albums.length; i++) { albums = await L(`/album?artistId=${artistId}`).catch(() => []); if (!albums.length) await sleep(15000); }
  const seen = new Set();
  let songs = 0;
  for (const al of albums.filter(goodAlbum)) {
    const tracks = (await L(`/track?albumId=${al.id}`).catch(() => [])).filter((t) => !JUNK_TITLE.test(t.title) && !seen.has(baseTitle(t.title)));
    for (const t of tracks) seen.add(baseTitle(t.title));
    songs += addWishes(tracks.map((t) => ({ title: t.title, artist: artistName, album: al.title })), 'discover').length;
  }
  console.log(JSON.stringify({ t: new Date().toISOString(), event: 'artist_wishes', artist: artistName, albums: albums.length, songs }));
  return songs;
}

// Lidarr does not know the artist (or finds nothing): the discography comes from Deezer (what other services list), and goes to the library service as wishes
export async function wishArtistFromDeezer(name, userId = null) {
  const get = async (u) => (await fetch(u, { signal: AbortSignal.timeout(15000) })).json();
  const found = (await get(`https://api.deezer.com/search/artist?q=${encodeURIComponent(name)}&limit=5`)).data || [];
  const ar = found.find((x) => norm(x.name) === norm(name)) || found[0];
  if (!ar) return 0;
  const albums = ((await get(`https://api.deezer.com/artist/${ar.id}/albums?limit=100`)).data || []).filter((a) => ['album', 'ep', 'single'].includes(a.record_type) && !JUNK_ALBUM.test(a.title));
  const seen = new Set();
  let songs = 0;
  for (const al of albums) {
    const tracks = ((await get(`https://api.deezer.com/album/${al.id}/tracks?limit=100`)).data || []).filter((t) => !JUNK_TITLE.test(t.title) && !seen.has(baseTitle(t.title)));
    for (const t of tracks) seen.add(baseTitle(t.title));
    const ids = addWishes(tracks.map((t) => ({ title: t.title, artist: ar.name, album: al.title, isrc: t.isrc })), 'discover');
    if (userId) likeWishes(userId, ids, 'album'); // shows up in the person's "Meine Anfragen"
    songs += ids.length;
    await sleep(250);
  }
  console.log(JSON.stringify({ t: new Date().toISOString(), event: 'artist_wishes_deezer', artist: ar.name, albums: albums.length, songs }));
  return songs;
}

// the artist's full discography as Lidarr knows it, with how much of each release we already have
export async function artistCatalog({ name, mbid }) {
  const a = await lookupArtist({ name, mbid });
  if (!a?.id) return [];
  return (await L(`/album?artistId=${a.id}`)).map((x) => ({
    foreignAlbumId: x.foreignAlbumId, title: x.title, year: x.releaseDate ? +x.releaseDate.slice(0, 4) : null, type: x.albumType || 'Album',
    have: x.statistics?.trackFileCount ?? 0, total: x.statistics?.trackCount ?? 0, cover: img(x.images, 'cover'),
  }));
}

// albums announced for the next days (monitored artists only)
export async function upcomingAlbums(days = 45, back = 0) {
  const start = new Date(Date.now() - back * 86400e3).toISOString().slice(0, 10);
  const end = new Date(Date.now() + days * 86400e3).toISOString().slice(0, 10);
  const r = await L(`/calendar?start=${start}&end=${end}&unmonitored=false&includeArtist=true`);
  return r.map((a) => ({ id: a.foreignAlbumId, title: a.title, artist: a.artist?.artistName || '', date: a.releaseDate }));
}

// monitored albums Lidarr has searched for but found no release (yet). Lidarr keeps retrying via RSS.
export async function missingList() {
  const r = await L('/wanted/missing?page=1&pageSize=50&sortKey=albums.lastSearchTime&sortDirection=descending&includeArtist=true&monitored=true');
  return (r.records || []).map((a) => ({ id: a.id, title: a.title, artist: a.artist?.artistName || '', type: a.albumType, lastSearch: a.lastSearchTime || null }));
}
export async function searchAlbumAgain(id) {
  await L('/command', { method: 'POST', body: { name: 'AlbumSearch', albumIds: [+id] } });
}

// one readable reason per queue entry instead of hundreds of identical per-file messages
function reasonOf(r) {
  const msgs = (r.statusMessages || []).flatMap((m) => m.messages || []).concat((r.statusMessages || []).map((m) => m.title || ''));
  const text = msgs.join(' | ');
  const m = /(\d+(?:\.\d+)?) % vs (\d+) %/.exec(text);
  if (m) return `Album passt nicht zum Release (${m[1]} % statt ${m[2]} %), oft doppelte Versionen (Clean + Explicit)`;
  if (/not an upgrade/i.test(text)) return 'Bereits in besserer oder gleicher Qualität vorhanden';
  if (/permission|denied|access/i.test(text)) return 'Keine Schreibrechte im Zielordner';
  if (/no audio files/i.test(text)) return 'Download enthält keine Audiodateien';
  return (r.errorMessage || (r.statusMessages || [])[0]?.title || '').slice(0, 160) || null;
}

const VIDEO_RELEASE = /\b(x26[45]|h\.?26[45]|(720|1080|2160)[pi]|hdtv|bluray|dvd(rip)?|xvid)\b|\.(ts|vob|mkv|flv|avi|mp4)\/?$/i;
export async function downloadQueue() {
  const q = await L('/queue?page=1&pageSize=50&includeArtist=true&includeAlbum=true');
  return (q.records || []).map((r) => ({
    id: r.id, albumId: r.albumId, title: r.album?.title || r.title, artist: r.artist?.artistName || '', status: r.trackedDownloadState || r.status,
    progress: r.size ? Math.round(((r.size - r.sizeleft) / r.size) * 100) : 0, timeleft: r.timeleft && r.timeleft !== '00:00:00' ? r.timeleft : null,
    failed: r.trackedDownloadState === 'importFailed' || r.status === 'failed', reason: reasonOf(r),
    // a music video / concert release: Lidarr can never import it (the video worker picks the files up from the download folder)
    video: VIDEO_RELEASE.test(r.title || '') && /eligible for import|no audio files/i.test((r.statusMessages || []).flatMap((m) => m.messages || []).join(' ')),
  }));
}

// remove a bad release from the queue and the download client, put it on Lidarr's blocklist and let Lidarr search for another one
export async function retryQueueItem(id, { blocklist = true, research = true } = {}) {
  await L(`/queue/${+id}?removeFromClient=true&blocklist=${blocklist}&skipRedownload=${!research}`, { method: 'DELETE' });
}

// every few minutes: failed imports are blocklisted and searched again, max 3 times per album, then admins are told
const tries = new Map(); // albumId -> count
const squash = (x) => String(x || '').toLowerCase().replace(/&amp;/g, '&').replace(/[^a-z0-9]+/g, '');
function videosDone(title) {
  const key = squash(title).slice(0, 24);
  if (key.length < 8) return false;
  const rows = db.prepare('SELECT src, status FROM videos').all().filter((v) => squash(v.src).includes(key));
  return rows.length > 0 && rows.every((v) => v.status === 'ready' || v.status === 'skip' || v.status === 'failed');
}
export async function healQueue(onGiveUp) {
  if (!lidarrConfigured) return 0;
  let n = 0;
  for (const r of await downloadQueue()) {
    if (r.video) { // only once the video worker has taken what it needs (removing a finished download makes the download client delete the files)
      if (!videosDone(r.title)) continue;
      try { await L(`/queue/${r.id}?removeFromClient=false&blocklist=true&skipRedownload=true`, { method: 'DELETE' }); n++; } catch { /* next round */ }
      continue;
    }
    if (!r.failed) continue;
    const k = r.albumId || r.id;
    const c = tries.get(k) || 0;
    if (c >= 3) { if (c === 3) { tries.set(k, 4); onGiveUp?.(r); } continue; }
    tries.set(k, c + 1);
    try { await retryQueueItem(r.id); n++; } catch { /* next round */ }
    await sleep(1500);
  }
  return n;
}

const pending = db.prepare("SELECT * FROM wanted WHERE status='pending' AND (next_try IS NULL OR next_try < ?) ORDER BY id LIMIT 600");
const bump = db.prepare('UPDATE wanted SET tries=tries+1, next_try=?, status=CASE WHEN tries+1 >= 5 THEN ? ELSE status END, note=CASE WHEN tries+1 >= 5 THEN ? ELSE note END WHERE id=?');
const setStatus = db.prepare('UPDATE wanted SET status=?, note=?, requested=? WHERE id=?');
let running = false;

export const lidarrState = { running: false, last: null, error: null };

// albums that Lidarr already has but never switched on (an older bug), and wanted songs whose album is known to Lidarr already
let repairedAt = 0;
async function repairAlbums(force = false) {
  if (!force && (Date.now() - repairedAt < 6 * 3600e3 || Date.now() - Number(getSetting('lidarr_repair_at', 0)) < 6 * 3600e3)) return;
  repairedAt = Date.now(); setSetting('lidarr_repair_at', repairedAt);
  const albums = await L('/album');
  const idx = new Map(albums.map((a) => [`${norm(a.artist?.artistName)}|${norm(a.title)}`, a]));
  const fix = new Set();
  let adopted = 0;
  for (const w of db.prepare("SELECT id, artist, album, status FROM wanted WHERE track_id IS NULL AND album IS NOT NULL AND status IN ('pending','requested')").all()) {
    const a = idx.get(`${norm(String(w.artist).split(/[,;&]/)[0])}|${norm(w.album)}`);
    if (!a) continue;
    if ((a.statistics?.trackFileCount || 0) === 0 && !a.monitored) fix.add(a.id);
    if (w.status === 'pending') { db.prepare("UPDATE wanted SET status='requested', requested=? WHERE id=?").run(Date.now(), w.id); adopted++; }
  }
  const ids = [...fix];
  for (let i = 0; i < ids.length; i += 25) {
    const chunk = ids.slice(i, i + 25);
    await L('/album/monitor', { method: 'PUT', body: { albumIds: chunk, monitored: true } });
    await L('/command', { method: 'POST', body: { name: 'AlbumSearch', albumIds: chunk } });
    await sleep(1500);
  }
  console.log(JSON.stringify({ t: new Date().toISOString(), event: 'lidarr_repair', switchedOn: ids.length, adopted }));
}
export const repairNow = () => repairAlbums(true);

// scene releases have ASCII-only tags ("Jagermeister"); Lidarr knows the real MusicBrainz spelling ("Jägermeister"): take umlauts/accents from there
const plain = (x) => !/[^\x00-\x7F]/.test(x);
const headOf = (x) => { const i = x.search(/\s[([-]/); return i < 0 ? x : x.slice(0, i); };
const accented = (have, lidarr) => { // new title if Lidarr's spelling is the accented twin of ours
  const h = headOf(have), l = headOf(lidarr);
  return plain(h) && !plain(l) && norm(h) === norm(l) ? l + have.slice(h.length) : null;
};
let namesAt = 0;
export async function restoreAccents() {
  if (!lidarrConfigured || Date.now() - namesAt < 6 * 3600e3) return;
  namesAt = Date.now();
  const artists = await L('/artist');
  const byName = new Map(artists.map((a) => [norm(a.artistName), a]));
  let albums = 0, tracks = 0;
  for (const ar of db.prepare('SELECT id, name FROM artists').all()) {
    const la = byName.get(norm(ar.name));
    if (!la) continue;
    try {
      const [lAlbums, lTracks, files] = await Promise.all([L(`/album?artistId=${la.id}`), L(`/track?artistId=${la.id}`), L(`/trackfile?artistId=${la.id}`)]);
      const fileName = new Map(files.map((f) => [f.id, String(f.path).split('/').pop()]));
      for (const al of db.prepare('SELECT id, title FROM albums WHERE artist_id=?').all(ar.id)) {
        const hit = lAlbums.map((a) => accented(al.title, a.title)).find(Boolean);
        if (hit) { try { db.prepare('UPDATE albums SET title=? WHERE id=?').run(hit, al.id); albums++; } catch { /* name taken */ } }
      }
      const mine = new Map(db.prepare('SELECT id, title, path FROM tracks WHERE artist_id=?').all(ar.id).map((t) => [t.path.split('/').pop(), t]));
      for (const lt of lTracks) {
        const t = mine.get(fileName.get(lt.trackFileId));
        const hit = t && accented(t.title, lt.title);
        if (hit) { db.prepare('UPDATE tracks SET title=? WHERE id=?').run(hit, t.id); tracks++; }
      }
    } catch { /* one artist failing must not stop the rest */ }
    await sleep(300);
  }
  console.log(JSON.stringify({ t: new Date().toISOString(), event: 'lidarr_accents', albums, tracks }));
}

export async function processWanted() {
  if (!lidarrConfigured || running) return;
  running = true; lidarrState.running = true; lidarrState.error = null;
  try {
    const q = await downloadQueue().catch(() => null);
    if (q && q.length >= 40) return; // plenty to download already: do not flood the indexer and the downloader
    await repairAlbums().catch(() => {});
    const groups = new Map();
    for (const w of pending.all(Date.now())) {
      const k = `${norm(w.artist)}|${norm(w.album || w.title)}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(w);
    }
    let failedInARow = 0;
    for (const rows of [...groups.values()].slice(0, 70)) { // 70 albums per round
      const w = rows[0];
      let r;
      try {
        r = await requestAlbum({ artist: w.artist, album: w.album, title: w.title });
        failedInARow = 0;
      } catch (e) {
        // Lidarr itself is unreachable or the key is wrong: nothing will work this round
        if (e.cause?.code === 'ECONNREFUSED' || e.status === 401) { lidarrState.error = e.message; break; }
        // anything else (Lidarr's metadata server answering 5xx, timeouts) only concerns THIS album: try it again later, give up after 5 tries.
        // (Before, one such answer ended the whole round, so the very first album blocked every other one forever.)
        const later = Date.now() + 20 * 60e3 * (1 + Math.min(...rows.map((x) => x.tries)));
        for (const x of rows) bump.run(later, 'notfound', 'Lidarr lookup failed repeatedly: ' + String(e.message).slice(0, 120), x.id);
        lidarrState.error = e.message;
        if (++failedInARow >= 8) break; // the metadata server is down altogether: wait for the next round
        await new Promise((res) => setTimeout(res, 800));
        continue;
      }
      for (const x of rows) setStatus.run(r.status, r.note || null, Date.now(), x.id);
      await new Promise((res) => setTimeout(res, 300)); // be gentle with Lidarr / MusicBrainz
    }
  } finally {
    running = false; lidarrState.running = false; lidarrState.last = Date.now();
  }
}

// Lidarr only searches an album once when it is added, afterwards it waits for RSS. Whatever was not on the indexer back then
// would stay missing for good, so work through the missing albums in small batches (oldest search first, never twice within 7 days).
export const researchState = { last: null, searched: 0 };
async function researchMissing() {
  const q = await L('/queue?pageSize=1');
  if ((q.totalRecords || 0) > 15) return; // busy: the downloads in line come first
  const r = await L('/wanted/missing?page=1&pageSize=60&sortKey=albums.lastSearchTime&sortDirection=ascending&monitored=true');
  const cutoff = Date.now() - 7 * 86400e3;
  const ids = (r.records || []).filter((a) => !a.lastSearchTime || Date.parse(a.lastSearchTime) < cutoff).slice(0, 20).map((a) => a.id);
  if (!ids.length) { researchState.last = Date.now(); return; }
  await L('/command', { method: 'POST', body: { name: 'AlbumSearch', albumIds: ids } });
  researchState.last = Date.now(); researchState.searched += ids.length;
  console.log(JSON.stringify({ t: new Date().toISOString(), event: 'lidarr_research', albums: ids.length, missing: r.totalRecords }));
}

export function startLidarrWorker(onGiveUp) {
  if (!lidarrConfigured) return;
  processWanted().catch(() => {});
  setInterval(() => processWanted().catch(() => {}), 60e3);
  setTimeout(() => healQueue(onGiveUp).catch(() => {}), 60e3);
  setInterval(() => healQueue(onGiveUp).catch(() => {}), 10 * 60e3);
  setTimeout(() => researchMissing().catch(() => {}), 3 * 60e3);
  setTimeout(() => restoreAccents().catch(() => {}), 5 * 60e3);
  setInterval(() => restoreAccents().catch(() => {}), 6 * 3600e3 + 60e3);
  setInterval(() => researchMissing().catch(() => {}), 10 * 60e3);
}

// artist|album -> download progress, cached for a few seconds (used to show "downloading 40%" on greyed-out songs)
let qCache = { at: 0, map: new Map() };
export async function queueIndex() {
  if (!lidarrConfigured) return new Map();
  if (Date.now() - qCache.at >= 15000 && !qCache.busy) {
    qCache.busy = true;
    (async () => {
      const map = new Map();
      try {
        for (const d of await downloadQueue()) map.set(`${norm(d.artist)}|${norm(d.title)}`, { progress: d.progress, failed: d.failed });
        qCache = { at: Date.now(), map, busy: false };
      } catch { qCache.busy = false; /* Lidarr unreachable: no live info */ }
    })();
  }
  return qCache.map;
}

// cover of exactly this album according to Lidarr's metadata (same artist + title, or the MusicBrainz id we already know)
export async function albumCoverUrl({ artist, title, mbid }) {
  let res = [];
  if (mbid) res = await L(`/album/lookup?term=${encodeURIComponent(`lidarr:${mbid}`)}`).catch(() => []);
  if (!res.length) res = await L(`/album/lookup?term=${encodeURIComponent(`${artist} ${title}`)}`);
  const hit = res.find((a) => norm(a.title) === norm(title) && norm(a.artist?.artistName) === norm(artist));
  return hit ? img(hit.images, 'cover') : null;
}

// a real picture of the artist (not an album cover)
export async function artistImageUrl({ name }) {
  const a = await lookupArtist({ name });
  if (!a) return null;
  const pick = (t) => a.images?.find((i) => i.coverType === t)?.remoteUrl || null;
  return pick('poster') || pick('fanart') || pick('banner') || a.images?.[0]?.remoteUrl || null;
}

// artist|album -> what Lidarr knows (cached 5 min): used to tell "no source found" from "still looking"
let aCache = { at: 0, map: new Map(), busy: false };
async function refreshAlbumIndex() {
  if (aCache.busy) return;
  aCache.busy = true;
  try {
    const map = new Map();
    for (let page = 1; page <= 20; page++) { // monitored albums that still miss tracks, 500 per page (the whole album list is far too big)
      const r = await L(`/wanted/missing?page=${page}&pageSize=500&includeArtist=true&monitored=true`);
      for (const a of r.records || []) map.set(`${norm(a.artist?.artistName)}|${norm(a.title)}`, { monitored: true, files: a.statistics?.trackFileCount || 0, searched: !!a.lastSearchTime });
      if (page * 500 >= (r.totalRecords || 0)) break;
    }
    aCache = { at: Date.now(), map, busy: false };
  } catch { aCache.busy = false; /* Lidarr unreachable: keep the old answer */ }
}
export function albumIndex() {
  if (!lidarrConfigured) return new Map();
  if (Date.now() - aCache.at > 10 * 60e3) refreshAlbumIndex(); // in the background; this request gets the last answer at once
  return aCache.map;
}
