import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { nameKey, splitCredit } from './util.js';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
export const MUSIC_DIR = path.resolve(process.env.MUSIC_DIR || './music');
export const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(DATA_DIR, 'uploads'));
fs.mkdirSync(path.join(DATA_DIR, 'covers'), { recursive: true });
try { fs.mkdirSync(UPLOAD_DIR, { recursive: true }); } catch { /* read-only: uploads disabled */ }

const secretFile = path.join(DATA_DIR, 'secret');
if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
export const SECRET = fs.readFileSync(secretFile, 'utf8');

export const db = new Database(path.join(DATA_DIR, 'auralis.db'));
// every query runs on the one server thread: say which ones keep it busy for long
const SLOW_MS = 250;
const rawPrepare = db.prepare.bind(db);
db.prepare = (sql) => {
  const st = rawPrepare(sql);
  for (const m of ['run', 'get', 'all', 'iterate']) {
    const f = st[m].bind(st);
    st[m] = (...args) => {
      const t0 = performance.now();
      const r = f(...args);
      const ms = performance.now() - t0;
      if (ms > SLOW_MS) console.warn(JSON.stringify({ event: 'slow_query', ms: Math.round(ms), sql: String(sql).replace(/\s+/g, ' ').slice(0, 160) }));
      return r;
    };
  }
  return st;
};
db.pragma('journal_mode = WAL');
// the database lives on the SD card: keep it in RAM (it is only ~30 MB) and skip the fsync after every write; WAL stays crash-safe, a power cut can only lose the last moments
db.pragma('synchronous = NORMAL');
db.pragma('cache_size = -65536');
db.pragma('mmap_size = 268435456');
db.pragma('temp_store = MEMORY');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user', created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device TEXT, created INTEGER NOT NULL, last INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS devices(
  id TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT, revoked INTEGER NOT NULL DEFAULT 0, last INTEGER NOT NULL, PRIMARY KEY(id,user_id));
