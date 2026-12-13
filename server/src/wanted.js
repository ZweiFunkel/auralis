import { db } from './db.js';

import { norm } from './util.js';
export { norm };

const firstArtist = (a) => norm(String(a || '').split(/[,;/&]|\bfeat\b|\bft\b/i)[0]);
export const wantedKey = (artist, title) => `${firstArtist(artist)}|${norm(title)}`;

const sel = {
  open: db.prepare("SELECT id, key, isrc FROM wanted WHERE track_id IS NULL"),
  byIsrc: db.prepare('SELECT id FROM tracks WHERE isrc=? LIMIT 1'),
  allTracks: db.prepare('SELECT t.id, t.title, ar.name AS artist, aa.name AS album_artist FROM tracks t JOIN artists ar ON ar.id=t.artist_id JOIN albums al ON al.id=t.album_id JOIN artists aa ON aa.id=al.artist_id'),
  resolve: db.prepare("UPDATE wanted SET track_id=?, status='found', note=NULL WHERE id=?"),
};

let index = null;
let indexSig = '';
const sigQ = db.prepare('SELECT COUNT(*) AS c, COALESCE(MAX(id), 0) AS m, COALESCE(SUM(mtime), 0) AS s FROM tracks');
// the index of every song name is rebuilt only when the library really changed (count, newest id, sum of file times):
// every album request used to rebuild it from three joined tables, over and over, which is slow on the Pi
export function trackIndex(refresh = false) {
  const g = sigQ.get();
  const sig = `${g.c}|${g.m}|${g.s}`;
  if (index && !(refresh && sig !== indexSig)) return index;
  index = new Map();
  indexSig = sig;
  for (const t of sel.allTracks.all()) {
    for (const a of new Set([t.artist, t.album_artist])) {
      const k = wantedKey(a, t.title);
      if (!index.has(k)) index.set(k, t.id);
    }
  }
  return index;
}

// link every still-open wanted entry to a library track if one exists now
export function resolveWanted() {
  const idx = trackIndex(true);
  const arrived = [];
  db.transaction(() => {
    for (const w of sel.open.all()) {
      const tid = (w.isrc && sel.byIsrc.get(w.isrc)?.id) || idx.get(w.key);
      if (tid) { sel.resolve.run(tid, w.id); arrived.push(w.id); }
    }
  })();
  return arrived;
}

const q = {
  find: db.prepare('SELECT id, track_id FROM wanted WHERE key=?'),
  ins: db.prepare('INSERT INTO wanted(key,title,artist,album,isrc,duration,source,status,track_id,added) VALUES(?,?,?,?,?,?,?,?,?,?)'),
  like: db.prepare('INSERT OR IGNORE INTO likes(user_id,wanted_id,ts) VALUES(?,?,?)'),
  pl: db.prepare('INSERT INTO playlists(user_id,name,created) VALUES(?,?,?)'),
  plt: db.prepare('INSERT INTO playlist_tracks(playlist_id,wanted_id,pos) VALUES(?,?,?)'),
  plName: db.prepare('SELECT 1 FROM playlists WHERE user_id=? AND name=?'),
};

function upsertWanted(t, source) {
  const title = String(t.title || '').trim();
  const artist = String(t.artist || '').trim();
  if (!title || !artist) return null;
  const key = wantedKey(artist, title);
  const ex = q.find.get(key);
  if (ex) return { id: ex.id, matched: !!ex.track_id };
  const isrc = t.isrc ? String(t.isrc).replace(/[^A-Za-z0-9]/g, '').toUpperCase() : null;
  const tid = (isrc && sel.byIsrc.get(isrc)?.id) || trackIndex().get(key) || null;
  const id = q.ins.run(key, title, artist, t.album || null, isrc, t.duration || null, source, tid ? 'found' : 'pending', tid, Date.now()).lastInsertRowid;
  return { id, matched: !!tid };
}

