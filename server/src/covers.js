// Pictures. Sources, in order of trust: file tags (embedded) > folder.jpg next to the files > Cover Art Archive (MusicBrainz id) > Lidarr's metadata.
// Anything from the network is only accepted when the MusicBrainz / Lidarr entry has the SAME artist and title (spelling and case aside), so a similar
// sounding album can no longer steal the cover. Artist pictures come from Lidarr's metadata and are stored locally.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseFile, selectCover } from 'music-metadata';
import { db, DATA_DIR } from './db.js';
import { nameKey, withTimeout } from './util.js';
import { deezerAlbumCover, deezerArtist, deezerTrackCover } from './deezer.js';
import { lidarrConfigured, albumCoverUrl, artistImageUrl } from './lidarr.js';

const UA = 'Auralis/0.1 (self-hosted music server)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i; // ids come from file tags: never put them into a URL unchecked
const COVERS = path.join(DATA_DIR, 'covers');
const ARTISTS = path.join(DATA_DIR, 'artists');
fs.mkdirSync(ARTISTS, { recursive: true });
const sha = (buf) => crypto.createHash('sha1').update(buf).digest('hex');

// undefined = could not ask (network, rate limit, server error): try again later, NEVER treat as "does not match"
// null      = MusicBrainz answered "not found"
let mbBlockedUntil = 0; // MusicBrainz answers 503/429 when it has had enough: leave it alone for a while instead of asking on
async function mb(p) {
  if (Date.now() < mbBlockedUntil) return undefined;
  await sleep(1100); // MusicBrainz asks for at most one request per second
  try {
    const r = await fetch(`https://musicbrainz.org/ws/2/${p}`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
    if (r.status === 404) return null;
    if (r.status === 503 || r.status === 429) mbBlockedUntil = Date.now() + 15 * 60e3;
    if (!r.ok) return undefined;
    return await r.json();
  } catch { return undefined; }
}
const credit = (g) => (g['artist-credit'] || []).map((c) => c.name || c.artist?.name || '');
const sameArtist = (g, artist) => credit(g).some((n) => nameKey(n) === nameKey(artist));

async function searchGroup(artist, title) {
  const q = `releasegroup:"${title.replace(/"/g, '')}" AND artist:"${artist.replace(/"/g, '')}"`;
  const j = await mb(`release-group/?query=${encodeURIComponent(q)}&fmt=json&limit=5`);
  if (j === undefined) return undefined;
  return j?.['release-groups']?.find((g) => g.score >= 90 && nameKey(g.title) === nameKey(title) && sameArtist(g, artist))?.id || null;
}
async function groupMatches(id, artist, title) {
  if (!UUID.test(id)) return false;
  const g = await mb(`release-group/${id}?inc=artist-credits&fmt=json`);
  if (g === undefined) return undefined; // could not check
  return !!g && nameKey(g.title) === nameKey(title) && sameArtist(g, artist);
}

async function download(url, file) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
    if (!r.ok || !(r.headers.get('content-type') || '').startsWith('image/')) return false;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 500) return false;
    fs.writeFileSync(file, buf);
    return true;
  } catch { return false; }
}
const fromArchive = (rg, file) => UUID.test(rg) && download(`https://coverartarchive.org/release-group/${rg}/front-500`, file);

// 1) find out where the existing covers came from (embedded in a file, a folder image, or downloaded)
async function classify() {
  const rows = db.prepare('SELECT al.id, al.cover, (SELECT path FROM tracks WHERE album_id=al.id ORDER BY track_no LIMIT 1) p FROM albums al WHERE al.cover IS NOT NULL AND al.cover_src IS NULL').all();
  for (const r of rows) {
    let src = 'folder';
    if (r.cover.startsWith(COVERS) && fs.existsSync(r.cover)) {
      src = 'caa';
      try {
        const m = await withTimeout(parseFile(r.p, { duration: false }), 30000, r.p);
        const pic = selectCover(m.common.picture);
        if (pic && sha(pic.data) === sha(fs.readFileSync(r.cover))) src = 'tag';
      } catch { /* unreadable: treat as downloaded and let the check below decide */ }
    }
    db.prepare('UPDATE albums SET cover_src=? WHERE id=?').run(src, r.id);
  }
}

// 2) downloaded covers must belong to exactly this album, otherwise they are dropped and fetched again with the strict search
async function verify() {
  const rows = db.prepare("SELECT al.id, al.title, al.cover, al.mb_rg, ar.name AS artist FROM albums al JOIN artists ar ON ar.id=al.artist_id WHERE al.cover_src IN ('caa','lidarr') AND al.cover_checked IS NULL").all();
  let dropped = 0, kept = 0, unknown = 0, fails = 0;
  for (const r of rows) {
    if (fails >= 4) break; // MusicBrainz is not answering: leave the rest for the next run
    // no MusicBrainz id at all: the cover was matched by name, so it cannot be vouched for
    const ok = r.mb_rg ? await groupMatches(r.mb_rg, r.artist, r.title) : false;
    if (ok === undefined) { fails++; unknown++; continue; }
    fails = 0;
    if (ok) { db.prepare("UPDATE albums SET cover_checked=? WHERE id=?").run(Date.now(), r.id); kept++; }
    else {
      try { fs.rmSync(r.cover, { force: true }); } catch { /* gone already */ }
      db.prepare("UPDATE albums SET cover=NULL, cover_src=NULL, cover_checked=NULL, cover_tried=NULL, mb_rg=NULL WHERE id=?").run(r.id);
      dropped++;
    }
  }
  console.log(JSON.stringify({ t: new Date().toISOString(), event: "cover_verify", kept, dropped, unknown }));
  return dropped;
}