CREATE TABLE IF NOT EXISTS artists(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS albums(
  id INTEGER PRIMARY KEY, artist_id INTEGER NOT NULL REFERENCES artists(id), title TEXT NOT NULL,
  year INTEGER, cover TEXT, added INTEGER NOT NULL, UNIQUE(artist_id,title));
CREATE TABLE IF NOT EXISTS tracks(
  id INTEGER PRIMARY KEY, album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  artist_id INTEGER NOT NULL REFERENCES artists(id), title TEXT NOT NULL, track_no INTEGER, disc_no INTEGER,
  duration REAL, path TEXT UNIQUE NOT NULL, format TEXT, bitrate INTEGER, genre TEXT, year INTEGER,
  rg_gain REAL, mtime INTEGER, size INTEGER, added INTEGER NOT NULL, isrc TEXT,
  sample_rate INTEGER, bit_depth INTEGER, lossless INTEGER);
CREATE INDEX IF NOT EXISTS tracks_isrc ON tracks(isrc);
CREATE INDEX IF NOT EXISTS tracks_album ON tracks(album_id);
CREATE INDEX IF NOT EXISTS tracks_artist ON tracks(artist_id);
CREATE INDEX IF NOT EXISTS tracks_genre ON tracks(genre);
CREATE TABLE IF NOT EXISTS playlists(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, created INTEGER NOT NULL);
-- songs imported from Spotify/Tidal. track_id is filled as soon as the file shows up in the library.
CREATE TABLE IF NOT EXISTS wanted(
  id INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL, album TEXT,
  isrc TEXT, duration REAL, source TEXT, status TEXT NOT NULL DEFAULT 'pending', note TEXT,
  track_id INTEGER REFERENCES tracks(id) ON DELETE SET NULL, requested INTEGER, added INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS wanted_status ON wanted(status);
-- an entry points at a library track OR at a wanted placeholder (which may resolve to a track later)
CREATE TABLE IF NOT EXISTS playlist_tracks(
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id INTEGER REFERENCES tracks(id) ON DELETE CASCADE,
  wanted_id INTEGER REFERENCES wanted(id) ON DELETE CASCADE, pos INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS pt_playlist ON playlist_tracks(playlist_id, pos);
CREATE INDEX IF NOT EXISTS pt_track ON playlist_tracks(track_id);
CREATE INDEX IF NOT EXISTS pt_wanted ON playlist_tracks(wanted_id);
CREATE TABLE IF NOT EXISTS likes(
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id INTEGER REFERENCES tracks(id) ON DELETE CASCADE,
  wanted_id INTEGER REFERENCES wanted(id) ON DELETE CASCADE, ts INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS likes_track ON likes(user_id, track_id) WHERE track_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS likes_wanted ON likes(user_id, wanted_id) WHERE wanted_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS plays(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS plays_user ON plays(user_id, ts);
CREATE TABLE IF NOT EXISTS artist_keep(artist_id INTEGER PRIMARY KEY, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS plays_track ON plays(track_id);
CREATE INDEX IF NOT EXISTS plays_ts ON plays(ts);
CREATE INDEX IF NOT EXISTS likes_track_only ON likes(track_id);
CREATE INDEX IF NOT EXISTS wanted_track ON wanted(track_id);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
`);

// tiny migrations for databases created by older versions
function ensureColumn(table, col, type) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
}
ensureColumn('albums', 'mb_rg', 'TEXT');
ensureColumn('albums', 'released', 'TEXT'); // YYYY-MM-DD, see releases.js
ensureColumn('albums', 'copyright', 'TEXT');
ensureColumn('albums', 'label', 'TEXT');
ensureColumn('albums', 'info_tried', 'INTEGER');
ensureColumn('tracks', 'rg_calc', 'REAL'); // measured loudness gain (loudness.js), wins over the file's own tag
ensureColumn('tracks', 'rg_mtime', 'INTEGER');
ensureColumn('sessions', 'scope', 'TEXT');
ensureColumn('artists', 'norm', 'TEXT');
ensureColumn('wanted', 'tries', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('wanted', 'next_try', 'INTEGER');
ensureColumn('playlists', 'image', 'TEXT');
ensureColumn('playlists', 'kind', 'TEXT');
ensureColumn('playlists', 'period', 'TEXT');
ensureColumn('albums', 'cover_src', 'TEXT');
ensureColumn('albums', 'cover_checked', 'INTEGER');
ensureColumn('artists', 'image', 'TEXT');
ensureColumn('artists', 'image_tried', 'INTEGER');
ensureColumn('artists', 'ai', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('tracks', 'ai', 'INTEGER');
ensureColumn('tracks', 'credit', 'TEXT');
ensureColumn('tracks', 'ai_reason', 'TEXT');
ensureColumn('users', 'ai_mode', "TEXT NOT NULL DEFAULT 'mark'");
ensureColumn('playlists', 'public', 'INTEGER NOT NULL DEFAULT 0'); // public playlists show on the owner's profile
db.exec('CREATE TABLE IF NOT EXISTS user_follows(follower_id INTEGER NOT NULL, followee_id INTEGER NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY(follower_id, followee_id))');
ensureColumn('users', 'avatar', 'TEXT'); // path of the profile picture (data/avatars/<id>.img)
ensureColumn('users', 'avatar_ts', 'INTEGER');

// Lidarr writes names differently per release ("Jay-Z", "JAY-Z", "JAŸ-Z") and credits collaborations as an artist of their own
// ("Steve Aoki & Lil Jon"): one artist / one album per normalised name; collaborations belong to the main artist.
// albums a person saved to their own library
db.exec(`CREATE TABLE IF NOT EXISTS saved_albums(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  ts INTEGER NOT NULL, PRIMARY KEY(user_id, album_id))`);
const keepSaved = (from, to) => db.prepare('UPDATE OR IGNORE saved_albums SET album_id=? WHERE album_id=?').run(to, from); // when two albums become one

export function mergeDuplicates() {
  const upd = db.prepare('UPDATE artists SET norm=? WHERE id=?');
  let merged = 0;

  // move everything of one artist row to another and delete the old row; the original credit text stays on the tracks
  const moveArtist = (fromId, toId, fromName) => {
    db.prepare('UPDATE tracks SET credit=COALESCE(credit, ?) WHERE artist_id=? AND ? != (SELECT name FROM artists WHERE id=?)').run(fromName, fromId, fromName, toId);
    db.prepare('UPDATE tracks SET artist_id=? WHERE artist_id=?').run(toId, fromId);
    for (const al of db.prepare('SELECT id, title, cover FROM albums WHERE artist_id=?').all(fromId)) {
      const dup = db.prepare('SELECT id, cover FROM albums WHERE artist_id=? AND lower(title)=lower(?)').get(toId, al.title);
      if (dup) {
        db.prepare('UPDATE tracks SET album_id=? WHERE album_id=?').run(dup.id, al.id);
        keepSaved(al.id, dup.id);
        if (!dup.cover && al.cover) db.prepare('UPDATE albums SET cover=? WHERE id=?').run(al.cover, dup.id);
        db.prepare('DELETE FROM albums WHERE id=?').run(al.id);
      } else db.prepare('UPDATE albums SET artist_id=? WHERE id=?').run(toId, al.id);
    }
    db.prepare('DELETE FROM artists WHERE id=?').run(fromId);
    merged++;
  };

  db.transaction(() => {
    // 1) same name, different spelling
    const groups = new Map();
    for (const r of db.prepare('SELECT a.id, a.name, a.norm, (SELECT COUNT(*) FROM tracks t WHERE t.artist_id=a.id) AS n FROM artists a').all()) {
      const k = nameKey(r.name);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    const mixed = (s) => /[a-z]/.test(s) && /[A-Z]/.test(s);
    for (const [k, list] of groups) {
      list.sort((x, y) => y.n - x.n || (mixed(y.name) ? 1 : 0) - (mixed(x.name) ? 1 : 0) || x.id - y.id);
      const keep = list[0];
      if (keep.norm !== k) upd.run(k, keep.id);
      for (const other of list.slice(1)) moveArtist(other.id, keep.id, other.name);
      // "X feat. Y" has the same identity as "X" (norm drops the feat. part): show it as plain "X"
      const parts = splitCredit(keep.name);
      if (parts.length > 1 && nameKey(parts[0]) === k && !db.prepare('SELECT 1 FROM artists WHERE name=?').get(parts[0])) {
        db.prepare("UPDATE tracks SET credit=COALESCE(credit, ?) WHERE artist_id=?").run(keep.name, keep.id);
        db.prepare('UPDATE artists SET name=? WHERE id=?').run(parts[0], keep.id);
      }
    }

    // 2) collaborations: "A & B", "A x B", "A, B" -> the first credited artist who already exists on their own
    const solo = new Map();
    for (const r of db.prepare('SELECT id, name FROM artists').all()) if (splitCredit(r.name).length === 1) solo.set(nameKey(r.name), r);
    for (const r of db.prepare('SELECT id, name FROM artists').all()) {
      const parts = splitCredit(r.name);
      if (parts.length < 2) continue;
      const target = parts.map((p) => solo.get(nameKey(p))).find(Boolean);
      if (target && target.id !== r.id) moveArtist(r.id, target.id, r.name);
    }

    // 2b) several credits that start with the same name ("X and A", "X and B", "X feat. C") but "X" alone is not an artist row yet: create X and fold them in.
    // (A single "Simon & Garfunkel" stays alone: it needs at least two different credits with the same first name.)
    const solo2 = new Set(db.prepare('SELECT name FROM artists').all().filter((r) => splitCredit(r.name).length === 1).map((r) => nameKey(r.name)));
    // a credit is clearly a collaboration (and not a band name) when it uses feat./x/with/vs./commas, or "A & B" where A is a full name of two or more words
    const strongCollab = (name) => /\s+(?:feat\.?|ft\.?|featuring|with|x|vs\.?)\s+|\s*[,;]\s*/i.test(name) || (splitCredit(name)[0] || '').trim().split(/\s+/).length >= 2;
    const byFirst = new Map();
    for (const r of db.prepare('SELECT id, name FROM artists').all()) {
      const parts = splitCredit(r.name);
      if (parts.length < 2 || solo2.has(nameKey(parts[0]))) continue;
      const k = nameKey(parts[0]);
      if (!k) continue;
      if (!byFirst.has(k)) byFirst.set(k, { name: parts[0], rows: [] });
      byFirst.get(k).rows.push(r);
    }
    for (const [k, g] of byFirst) {
      if (g.rows.length < 2 && !strongCollab(g.rows[0].name)) continue;
      const exists = db.prepare('SELECT id FROM artists WHERE norm=? OR name=?').get(k, g.name);
      const id = exists ? exists.id : db.prepare('INSERT INTO artists(name, norm) VALUES(?,?)').run(g.name, k).lastInsertRowid;
      for (const r of g.rows) if (r.id !== id) moveArtist(r.id, id, r.name);
    }

    // 3) the same album spelled with different case under one artist
    for (const g of db.prepare('SELECT artist_id, lower(title) t, COUNT(*) c FROM albums GROUP BY artist_id, lower(title) HAVING c > 1').all()) {
      const rows = db.prepare('SELECT id, cover, (SELECT COUNT(*) FROM tracks WHERE album_id=albums.id) n FROM albums WHERE artist_id=? AND lower(title)=?').all(g.artist_id, g.t).sort((x, y) => y.n - x.n || x.id - y.id);
      for (const o of rows.slice(1)) {
        db.prepare('UPDATE tracks SET album_id=? WHERE album_id=?').run(rows[0].id, o.id);
        keepSaved(o.id, rows[0].id);
        if (!rows[0].cover && o.cover) db.prepare('UPDATE albums SET cover=? WHERE id=?').run(o.cover, rows[0].id);
        db.prepare('DELETE FROM albums WHERE id=?').run(o.id);
        merged++;
      }
    }
  })();
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS artists_norm ON artists(norm)');
  return merged;
}
mergeDuplicates();
ensureColumn('albums', 'cover_tried', 'INTEGER');
db.exec(`
CREATE TABLE IF NOT EXISTS follows(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL, name TEXT NOT NULL, mbid TEXT, created INTEGER NOT NULL,
  PRIMARY KEY(user_id,key));
CREATE TABLE IF NOT EXISTS notifications(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, type TEXT NOT NULL, title TEXT NOT NULL,
  body TEXT, link TEXT, ts INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS notif_user ON notifications(user_id, read, ts);
CREATE TABLE IF NOT EXISTS notified(user_id INTEGER NOT NULL, key TEXT NOT NULL, PRIMARY KEY(user_id,key));
CREATE TABLE IF NOT EXISTS artist_info(key TEXT PRIMARY KEY, json TEXT NOT NULL, fetched INTEGER NOT NULL);
`);
db.exec(`CREATE TABLE IF NOT EXISTS lyrics(track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE, synced TEXT, plain TEXT, fetched INTEGER NOT NULL)`);

export const getSetting = (k, d) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value ?? d;
export const setSetting = (k, v) =>
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