// songs of a requested album become wishes too (they then go to the library service like everything else); returns how many are new
export function addWishes(tracks, source) {
  const ids = [];
  db.transaction(() => { trackIndex(true); for (const t of tracks) { const r = upsertWanted(t, source); if (r) ids.push(r.id); } })();
  return ids;
}
// requested songs go into the user's playlist "Meine Anfragen" only, never into "My music" (that stays what the user liked on purpose).
// kind = how it was asked for: 'album' (a whole album) or 'song' (a single song): the playlist page sorts by it
try { db.exec('ALTER TABLE playlist_tracks ADD COLUMN grp TEXT'); } catch { /* exists */ }
export function likeWishes(userId, ids, kind = 'song') {
  let pl = db.prepare('SELECT id FROM playlists WHERE user_id=? AND name=?').get(userId, 'Meine Anfragen')?.id;
  if (!pl) pl = q.pl.run(userId, 'Meine Anfragen', Date.now()).lastInsertRowid;
  const get = db.prepare('SELECT track_id FROM wanted WHERE id=?');
  const inPl = db.prepare('SELECT 1 FROM playlist_tracks WHERE playlist_id=? AND (track_id=? OR wanted_id=?)');
  let pos = (db.prepare('SELECT MAX(pos) m FROM playlist_tracks WHERE playlist_id=?').get(pl).m ?? -1) + 1;
  const ins = db.prepare('INSERT INTO playlist_tracks(playlist_id,track_id,wanted_id,pos,grp) VALUES(?,?,?,?,?)');
  db.transaction(() => {
    for (const id of ids) {
      const tid = get.get(id)?.track_id;
      if (!inPl.get(pl, tid || -1, id)) ins.run(pl, tid || null, tid ? null : id, pos++, kind === 'album' ? 'album' : 'song');
    }
  })();
  return ids.length;
}

// older entries have no kind yet: an album that was requested has several songs of the same album in the list, a single song stands alone
if (!db.prepare("SELECT 1 FROM settings WHERE key='req_grp_v1'").get()) {
  db.transaction(() => {
    const rows = db.prepare(`SELECT pt.rowid AS rid, pt.playlist_id AS pl, lower(COALESCE(w.album, al.title, '')) AS alb, lower(COALESCE(w.artist, '')) AS art
      FROM playlist_tracks pt JOIN playlists p ON p.id=pt.playlist_id AND p.name='Meine Anfragen'
      LEFT JOIN wanted w ON w.id=pt.wanted_id LEFT JOIN tracks t ON t.id=pt.track_id LEFT JOIN albums al ON al.id=t.album_id WHERE pt.grp IS NULL`).all();
    const n = new Map();
    for (const r of rows) { const k = `${r.pl}|${r.art}|${r.alb}`; n.set(k, (n.get(k) || 0) + 1); }
    const set = db.prepare('UPDATE playlist_tracks SET grp=? WHERE rowid=?');
    for (const r of rows) set.run(r.alb && n.get(`${r.pl}|${r.art}|${r.alb}`) >= 3 ? 'album' : 'song', r.rid);
    db.prepare("INSERT INTO settings(key,value) VALUES('req_grp_v1','1')").run();
  })();
}

// data = { likes: [track], playlists: [{ name, tracks: [track] }] }, track = { title, artist, album?, isrc?, duration? }
// opts.at = timestamp base: the first item gets the highest value, so "newest first" lists show the provider's order unchanged
export function importCollection(userId, data, source, opts = {}) {
  const ts0 = opts.at ?? Date.now(); // (not called "base": the playlist loop below already uses that name)
  const stats = { liked: 0, playlists: 0, tracks: 0, matched: 0, missing: 0, playlistIds: [] };
  const seen = new Set();
  const note = (r) => { if (!seen.has(r.id)) { seen.add(r.id); stats.tracks++; r.matched ? stats.matched++ : stats.missing++; } };
  db.transaction(() => {
    trackIndex(true);
    let likeIdx = 0;
    for (const t of data.likes || []) {
      const r = upsertWanted(t, source);
      if (!r) continue;
      note(r);
      if (q.like.run(userId, r.id, ts0 - likeIdx++).changes) stats.liked++; else likeIdx--;
    }
    let plIdx = 0;
    for (const p of data.playlists || []) {
      const rows = (p.tracks || []).map((t) => upsertWanted(t, source)).filter(Boolean);
      if (!rows.length) continue;
      let name = String(p.name || 'Import').trim().slice(0, 120);
      if (q.plName.get(userId, name)) name = `${name} (${source})`;
      let n = 2, base = name;
      while (q.plName.get(userId, name)) name = `${base} ${n++}`;
      const pid = q.pl.run(userId, name, ts0 - plIdx++).lastInsertRowid;
      rows.forEach((r, i) => { note(r); q.plt.run(pid, r.id, i); });
      stats.playlists++;
      stats.playlistIds.push(pid);
    }
  })();
  return stats;
}

