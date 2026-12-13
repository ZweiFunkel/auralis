import fs from 'node:fs';
import { db, getSetting, MUSIC_DIR, DATA_DIR } from './db.js';
import { norm, addWishes } from './wanted.js';
import { lidarrConfigured, upcomingAlbums, reconcileFollows } from './lidarr.js';

export function notify(userId, { type, title, body = null, link = null }) {
  db.prepare('INSERT INTO notifications(user_id,type,title,body,link,ts) VALUES(?,?,?,?,?,?)').run(userId, type, title, body, link, Date.now());
}

const once = (userId, key) => db.prepare('INSERT OR IGNORE INTO notified(user_id,key) VALUES(?,?)').run(userId, key).changes > 0;

async function webhook(text) {
  const url = process.env.ADMIN_WEBHOOK_URL;
  if (!url) return;
  try { await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: text }), signal: AbortSignal.timeout(8000) }); } catch { /* best effort */ }
}

// ---- new albums in the library from artists a user follows ----
const seedNames = !db.prepare("SELECT 1 FROM notified WHERE key LIKE 'newname:%' LIMIT 1").get();
if (seedNames) { // albums that are in the library already are not news when their files get replaced
  const follows = db.prepare('SELECT user_id, key FROM follows').all();
  const add = db.prepare('INSERT OR IGNORE INTO notified(user_id,key) VALUES(?,?)');
  const albums = db.prepare('SELECT al.title, ar.name AS artist FROM albums al JOIN artists ar ON ar.id=al.artist_id').all();
  db.transaction(() => { for (const al of albums) { const k = norm(al.artist); for (const f of follows) if (f.key === k) add.run(f.user_id, `newname:${k}:${norm(al.title)}`); } })();
}
let lastCheck = Number(getSetting('release_check', Date.now()));
export function checkNewReleases() {
  const since = lastCheck;
  lastCheck = Date.now();
  db.prepare("INSERT INTO settings(key,value) VALUES('release_check',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(lastCheck));
  const fresh = db.prepare('SELECT al.id, al.title, ar.name AS artist FROM albums al JOIN artists ar ON ar.id=al.artist_id WHERE al.added > ?').all(since);
  if (!fresh.length) return 0;
  const follows = db.prepare('SELECT user_id, key FROM follows').all();
  let n = 0;
  for (const a of fresh) {
    const k = norm(a.artist);
    for (const f of follows) {
      if (f.key === k && once(f.user_id, `newname:${k}:${norm(a.title)}`) && once(f.user_id, `new:${a.id}`)) {
        notify(f.user_id, { type: 'new_release', title: `${a.artist}: ${a.title}`, body: 'newRelease', link: `/album/${a.id}` });
        n++;
      }
    }
  }
  return n;
}

// ---- announced releases (Lidarr calendar) for followed artists ----
export async function checkUpcoming() {
  if (!lidarrConfigured) return;
  let list;
  try { list = await upcomingAlbums(45, 21); } catch { return; } // also what came out in the last three weeks
  const follows = db.prepare('SELECT user_id, key FROM follows').all();
  for (const a of list) {
    for (const f of follows) {
      if (f.key === norm(a.artist) && once(f.user_id, `up:${a.id}`)) {
        const out = a.date && new Date(a.date) <= new Date();
        notify(f.user_id, { type: out ? 'released' : 'upcoming', title: `${a.artist}: ${a.title}`, body: String(a.date || '').slice(0, 10), link: `/search?q=${encodeURIComponent(`${a.artist} ${a.title}`)}` });
      }
    }
  }
}

// ---- disk space: warn all admins when the music volume drops below the threshold (default 250 GB) ----
const GB = 1024 ** 3;
function freeBytes(p) { try { const s = fs.statfsSync(p); return s.bavail * s.bsize; } catch { return null; } }
export const diskInfo = () => ({
  music: freeBytes(MUSIC_DIR), data: freeBytes(DATA_DIR), warnGb: +getSetting('disk_warn_gb', 250),
});

export async function checkDisk() {
  const { music, data, warnGb } = diskInfo();
  const issues = [];
  if (music !== null && music < warnGb * GB) issues.push({ key: 'music', text: `Speicher knapp: nur noch ${(music / GB).toFixed(0)} GB frei auf dem Musik-Laufwerk (Grenze ${warnGb} GB).` });
  if (data !== null && data < 2 * GB) issues.push({ key: 'data', text: `System-Laufwerk fast voll: nur noch ${(data / GB).toFixed(1)} GB frei.` });
  const day = new Date().toISOString().slice(0, 10);
  for (const i of issues) {
    for (const u of db.prepare("SELECT id FROM users WHERE role='admin'").all()) {
      if (once(u.id, `disk:${i.key}:${day}`)) notify(u.id, { type: 'disk_low', title: i.text, link: '/settings' });
    }
    if (db.prepare("SELECT 1 FROM notified WHERE user_id=0 AND key=?").get(`wh:${i.key}:${day}`) === undefined) {
      db.prepare('INSERT OR IGNORE INTO notified(user_id,key) VALUES(0,?)').run(`wh:${i.key}:${day}`);
      await webhook(`Auralis: ${i.text}`);
    }
  }
}

// ---- new releases of followed artists: Deezer lists them, every song becomes a wish (fetched through Lidarr) ----
db.exec('CREATE TABLE IF NOT EXISTS release_seen(key TEXT NOT NULL, deezer_id INTEGER NOT NULL, artist TEXT NOT NULL, title TEXT NOT NULL, date TEXT, ts INTEGER NOT NULL, PRIMARY KEY(key, deezer_id))');
try { db.exec('ALTER TABLE release_seen ADD COLUMN cover TEXT'); } catch { /* exists */ }
db.exec('CREATE TABLE IF NOT EXISTS follow_deezer(key TEXT PRIMARY KEY, deezer_id INTEGER NOT NULL DEFAULT 0, name TEXT)');
const JUNK_ALBUM = /\b(live|compilation|remix(es)?|demo|karaoke|instrumental|tribute|bootleg|mixtape|dj.?mix|soundtrack)\b/i;
const JUNK_TITLE = /\b(karaoke|instrumental|demo|live (at|in|from)|remix|acoustic version|sped up|slowed|8d)\b|\(live\b/i;
const dz = async (u) => (await fetch(`https://api.deezer.com/${u}`, { signal: AbortSignal.timeout(15000) })).json();
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
let releaseRunning = false;
export async function checkFollowedReleases() {
  if (releaseRunning) return { skipped: true };
  releaseRunning = true;
  const out = { artists: 0, albums: 0, songs: 0, failed: 0 };
  try {
    const follows = db.prepare('SELECT key, MIN(name) AS name FROM follows GROUP BY key').all();
    const today = new Date().toISOString().slice(0, 10);
    const cutoff = new Date(Date.now() - 60 * 86400e3).toISOString().slice(0, 10); // older albums are only remembered, not downloaded
    for (const f of follows) {
      try {
        let row = db.prepare('SELECT deezer_id FROM follow_deezer WHERE key=?').get(f.key);
        if (!row) {
          const found = (await dz(`search/artist?q=${encodeURIComponent(f.name)}&limit=5`)).data || [];
          const ar = found.find((x) => norm(x.name) === f.key); // exact name only: a wrong artist would download the wrong music
          db.prepare('INSERT OR REPLACE INTO follow_deezer(key,deezer_id,name) VALUES(?,?,?)').run(f.key, ar?.id || 0, ar?.name || f.name);
          row = { deezer_id: ar?.id || 0 };
          await nap(300);
        }
        if (!row.deezer_id) continue;
        out.artists++;
        const albums = ((await dz(`artist/${row.deezer_id}/albums?limit=50`)).data || []).filter((a) => ['album', 'ep', 'single'].includes(a.record_type) && !JUNK_ALBUM.test(a.title));
        for (const al of albums) {
          const date = String(al.release_date || '').slice(0, 10);
          if (!date || date > today) continue; // announced only: look again later
          const pic = al.cover_medium || al.cover || null;
          if (db.prepare('SELECT 1 FROM release_seen WHERE key=? AND deezer_id=?').get(f.key, al.id)) {
            if (pic) db.prepare('UPDATE release_seen SET cover=? WHERE key=? AND deezer_id=? AND cover IS NULL').run(pic, f.key, al.id); // fills in the picture of albums seen before
            continue;
          }
          db.prepare('INSERT INTO release_seen(key,deezer_id,artist,title,date,ts,cover) VALUES(?,?,?,?,?,?,?)').run(f.key, al.id, f.name, al.title, date, Date.now(), pic);
          if (date < cutoff) continue;
          const seen = new Set();
          const tracks = ((await dz(`album/${al.id}/tracks?limit=100`)).data || []).filter((t) => !JUNK_TITLE.test(t.title) && !seen.has(norm(t.title)) && seen.add(norm(t.title)));
          out.songs += addWishes(tracks.map((t) => ({ title: t.title, artist: f.name, album: al.title, isrc: t.isrc })), 'release').length;
          out.albums++;
          for (const u of db.prepare('SELECT user_id FROM follows WHERE key=?').all(f.key)) {
            if (once(u.user_id, `rel:${f.key}:${al.id}`)) notify(u.user_id, { type: 'released', title: `${f.name}: ${al.title}`, body: date, link: `/search?q=${encodeURIComponent(`${f.name} ${al.title}`)}` });
          }
          await nap(300);
        }
        await nap(300);
      } catch { out.failed++; }
    }
  } finally { releaseRunning = false; }
  console.log(`new releases check: ${out.artists} artists, ${out.albums} new albums, ${out.songs} songs wished, ${out.failed} failed`);
  return out;
}

export async function checkFollowsMonitored() {
  if (!lidarrConfigured) return;
  const follows = db.prepare('SELECT key, MIN(name) AS name, MAX(mbid) AS mbid FROM follows GROUP BY key').all();
  if (!follows.length) return;
  try {
    const r = await reconcileFollows(follows);
    console.log(`follows check: ${r.followed} followed, ${r.fixed} switched on in Lidarr, ${r.notFound.length} not found${r.notFound.length ? ` (${r.notFound.join(', ')})` : ''}, ${r.failed} failed`);
  } catch (e) { console.log(`follows check failed: ${e.message}`); }
}

export function startMonitors() {
  setInterval(() => checkFollowsMonitored().catch(() => {}), 6 * 3600e3);
  setTimeout(() => checkFollowsMonitored().catch(() => {}), 120e3);
  setInterval(() => checkFollowedReleases().catch(() => {}), 3 * 3600e3);
  setTimeout(() => checkFollowedReleases().catch(() => {}), 150e3);
  setInterval(() => checkDisk().catch(() => {}), 30 * 60e3);
  setInterval(() => checkUpcoming().catch(() => {}), 3 * 3600e3);
  setTimeout(() => { checkDisk().catch(() => {}); checkUpcoming().catch(() => {}); }, 20e3);
}

// songs that were greyed out in someone's lists just became playable: one summary per person
// what each person has already been told has arrived, and in which quality: a song that is replaced by a better file is "improved", not "new"
const announcedNew = !db.prepare("SELECT 1 FROM sqlite_master WHERE name='announced'").get();
db.exec('CREATE TABLE IF NOT EXISTS announced(user_id INTEGER NOT NULL, wanted_id INTEGER NOT NULL, lossless INTEGER, bit_depth INTEGER, bitrate INTEGER, PRIMARY KEY(user_id, wanted_id))');
if (announcedNew) { // everything that is already there counts as announced
  db.exec(`INSERT OR IGNORE INTO announced SELECT u.user_id, w.id, t.lossless, t.bit_depth, t.bitrate FROM (SELECT user_id, wanted_id FROM likes WHERE wanted_id IS NOT NULL
    UNION SELECT p.user_id, pt.wanted_id FROM playlist_tracks pt JOIN playlists p ON p.id=pt.playlist_id WHERE pt.wanted_id IS NOT NULL) u
    JOIN wanted w ON w.id=u.wanted_id JOIN tracks t ON t.id=w.track_id`);
}
const tier = (t) => (t.lossless ? ((t.bit_depth || 16) >= 24 ? 5 : 4) : t.bitrate >= 300 ? 3 : t.bitrate >= 250 ? 2 : 1);
const quality = (t) => (t.lossless ? `FLAC ${t.bit_depth || 16}-bit` : `${t.bitrate || '?'} kbps`);
const listText = (l) => l.slice(0, 12).join('\n') + (l.length > 12 ? `\n+${l.length - 12}` : '');

export function notifyArrived(ids) {
  if (!ids?.length) return;
  const mark = ids.map(Number).join(',');
  const rows = db.prepare(`SELECT user_id, wanted_id FROM likes WHERE wanted_id IN (${mark})
      UNION SELECT p.user_id, pt.wanted_id FROM playlist_tracks pt JOIN playlists p ON p.id=pt.playlist_id WHERE pt.wanted_id IN (${mark})`).all();
  const songs = new Map(db.prepare(`SELECT w.id, w.artist, w.title, t.lossless, t.bit_depth, t.bitrate FROM wanted w JOIN tracks t ON t.id=w.track_id WHERE w.id IN (${mark})`).all().map((w) => [w.id, w]));
  const before = db.prepare('SELECT lossless, bit_depth, bitrate FROM announced WHERE user_id=? AND wanted_id=?');
  const save = db.prepare('INSERT OR REPLACE INTO announced VALUES(?,?,?,?,?)');
  const byUser = new Map();
  for (const r of rows) {
    const now = songs.get(r.wanted_id);
    if (!now) continue;
    const old = before.get(r.user_id, r.wanted_id);
    if (old && tier(now) <= tier(old)) continue; // the same song came back: nothing to tell
    save.run(r.user_id, r.wanted_id, now.lossless, now.bit_depth, now.bitrate);
    if (!byUser.has(r.user_id)) byUser.set(r.user_id, { fresh: [], better: [] });
    const name = `${now.artist} - ${now.title}`;
    if (old) byUser.get(r.user_id).better.push({ name, change: `${quality(old)} → ${quality(now)}` });
    else byUser.get(r.user_id).fresh.push(name);
  }
  for (const [userId, { fresh, better }] of byUser) {
    // the body carries the song names (first 12, then "+ n more") so the notification says which songs are meant
    if (fresh.length) notify(userId, { type: 'import_arrived', title: String(fresh.length), body: listText(fresh), link: '/library/liked' });
    if (better.length === 1) notify(userId, { type: 'quality_upgrade', title: better[0].name, body: better[0].change, link: '/library/liked' });
    else if (better.length) notify(userId, { type: 'quality_upgrade', title: `${better.length} Songs`, body: listText(better.map((b) => `${b.name} (${b.change})`)), link: '/library/liked' });
  }
}
