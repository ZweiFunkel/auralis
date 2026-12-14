import fs from 'node:fs';
import path from 'node:path';
import { parseFile, selectCover } from 'music-metadata';
import { db, MUSIC_DIR, UPLOAD_DIR, DATA_DIR, mergeDuplicates } from './db.js';
import { nameKey, splitCredit, withTimeout } from './util.js';
import { resolveWanted } from './wanted.js';
import { fetchMissingCovers } from './covers.js';
import { checkNewReleases, notifyArrived } from './notify.js';
import { aiReason, detectAiAll } from './ai.js';
import { dedupeTracks } from './dedupe.js';

db.exec('CREATE TABLE IF NOT EXISTS finder_names(path TEXT PRIMARY KEY, artist TEXT NOT NULL, title TEXT NOT NULL, album TEXT)');
const finderName = db.prepare('SELECT artist, title, album FROM finder_names WHERE path=?');
const EXT = new Set(['.mp3', '.flac', '.m4a', '.ogg', '.opus', '.wav', '.aac', '.wma', '.aif', '.aiff', '.wv', '.ape', '.alac', '.mka']);
const COVER_NAMES = ['cover', 'folder', 'front', 'album'];
export const scanState = { running: false, scanned: 0, total: 0, added: 0, removed: 0, last: null, startedAt: 0, error: null };

// every subfolder at any depth is searched, also through shortcuts (symbolic links); a folder is visited once, so loops cannot happen
// errors that are a stable state of one folder (no permission, vanished meanwhile), not a sign of a flaky drive; an empty result is still caught by the files.length check
const SETTLED = new Set(['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR']);
async function* walk(dir, seen = new Set(), wst = { err: 0 }) {
  // wst.err counts folders that could not be read: a scan that could not see everything must never delete what it did not see
  let real;
  try { real = await fs.promises.realpath(dir); } catch (e) { if (!SETTLED.has(e.code)) wst.err++; return; }
  if (seen.has(real)) return;
  seen.add(real);
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { if (!SETTLED.has(e.code)) wst.err++; return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    let dirLike = e.isDirectory(), fileLike = e.isFile();
    if (e.isSymbolicLink()) { try { const st = await fs.promises.stat(p); dirLike = st.isDirectory(); fileLike = st.isFile(); } catch { continue; } }
    if (dirLike) { if (!e.name.startsWith('.auralis-')) yield* walk(p, seen, wst); } // our own bin is not the library
    else if (fileLike && EXT.has(path.extname(e.name).toLowerCase())) yield p;
  }
}
const tick = () => new Promise((r) => setImmediate(r)); // let requests in: a scan over thousands of unchanged files must not freeze the server