// 3) albums without a cover
async function fillGaps(limit) {
  const weekAgo = Date.now() - 7 * 86400e3;
  const rows = db.prepare(`SELECT al.id, al.title, al.mb_rg, ar.name AS artist FROM albums al JOIN artists ar ON ar.id=al.artist_id
    WHERE al.cover IS NULL AND (al.cover_tried IS NULL OR al.cover_tried < ?) LIMIT ?`).all(weekAgo, limit);
  for (const a of rows) {
    const file = path.join(COVERS, `${a.id}.jpg`);
    let src = null, rg = null;
    try {
      // MusicBrainz / Cover Art Archive only when MusicBrainz answers; otherwise the other sources go on without it
      const good = a.mb_rg ? await groupMatches(a.mb_rg, a.artist, a.title) : false;
      if (good === true) rg = a.mb_rg;
      else if (good === false) rg = (await searchGroup(a.artist, a.title)) || null;
      if (rg && (await fromArchive(rg, file))) src = 'caa';
      if (!src && lidarrConfigured) { const url = await albumCoverUrl({ artist: a.artist, title: a.title, mbid: rg }); if (url && (await download(url, file))) src = 'lidarr'; }
      if (!src) { const url = await deezerAlbumCover(a.artist, a.title); if (url && (await download(url, file))) src = 'deezer'; }
      if (!src) { // a song of the album is enough to find a real picture
        const songs = db.prepare('SELECT t.title, ar.name AS artist FROM tracks t JOIN artists ar ON ar.id=t.artist_id WHERE t.album_id=? ORDER BY t.track_no LIMIT 3').all(a.id);
        for (const s of songs) { const url = await deezerTrackCover(s.artist, s.title); if (url && (await download(url, file))) { src = 'deezer'; break; } }
      }
    } catch { /* offline or rate limited: try again next week */ }
    if (src) db.prepare('UPDATE albums SET cover=?, cover_src=?, cover_checked=?, mb_rg=COALESCE(?, mb_rg) WHERE id=?').run(file, src, Date.now(), rg, a.id);
    db.prepare('UPDATE albums SET cover_tried=? WHERE id=?').run(Date.now(), a.id);
  }
  return rows.length;
}

// 4) real artist pictures (not "some album cover")
// the picture of one artist right away (profile opened from the search, no songs yet)
export async function ensureArtistImage(id, name) {
  const row = db.prepare('SELECT image FROM artists WHERE id=?').get(id);
  if (!row || (row.image && fs.existsSync(row.image))) return;
  const dz = await deezerArtist(name).catch(() => null);
  const url = dz?.picture && !/\/images\/artist\/\//.test(dz.picture) ? dz.picture : null;
  const file = path.join(ARTISTS, `${id}.jpg`);
  if (url && (await download(url, file))) db.prepare('UPDATE artists SET image=?, image_tried=? WHERE id=?').run(file, Date.now(), id);
}

async function artistImages(limit = 150) {
  const weekAgo = Date.now() - 7 * 86400e3;
  const rows = db.prepare('SELECT id, name FROM artists WHERE image IS NULL AND EXISTS (SELECT 1 FROM albums WHERE artist_id=artists.id) AND (image_tried IS NULL OR image_tried < ?) LIMIT ?').all(weekAgo, limit);
  for (const a of rows) {
    const file = path.join(ARTISTS, `${a.id}.jpg`);
    try {
      const dz = await deezerArtist(a.name).catch(() => null);
      // Deezer answers "no photo" with a grey silhouette (empty picture id in the address): that is not a picture of the artist
      const dzPic = dz?.picture && !/\/images\/artist\/\//.test(dz.picture) ? dz.picture : null;
      const url = dzPic || (lidarrConfigured ? await artistImageUrl({ name: a.name }) : null);
      if (url && (await download(url, file))) db.prepare('UPDATE artists SET image=? WHERE id=?').run(file, a.id);
    } catch { /* retry next week */ }
    db.prepare('UPDATE artists SET image_tried=? WHERE id=?').run(Date.now(), a.id);
    await sleep(1500);
  }
}

let running = false;
export async function fetchMissingCovers(limit = 80) {
  if (running) return;
  running = true;
  let more = 0;
  try { await classify(); more = await fillGaps(limit); await verify(); await artistImages(); } finally { running = false; }
  // a long list of missing pictures is worked off in rounds, not one small batch per library scan
  if (more >= limit) setTimeout(() => fetchMissingCovers(limit).catch(() => {}), 20000);
}

// admin: check every downloaded cover again
export function recheckCovers() {
  db.prepare("UPDATE albums SET cover_checked=NULL WHERE cover_src IN ('caa','lidarr')").run();
  db.prepare('UPDATE albums SET cover_tried=NULL WHERE cover IS NULL').run();
  db.prepare('UPDATE artists SET image_tried=NULL WHERE image IS NULL').run();
  return fetchMissingCovers(200);
}
