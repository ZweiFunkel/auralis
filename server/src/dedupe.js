import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR, MUSIC_DIR, UPLOAD_DIR } from './db.js';
import { notify } from './notify.js';
import { toBin } from './remove.js';

// The same song twice on one album (an upload next to the downloaded copy, or two albums that were merged): keep the better file,
// move the other one to <data>/trash (nothing is destroyed for good), and point likes, playlists and plays at the kept track.
// files of the managed library that this service may not delete (read-only): the worse copy is hidden instead (the scan skips these paths)
db.exec('CREATE TABLE IF NOT EXISTS ignored_files(path TEXT PRIMARY KEY)');
const TRASH = path.join(DATA_DIR, 'trash');
const stuck = new Set(); // files that cannot be moved (read-only library): never retried, so no copies pile up in the trash
const score = (t) => (t.lossless ? 1e9 : 0) + (t.bit_depth || 0) * 1e6 + (t.sample_rate || 0) * 10 + (t.bitrate || 0) + (t.size || 0) / 1e6
  + (t.path.startsWith(MUSIC_DIR) ? 0.5 : 0); // on a tie the copy in the managed music folder wins over an upload

// a clearly better version of a liked song took over (lossless instead of mp3, or a much higher bitrate): tell the people who liked it
const tierOf = (t) => (t.lossless ? ((t.bit_depth || 16) >= 24 ? 5 : 4) : t.bitrate >= 300 ? 3 : t.bitrate >= 250 ? 2 : 1);
const qText = (t) => (t.lossless ? `FLAC ${t.bit_depth || 16}-bit${t.sample_rate ? ` / ${+(t.sample_rate / 1000).toFixed(1)} kHz` : ''}` : `${t.bitrate || '?'} kbps`);
function tellUpgrade(old, now) {
  if (tierOf(now) <= tierOf(old)) return;
  const info = db.prepare('SELECT t.title, t.album_id, ar.name artist FROM tracks t JOIN artists ar ON ar.id=t.artist_id WHERE t.id=?').get(now.id);
  if (!info) return;
  const users = db.prepare('SELECT DISTINCT user_id FROM likes WHERE track_id=? OR wanted_id IN (SELECT id FROM wanted WHERE track_id=?)').all(old.id, old.id);
  for (const u of users) notify(u.user_id, { type: 'quality_upgrade', title: `${info.artist} - ${info.title}`, body: `${qText(old)} → ${qText(now)}`, link: `/album/${info.album_id}` });
}

// the trash lives on the small system card: a replaced file is only kept for a day, then it is really gone
function purgeTrash() {
  try {
    const cut = Date.now() - 86400e3;
    for (const f of fs.readdirSync(TRASH)) {
      const p = path.join(TRASH, f);
      try { if (fs.statSync(p).ctimeMs < cut) fs.rmSync(p, { recursive: true, force: true }); } catch { /* next time */ }
    }
  } catch { /* no trash yet */ }
}