function folderCover(dir) {
  for (const n of COVER_NAMES) {
    for (const ext of ['.jpg', '.jpeg', '.png', '.webp']) {
      const p = path.join(dir, n + ext);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

db.exec('CREATE TABLE IF NOT EXISTS scan_failed(path TEXT PRIMARY KEY, mtime INTEGER, size INTEGER)');
const q = {
  failedGet: db.prepare('SELECT mtime, size FROM scan_failed WHERE path=?'),
  failedSet: db.prepare('INSERT OR REPLACE INTO scan_failed(path,mtime,size) VALUES(?,?,?)'),
  artistByKey: db.prepare('SELECT id FROM artists WHERE norm=?'),
  artistIns: db.prepare('INSERT INTO artists(name, norm) VALUES(?, ?) RETURNING id'),
  albumByName: db.prepare('SELECT id, cover FROM albums WHERE artist_id=? AND lower(title)=lower(?)'),
  albumYear: db.prepare('UPDATE albums SET year=COALESCE(year,?), mb_rg=COALESCE(mb_rg,?) WHERE id=?'),
  album: db.prepare(
    'INSERT INTO albums(artist_id,title,year,added,mb_rg) VALUES(?,?,?,?,?) ON CONFLICT(artist_id,title) DO UPDATE SET year=COALESCE(albums.year,excluded.year), mb_rg=COALESCE(albums.mb_rg,excluded.mb_rg) RETURNING id, cover'
  ),
  setCover: db.prepare('UPDATE albums SET cover=? WHERE id=?'),
  existing: db.prepare('SELECT id, mtime, size FROM tracks WHERE path=?'),
  upsert: db.prepare(`INSERT INTO tracks(album_id,artist_id,title,track_no,disc_no,duration,path,format,bitrate,genre,year,rg_gain,mtime,size,added,isrc,sample_rate,bit_depth,lossless)
    VALUES(@album_id,@artist_id,@title,@track_no,@disc_no,@duration,@path,@format,@bitrate,@genre,@year,@rg_gain,@mtime,@size,@added,@isrc,@sample_rate,@bit_depth,@lossless)
    ON CONFLICT(path) DO UPDATE SET sample_rate=excluded.sample_rate, bit_depth=excluded.bit_depth, lossless=excluded.lossless, isrc=excluded.isrc, album_id=excluded.album_id, artist_id=excluded.artist_id, title=excluded.title,
      track_no=excluded.track_no, disc_no=excluded.disc_no, duration=excluded.duration, format=excluded.format,
      bitrate=excluded.bitrate, genre=excluded.genre, year=excluded.year, rg_gain=excluded.rg_gain,
      mtime=excluded.mtime, size=excluded.size`),
  allPaths: db.prepare('SELECT id, path FROM tracks'),
  del: db.prepare('DELETE FROM tracks WHERE id=?'),
  cleanAlbums: db.prepare('DELETE FROM albums WHERE id NOT IN (SELECT DISTINCT album_id FROM tracks)'),
  // artists without music stay for a while when somebody opened their profile (from the search), otherwise the page would vanish at the next scan
  cleanArtists: db.prepare("DELETE FROM artists WHERE id NOT IN (SELECT artist_id FROM tracks) AND id NOT IN (SELECT artist_id FROM albums) AND id NOT IN (SELECT artist_id FROM artist_keep WHERE ts > unixepoch() * 1000 - 30 * 86400000)"),
};

const artistName = db.prepare('SELECT name FROM artists WHERE id=?');
const artistId = (name) => {
  const k = nameKey(name);
  const known = q.artistByKey.get(k);
  if (known) return known.id;
  // a collaboration credit belongs to the first credited artist we already have on their own
  const parts = splitCredit(name);
  if (parts.length > 1) {
    for (const p of parts) {
      const r = q.artistByKey.get(nameKey(p));
      if (r && splitCredit(artistName.get(r.id).name).length === 1) return r.id;
    }
  }
  return q.artistIns.get(name, k).id;
};
function albumRow(artistId, title, year, mb) {
  const ex = q.albumByName.get(artistId, title);
  if (ex) { q.albumYear.run(year, mb, ex.id); return ex; }
  return q.album.get(artistId, title, year, Date.now(), mb);
}

async function indexFile(file, st, ex) {
  const m = await withTimeout(parseFile(file, { duration: true }), 45000, file);
  const c = m.common;
  // ID3v2.4 separates several values (e.g. two artists) with a NUL byte: show them as one readable name
  for (const k of ['artist', 'albumartist', 'album', 'title']) if (typeof c[k] === 'string' && c[k].includes('\0')) c[k] = c[k].split('\0').map((x) => x.trim()).filter(Boolean).join(' & ');
  const f = m.format;
  // files fetched by the song finder carry the names that were asked for (usenet tags are often missing or wrong)
  const fo = finderName.get(file);
  if (fo?.artist && fo?.title) { c.artist = fo.artist; c.albumartist = fo.artist.split(/\s*,\s*/)[0]; c.title = fo.title; c.album = fo.album || fo.title; }
  const artist = (c.albumartist || c.artist || 'Unbekannt').trim();
  const trackArtist = (c.artist || artist).trim();
  const albumTitle = (c.album || path.basename(path.dirname(file))).trim();
  const albumArtistId = artistId(artist);
  const trackArtistId = nameKey(trackArtist) === nameKey(artist) ? albumArtistId : artistId(trackArtist);
  const creditText = nameKey(trackArtist) !== nameKey(artistName.get(trackArtistId).name) ? trackArtist : null;
  const alb = albumRow(albumArtistId, albumTitle, c.year || null, c.musicbrainz_releasegroupid || null);
  const released = String(c.releasedate || c.date || c.originaldate || '').match(/^\d{4}-\d{2}-\d{2}/)?.[0] || null;
  if (released || c.copyright || c.label?.[0]) db.prepare('UPDATE albums SET released=COALESCE(released,?), copyright=COALESCE(copyright,?), label=COALESCE(label,?) WHERE id=?').run(released, c.copyright || null, c.label?.[0] || null, alb.id);
  if (!alb.cover) {
    let cover = folderCover(path.dirname(file));
    if (!cover) {
      const pic = selectCover(c.picture);
      if (pic) {
        cover = path.join(DATA_DIR, 'covers', `${alb.id}.${pic.format.includes('png') ? 'png' : 'jpg'}`);
        fs.writeFileSync(cover, pic.data);
      }
    }
    if (cover) { q.setCover.run(cover, alb.id); db.prepare('UPDATE albums SET cover_src=? WHERE id=?').run(cover.startsWith(path.join(DATA_DIR, 'covers')) ? 'tag' : 'folder', alb.id); }
  }
  q.upsert.run({
    album_id: alb.id,
    artist_id: trackArtistId,
    title: (c.title || path.parse(file).name).trim(),
    track_no: c.track?.no || null,
    disc_no: c.disk?.no || null,
    duration: f.duration || 0,
    path: file,
    format: String(f.codec || f.container || path.extname(file).slice(1)),
    bitrate: Math.round((f.bitrate || 0) / 1000),
    genre: c.genre?.[0] || null,
    year: c.year || null,
    rg_gain: c.replaygain_track_gain?.dB ?? null,
    mtime: Math.floor(st.mtimeMs),
    size: st.size,
    added: Date.now(),
    sample_rate: f.sampleRate || null,
    bit_depth: f.bitsPerSample || null,
    lossless: f.lossless ? 1 : 0,
    isrc: c.isrc?.[0]?.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || null,
  });
  db.prepare('UPDATE tracks SET credit=? WHERE path=?').run(creditText, file);
  const reason = aiReason(m);
  db.prepare('UPDATE tracks SET ai=?, ai_reason=? WHERE path=?').run(reason ? 1 : 0, reason, file);
  if (!ex) scanState.added++;
}


// only what changed: files (and folders, for moves and deletions) reported by the file watcher. No walk over the whole library.
// A replaced or deleted file is dropped from the library at once, a new or changed one is read; unchanged ones are skipped.
// the server answers nobody while one of these runs, so the log names a slow one
function timed(step, fn) {
  const from = Date.now();
  try { return fn(); } finally { if (Date.now() - from > 1000) console.log(JSON.stringify({ t: new Date().toISOString(), event: 'slow_step', step, ms: Date.now() - from })); }
}

export async function scanChanged(files = [], dirs = []) {
  if (scanState.running) return false;
  Object.assign(scanState, { running: true, scanned: 0, added: 0, removed: 0, total: 0, startedAt: Date.now(), error: null });
  let changed = 0;
  const fresh = []; // the files actually read now
  try {
    const todo = new Set(files);
    for (const d of dirs) {
      let isDir = false;
      try { isDir = fs.statSync(d).isDirectory(); } catch { /* gone */ }
      if (isDir) for await (const f of walk(d)) todo.add(f);
      // songs that lived below a folder which was moved or deleted
      const like = `${d.replace(/[\\%_]/g, '\\$&')}${path.sep}%`;
      for (const r of db.prepare("SELECT path FROM tracks WHERE path LIKE ? ESCAPE '\\'").all(like)) todo.add(r.path);
    }
    scanState.total = todo.size;
    const ignored = new Set(db.prepare('SELECT path FROM ignored_files').all().map((r) => r.path));
    let spin = 0;
    for (const file of todo) {
      scanState.scanned++;
      if (++spin % 25 === 0) await tick();
      if (!EXT.has(path.extname(file).toLowerCase())) continue;
      const ex = q.existing.get(file);
      let st = null;
      let gone = false;
      try { st = fs.statSync(file); } catch (e) { gone = e.code === 'ENOENT'; } // only "does not exist" counts as deleted, not an I/O error
      if (!st) {
        const root = file.startsWith(MUSIC_DIR) ? MUSIC_DIR : UPLOAD_DIR;
        let rootOk = false;
        try { rootOk = fs.readdirSync(root).length > 0; } catch { /* drive gone */ }
        if (ex && gone && rootOk) { q.del.run(ex.id); scanState.removed++; changed++; }
        continue;
      }
      if (ignored.has(file)) continue;
      if (ex && ex.mtime === Math.floor(st.mtimeMs) && ex.size === st.size) continue;
      const bad = q.failedGet.get(file);
      if (bad && bad.mtime === Math.floor(st.mtimeMs) && bad.size === st.size) continue;
      try { await indexFile(file, st, ex); changed++; fresh.push(file); } catch (e) { console.warn('scan skip', file, e.message); q.failedSet.run(file, Math.floor(st.mtimeMs), st.size); }
    }
    if (changed) {
      timed('clean_albums', () => q.cleanAlbums.run());
      timed('clean_artists', () => q.cleanArtists.run());
      timed('merge_duplicates', () => mergeDuplicates());
      timed('dedupe_tracks', () => {
        // only songs of the artists and albums that just got a file can have become double
        const of = db.prepare('SELECT artist_id, album_id FROM tracks WHERE path=?');
        const only = { artists: new Set(), albums: new Set() };
        for (const f of fresh) { const t = of.get(f); if (t) { only.artists.add(t.artist_id); only.albums.add(t.album_id); } }
        if (only.artists.size) dedupeTracks(only);
      });
      timed('resolve_wanted', () => notifyArrived(resolveWanted()));
      timed('new_releases', () => checkNewReleases());
    }
  } catch (e) {
    scanState.error = e.message;
    console.error(JSON.stringify({ t: new Date().toISOString(), event: 'scan_changed_failed', msg: e.message }));
  } finally {
    scanState.running = false;
    scanState.last = Date.now();
  }
  if (changed) { console.log(JSON.stringify({ t: new Date().toISOString(), event: 'scan_changed', files: files.length, dirs: dirs.length, changed, added: scanState.added, removed: scanState.removed })); fetchMissingCovers().catch(() => {}); detectAiAll().catch(() => {}); }
  return true;
}

// new files from a download, an upload or a mashup: only these are read and the waiting wishes marked as arrived, never the whole library
export async function addFiles(files) {
  if (!files.length) return;
  while (!(await scanChanged(files))) await new Promise((r) => setTimeout(r, 3000)); // another check is running: wait for it
}

// after a start: what changed while the server was off. Only folder dates are compared; files are read only in folders that changed
export async function checkSince(since) {
  const files = [], there = new Set();
  const known = new Map(); // folder -> its songs in the library
  for (const r of db.prepare('SELECT path FROM tracks').all()) {
    const d = path.dirname(r.path);
    if (!known.has(d)) known.set(d, []);
    known.get(d).push(r.path);
  }
  const visit = async (dir) => {
    let entries, st;
    try { [entries, st] = await Promise.all([fs.promises.readdir(dir, { withFileTypes: true }), fs.promises.stat(dir)]); } catch { return; }
    there.add(dir);
    if (st.mtimeMs > since) {
      for (const e of entries) if (!e.isDirectory() && EXT.has(path.extname(e.name).toLowerCase())) files.push(path.join(dir, e.name));
      for (const p of known.get(dir) || []) files.push(p);
    }
    for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.') && e.name !== '_videos') await visit(path.join(dir, e.name));
  };
  for (const root of new Set([MUSIC_DIR, UPLOAD_DIR])) await visit(root);
  // folders that are gone: scanChanged checks each song and only removes what really does not exist any more
  for (const [d, list] of known) if (!there.has(d)) files.push(...list);
  console.log(JSON.stringify({ t: new Date().toISOString(), event: 'start_check', folders: there.size, files: files.length }));
  await addFiles([...new Set(files)]);
}

export async function scanLibrary({ force = false } = {}) {
  // a scan that has been "running" for 15+ minutes is stuck: start over instead of ignoring every click forever
  if (scanState.running && Date.now() - scanState.startedAt < 15 * 60e3) return scanState;
  Object.assign(scanState, { running: true, scanned: 0, added: 0, removed: 0, total: 0, startedAt: Date.now(), error: null });
  try {
    const files = [];
    const wst = { err: 0 };
    for await (const f of walk(MUSIC_DIR, new Set(), wst)) files.push(f);
    if (!UPLOAD_DIR.startsWith(MUSIC_DIR)) for await (const f of walk(UPLOAD_DIR, new Set(), wst)) files.push(f);
    scanState.total = files.length;
    const seen = new Set(files);
    const ignored = new Set(db.prepare('SELECT path FROM ignored_files').all().map((r) => r.path));
    let spin = 0;
    for (const file of files) {
      scanState.scanned++;
      if (++spin % 100 === 0) await tick();
      if (ignored.has(file)) continue;
      let st;
      try { st = fs.statSync(file); } catch { continue; } // Lidarr may move or rename files while we scan: skip, the next scan sees them
      const ex = q.existing.get(file);
      if (ex && ex.mtime === Math.floor(st.mtimeMs) && ex.size === st.size) continue;
      const bad = q.failedGet.get(file);
      if (bad && bad.mtime === Math.floor(st.mtimeMs) && bad.size === st.size) continue; // unreadable and unchanged since the last try: do not parse it again every scan
      try {
        await indexFile(file, st, ex);
      } catch (e) {
        console.warn('scan skip', file, e.message);
        q.failedSet.run(file, Math.floor(st.mtimeMs), st.size);
      }
    }
    // removing songs that are gone is the one dangerous step (it also removes them from everybody's playlists, likes and history):
    // never when the library looks empty or unreadable (drive not mounted yet, one folder failing), and not a big share at once unless an admin forced it
    const known = q.allPaths.all();
    const gone = known.filter((r) => !seen.has(r.path));
    const unsafe = !files.length || wst.err > 0 || (!force && known.length > 200 && gone.length > known.length * 0.2);
    if (gone.length && unsafe) {
      scanState.error = `Entfernen von ${gone.length} Titeln abgelehnt (${!files.length ? 'Bibliothek wirkt leer' : wst.err > 0 ? `${wst.err} Ordner nicht lesbar` : 'mehr als 20 % auf einmal'})`;
      console.warn(JSON.stringify({ t: new Date().toISOString(), event: 'scan_removal_refused', gone: gone.length, known: known.length, files: files.length, unreadable: wst.err }));
    } else for (const r of gone) { q.del.run(r.id); scanState.removed++; }
    q.cleanAlbums.run();
    q.cleanArtists.run();
    mergeDuplicates();
    dedupeTracks();
    notifyArrived(resolveWanted());
    checkNewReleases();
  } catch (e) {
    scanState.error = e.message;
    console.error(JSON.stringify({ t: new Date().toISOString(), event: 'scan_failed', msg: e.message }));
  } finally {
    scanState.running = false;
    scanState.last = Date.now();
  }
  fetchMissingCovers().catch(() => {});
  detectAiAll().catch(() => {});
  return scanState;
}