// library track for a title/artist, or null: strict key first, then the loose pass (same title without brackets, one artist in common, same kind)
export function findTrack(title, artist) {
  const hit = trackIndex().get(wantedKey(artist, title));
  if (hit) return hit;
  const lt = looseTitle(title), wk = kindOf(title), wa = artistSet(artist);
  if (!lt) return null;
  const rows = db.prepare('SELECT t.id, t.title, ar.name AS artist, aa.name AS album_artist FROM tracks t JOIN artists ar ON ar.id=t.artist_id JOIN albums al ON al.id=t.album_id JOIN artists aa ON aa.id=al.artist_id WHERE t.title LIKE ?').all(`%${String(title).split(/[(\[-]/)[0].trim().replace(/[%_]/g, '')}%`);
  for (const r of rows) {
    if (looseTitle(r.title) !== lt || kindOf(r.title) !== wk) continue;
    const ca = new Set([...artistSet(r.artist), ...artistSet(r.album_artist)]);
    if ([...wa].some((x) => ca.has(x))) return r.id;
  }
  return null;
}

// state of one wanted song: null (nobody asked yet) or { id, status, note }
export function wantedState(title, artist) {
  return db.prepare('SELECT id, status, note FROM wanted WHERE key=?').get(wantedKey(artist, title)) || null;
}

// Admin "check again": the strict match above (first artist + exact title / ISRC) misses songs that are there under a slightly
// different name ("Song (Remastered 2011)", "Song - Radio Edit", a credit order that differs). Looser pass for every open placeholder:
// same title without brackets / suffixes, one artist in common, same length (±5 s) and the same kind (a remix only matches a remix).
const KIND = /\b(remix|live|acoustic|instrumental|karaoke|cover|demo|sped up|slowed)\b/;
const looseTitle = (s) => norm(String(s).replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/\s[-–]\s.*$/, ' ').replace(/\b(feat|ft)\b.*$/i, ' '));
const kindOf = (s) => (String(s).toLowerCase().match(KIND) || [''])[0];
const artistSet = (a) => new Set(String(a || '').split(/[,;/&]|\bfeat\b|\bft\b|\bx\b/i).map((x) => norm(x)).filter(Boolean));

export function recheckWanted() {
  const strict = resolveWanted();
  const rows = db.prepare('SELECT t.id, t.title, t.duration, ar.name AS artist, aa.name AS album_artist FROM tracks t JOIN artists ar ON ar.id=t.artist_id JOIN albums al ON al.id=t.album_id JOIN artists aa ON aa.id=al.artist_id').all();
  const byTitle = new Map();
  for (const t of rows) {
    const k = looseTitle(t.title);
    if (!k) continue;
    if (!byTitle.has(k)) byTitle.set(k, []);
    byTitle.get(k).push({ id: t.id, kind: kindOf(t.title), dur: t.duration || 0, artists: new Set([...artistSet(t.artist), ...artistSet(t.album_artist)]) });
  }
  const open = db.prepare('SELECT id, title, artist, duration FROM wanted WHERE track_id IS NULL').all();
  const loose = [];
  db.transaction(() => {
    for (const w of open) {
      const cands = byTitle.get(looseTitle(w.title));
      if (!cands) continue;
      const wa = artistSet(w.artist), wk = kindOf(w.title);
      const hit = cands.find((c) => c.kind === wk && [...wa].some((x) => c.artists.has(x)) && (!w.duration || !c.dur || Math.abs(w.duration - c.dur) <= 5));
      if (hit) { sel.resolve.run(hit.id, w.id); loose.push(w.id); }
    }
  })();
  return { strict, loose, stillOpen: open.length - loose.length };
}