// `only` = { artists, albums } (ids) after a few new files: only those are compared. Without it the whole library is, which
// takes half a minute on the Pi and blocks every request meanwhile, so that happens only with a full scan.
export function dedupeTracks(only = null) {
  purgeTrash();
  const within = (column, ids) => (only ? [` AND ${column} IN (SELECT value FROM json_each(?))`, [JSON.stringify([...ids])]] : ['', []]);
  const [albumSql, albumArgs] = within('album_id', only?.albums || []);
  const [artistSql, artistArgs] = within('artist_id', only?.artists || []);
  const rows = db.prepare(`SELECT id, album_id, title, duration, path, bitrate, size, lossless, bit_depth, sample_rate FROM tracks WHERE 1=1${albumSql}`).all(...albumArgs);
  const groups = new Map();
  for (const t of rows) {
    const k = `${t.album_id}|${t.title.trim().toLowerCase()}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  let removed = 0;
  // true when the file is safely out of the library (or was already gone)
  const move = (file) => {
    if (!fs.existsSync(file)) return true;
    // the managed music folder is only ever changed by hand (an admin deleting a song), never by this automatic clean-up
    if (file.startsWith(MUSIC_DIR + path.sep) || stuck.has(file)) return false;
    if (toBin(file)) return true; // the bin on the music drive keeps it for 7 days
    stuck.add(file);
    return false;
  };
  const repoint = (table, col, from, to, keyCols) => {
    // rows that would collide with an existing row of the kept track are simply dropped by the cascade
    db.prepare(`UPDATE OR IGNORE ${table} SET ${col}=? WHERE ${col}=?`).run(to, from);
  };
  db.transaction(() => {
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      // same title, but only the same song when the length matches (a "Live" cut of the same title can differ a lot)
      const used = new Set();
      for (const a of list) {
        if (used.has(a.id)) continue;
        const same = list.filter((b) => !used.has(b.id) && Math.abs((b.duration || 0) - (a.duration || 0)) <= 3);
        if (same.length < 2) continue;
        same.sort((x, y) => score(y) - score(x) || x.id - y.id);
        const keep = same[0];
        for (const dup of same) used.add(dup.id);
        for (const dup of same.slice(1)) {
          // if the file cannot be moved away, keep the row too: otherwise the next scan would just add it again
          if (dup.path !== keep.path && (dup.path.startsWith(MUSIC_DIR) || dup.path.startsWith(UPLOAD_DIR)) && !move(dup.path)) {
            if (!dup.path.startsWith(MUSIC_DIR)) continue;
            db.prepare('INSERT OR IGNORE INTO ignored_files(path) VALUES(?)').run(dup.path); // cannot be removed: hide it
          }
          tellUpgrade(dup, keep);
          repoint('likes', 'track_id', dup.id, keep.id);
          repoint('playlist_tracks', 'track_id', dup.id, keep.id);
          repoint('plays', 'track_id', dup.id, keep.id);
          db.prepare('UPDATE wanted SET track_id=? WHERE track_id=?').run(keep.id, dup.id);
          db.prepare('DELETE FROM tracks WHERE id=?').run(dup.id);
          removed++;
        }
      }
    }
    // an upload replaces the same song by the same artist anywhere in the library when it is the better file
    // (same title incl. brackets, so a remix is not taken for the original, and the same length +-3 s)
    const tkey = (x) => String(x || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''); // letters and digits of any script (the old a-z only made every Cyrillic/CJK title look the same)
    const uploads = db.prepare(`SELECT id, artist_id, album_id, title, duration, path, bitrate, size, lossless, bit_depth, sample_rate FROM tracks WHERE path LIKE ? AND path NOT LIKE ? AND path NOT LIKE ?${artistSql}`)
      .all(`${UPLOAD_DIR}${path.sep}%`, `%${path.sep}_finder${path.sep}%`, `%${path.sep}_videos${path.sep}%`, ...artistArgs);
    for (const u of uploads) {
      if (!db.prepare('SELECT 1 FROM tracks WHERE id=?').get(u.id)) continue; // already replaced by another upload
      const olds = db.prepare('SELECT id, artist_id, album_id, title, duration, path, bitrate, size, lossless, bit_depth, sample_rate FROM tracks WHERE artist_id=? AND id != ?').all(u.artist_id, u.id)
        .filter((o) => tkey(u.title).length >= 2 && tkey(o.title) === tkey(u.title) && Math.abs((o.duration || 0) - (u.duration || 0)) <= 3);
      for (const o of olds) {
        if (score(u) <= score(o)) continue; // not better: nothing is replaced
        if (o.path !== u.path && (o.path.startsWith(MUSIC_DIR) || o.path.startsWith(UPLOAD_DIR)) && !move(o.path)) {
          if (!o.path.startsWith(MUSIC_DIR)) continue;
          db.prepare('INSERT OR IGNORE INTO ignored_files(path) VALUES(?)').run(o.path); // read-only library: hidden now, deleted by the cleanup service
        }
        tellUpgrade(o, u);
        repoint('likes', 'track_id', o.id, u.id);
        repoint('playlist_tracks', 'track_id', o.id, u.id);
        repoint('plays', 'track_id', o.id, u.id);
        db.prepare('UPDATE wanted SET track_id=? WHERE track_id=?').run(u.id, o.id);
        db.prepare('DELETE FROM tracks WHERE id=?').run(o.id);
        removed++;
        console.log(JSON.stringify({ t: new Date().toISOString(), event: 'upload_replaced', title: u.title, old: o.path, now: u.path }));
      }
    }
    // the same song by the same artist on different albums / folders: a clearly better file (lossless instead of mp3, higher bitrate tier) replaces the
    // worse one, and so does any copy that only sits in a staging folder (_finder, _smart-library) next to the kept one. Same quality on two real albums stays.
    const staging = (p) => p.includes(path.sep + '_finder' + path.sep) || p.includes(path.sep + '_smart-library' + path.sep);
    const byArtist = new Map();
    for (const t of db.prepare(`SELECT id, artist_id, album_id, title, duration, path, bitrate, size, lossless, bit_depth, sample_rate FROM tracks WHERE 1=1${artistSql}`).all(...artistArgs)) {
      if (tkey(t.title).length < 2) continue; // a title without letters or digits cannot be compared safely
      const k = t.artist_id + '|' + tkey(t.title);
      if (!byArtist.has(k)) byArtist.set(k, []);
      byArtist.get(k).push(t);
    }
    for (const list of byArtist.values()) {
      if (list.length < 2) continue;
      const used = new Set();
      for (const a of list) {
        if (used.has(a.id)) continue;
        const same = list.filter((b) => !used.has(b.id) && Math.abs((b.duration || 0) - (a.duration || 0)) <= 3);
        if (same.length < 2) continue;
        same.sort((x, y) => score(y) - score(x) || x.id - y.id);
        const keep = same[0];
        for (const dup of same) used.add(dup.id);
        for (const dup of same.slice(1)) {
          if (!(tierOf(keep) > tierOf(dup) || (staging(dup.path) && !staging(keep.path)))) continue;
          if (dup.path !== keep.path && (dup.path.startsWith(MUSIC_DIR) || dup.path.startsWith(UPLOAD_DIR)) && !move(dup.path)) {
            if (!dup.path.startsWith(MUSIC_DIR)) continue;
            db.prepare('INSERT OR IGNORE INTO ignored_files(path) VALUES(?)').run(dup.path);
          }
          tellUpgrade(dup, keep);
          repoint('likes', 'track_id', dup.id, keep.id);
          repoint('playlist_tracks', 'track_id', dup.id, keep.id);
          repoint('plays', 'track_id', dup.id, keep.id);
          db.prepare('UPDATE wanted SET track_id=? WHERE track_id=?').run(keep.id, dup.id);
          db.prepare('DELETE FROM tracks WHERE id=?').run(dup.id);
          removed++;
          console.log(JSON.stringify({ t: new Date().toISOString(), event: 'dup_replaced', title: keep.title, old: dup.path, now: keep.path }));
        }
      }
    }
  })();
  if (removed) console.log(JSON.stringify({ t: new Date().toISOString(), event: 'dedupe', removed }));
  return removed;
}
