// Artists among the users. Whoever registers as an artist can publish own music; every song becomes a single of its own.
// A name that already has music in the library can only be taken after an admin agreed (nobody poses as somebody else).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { parseFile } from 'music-metadata';
import { db, DATA_DIR, UPLOAD_DIR } from './db.js';
import { addFiles } from './scan.js';
import { notify } from './notify.js';
import { norm } from './wanted.js';
import { nameKey, shareMusic, mkdirShared } from './util.js';

db.exec(`CREATE TABLE IF NOT EXISTS artist_accounts(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, key TEXT NOT NULL UNIQUE, status TEXT NOT NULL, ts INTEGER NOT NULL)`);
// blocked songs leave the library: the file waits in a dot folder the scanner never looks into, until an admin lets it back
db.exec(`CREATE TABLE IF NOT EXISTS studio_blocked(id INTEGER PRIMARY KEY, artist_key TEXT NOT NULL, title TEXT NOT NULL,
  path TEXT NOT NULL, orig_path TEXT NOT NULL, ts INTEGER NOT NULL)`);
const BLOCKED = path.join(UPLOAD_DIR, '.auralis-blocked');

function move(from, to) {
  try { fs.renameSync(from, to); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.writeFileSync(to, fs.readFileSync(from)); // the sandbox blocks copy_file, so plain read and write
    try { fs.unlinkSync(from); } catch (e2) { fs.rmSync(to, { force: true }); throw e2; }
  }
}
const allSongs = (key) => db.prepare(`SELECT t.id, t.title, t.path, t.album_id, al.cover IS NOT NULL AS has_cover FROM tracks t
  JOIN artists ar ON ar.id=t.artist_id JOIN albums al ON al.id=t.album_id WHERE ar.norm=? ORDER BY t.added DESC`).all(key);
const blockedSongs = (key) => db.prepare('SELECT id, title FROM studio_blocked WHERE artist_key=? ORDER BY ts DESC').all(key);

function block(key, song) {
  mkdirShared(BLOCKED, UPLOAD_DIR);
  const dest = path.join(BLOCKED, `${Date.now()}-${path.basename(song.path)}`);
  move(song.path, dest);
  db.prepare('INSERT INTO studio_blocked(artist_key,title,path,orig_path,ts) VALUES(?,?,?,?,?)').run(key, song.title, dest, song.path, Date.now());
  db.prepare('DELETE FROM tracks WHERE id=?').run(song.id);
  db.prepare('DELETE FROM albums WHERE id NOT IN (SELECT DISTINCT album_id FROM tracks)').run();
}

async function unblock(row) {
  mkdirShared(path.dirname(row.orig_path), UPLOAD_DIR);
  move(row.path, row.orig_path);
  db.prepare('DELETE FROM studio_blocked WHERE id=?').run(row.id);
  await addFiles([row.orig_path]);
}

const AUDIO = new Set(['.mp3', '.flac', '.m4a', '.ogg', '.opus', '.wav', '.aac']);
const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const MAX_FILE = 300 * 1048576;
const ffmpeg = (args) => new Promise((ok, no) => execFile('ffmpeg', ['-v', 'error', '-y', ...args], { timeout: 5 * 60e3 }, (e) => (e ? no(e) : ok())));

const account = (userId) => db.prepare('SELECT name, key, status FROM artist_accounts WHERE user_id=?').get(userId) || null;
export const isVerifiedArtist = (name) => !!db.prepare("SELECT 1 FROM artist_accounts WHERE key=? AND status='ok'").get(nameKey(name));
const folder = (userId) => path.join(UPLOAD_DIR, '_artists', String(userId));
const songsOf = (userId) => db.prepare(`SELECT t.id, t.title, t.album_id, al.released, al.cover IS NOT NULL AS has_cover, t.duration FROM tracks t JOIN albums al ON al.id=t.album_id
  WHERE t.path LIKE ? ORDER BY t.added DESC`).all(`${folder(userId)}${path.sep}%`);

async function square(src, albumId) {
  const out = path.join(DATA_DIR, 'covers', `${albumId}.jpg`);
  await ffmpeg(['-i', src, '-vf', "crop='min(iw,ih)':'min(iw,ih)',scale='min(800,iw)':-2", '-frames:v', '1', '-f', 'image2', out]);
  db.prepare("UPDATE albums SET cover=?, cover_src='artist' WHERE id=?").run(out, albumId);
}

// the file gets the artist's name in its tags and becomes a single
async function publish(user, me, file, original, cover) {
  const ext = path.extname(original).toLowerCase();
  const meta = await parseFile(file, { duration: true });
  if (!meta.format.duration) throw new Error('keine Tonspur');
  let title = String(meta.common.title || path.parse(original).name).replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 160) || 'Ohne Titel';
  const taken = db.prepare('SELECT 1 FROM albums al JOIN artists ar ON ar.id=al.artist_id WHERE ar.norm=? AND lower(al.title)=lower(?)');
  for (let n = 2, base = title; taken.get(me.key, title); n++) title = `${base} (${n})`;
  const out = ext === '.wav' ? '.flac' : ext === '.aac' ? '.m4a' : ext;
  const dir = folder(user.id);
  mkdirShared(dir, UPLOAD_DIR);
  const safe = title.replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '').slice(0, 90) || 'Song';
  const dest = path.join(dir, `${safe} [${Date.now()}]${out}`);
  const today = new Date().toLocaleDateString('sv-SE'); // the server's local day as YYYY-MM-DD
  const tags = [['artist', me.name], ['album_artist', me.name], ['title', title], ['album', title], ['date', today], ['copyright', `℗ ${today.slice(0, 4)} ${me.name}`]];
  const tmp = path.join(path.dirname(file), `tagged${out}`);
  await ffmpeg(['-i', file, '-map', '0:a', '-c:a', ext === '.wav' ? 'flac' : 'copy', ...tags.flatMap(([k, v]) => ['-metadata', `${k}=${v}`, '-metadata:s:a:0', `${k}=${v}`]), tmp]);
  await pipeline(fs.createReadStream(tmp), fs.createWriteStream(dest + '.part'));
  fs.renameSync(dest + '.part', dest);
  fs.rmSync(tmp, { force: true });
  shareMusic(dest);
  // the artist has to exist under exactly this name, or a name like "A & B" would be filed under "A"
  if (!db.prepare('SELECT 1 FROM artists WHERE norm=?').get(me.key)) db.prepare('INSERT INTO artists(name,norm) VALUES(?,?)').run(me.name, me.key);
  await addFiles([dest]);
  const t = db.prepare('SELECT album_id, artist_id FROM tracks WHERE path=?').get(dest);
  if (!t) throw new Error('nicht in die Bibliothek übernommen');
  db.prepare('UPDATE albums SET released=?, copyright=?, year=?, info_tried=? WHERE id=?').run(today, `℗ ${today.slice(0, 4)} ${me.name}`, +today.slice(0, 4), Date.now(), t.album_id);
  if (!cover && meta.common.picture?.[0]) { // no picture sent along: the one inside the file
    cover = path.join(path.dirname(file), 'embedded');
    fs.writeFileSync(cover, meta.common.picture[0].data);
  }
  if (cover) await square(cover, t.album_id).catch(() => {});
  return title;
}

export function studioRoutes(api, { removeTracks, audit }) {
  api.get('/studio', async (req) => {
    const me = account(req.user.id);
    const requests = req.user.role === 'admin'
      ? db.prepare("SELECT a.user_id, a.name, u.name AS user FROM artist_accounts a JOIN users u ON u.id=a.user_id WHERE a.status='pending' ORDER BY a.ts").all() : [];
    const artistId = me && db.prepare('SELECT id FROM artists WHERE norm=?').get(me.key)?.id;
    return { account: me && { name: me.name, status: me.status, artistId: artistId || null }, songs: me?.status === 'ok' ? songsOf(req.user.id) : [], blocked: me ? blockedSongs(me.key) : [], requests };
  });

  api.post('/studio/register', async (req, reply) => {
    const name = String(req.body?.name || '').replace(/[\x00-\x1f]/g, ' ').trim().replace(/\s+/g, ' ');
    const key = nameKey(name);
    if (name.length < 2 || name.length > 60 || !key) return reply.code(400).send({ error: 'Der Künstlername braucht 2 bis 60 Zeichen' });
    if (account(req.user.id)) return reply.code(409).send({ error: 'Du bist schon eingetragen' });
    if (db.prepare('SELECT 1 FROM artist_accounts WHERE key=?').get(key)) return reply.code(409).send({ error: 'Diesen Namen hat schon jemand' });
    const exists = db.prepare('SELECT 1 FROM artists ar WHERE ar.norm=? AND EXISTS(SELECT 1 FROM tracks WHERE artist_id=ar.id)').get(key);
    const status = exists && req.user.role !== 'admin' ? 'pending' : 'ok';
    db.prepare('INSERT INTO artist_accounts(user_id,name,key,status,ts) VALUES(?,?,?,?,?)').run(req.user.id, name, key, status, Date.now());
    if (status === 'pending') {
      for (const a of db.prepare("SELECT id FROM users WHERE role='admin'").all()) notify(a.id, { type: 'artist_request', title: `Künstler-Anfrage: ${req.user.name} möchte „${name}“ sein`, body: 'Den Namen gibt es schon in der Bibliothek.', link: '/studio' });
    }
    return { status };
  });

  api.post('/studio/requests/:user', async (req, reply) => {
    if (req.user.role !== 'admin') return reply.code(403).send({ error: 'Nur Admins' });
    const user = +req.params.user;
    const r = account(user);
    if (!r || r.status !== 'pending') return reply.code(404).send({ error: 'not found' });
    if (req.body?.ok) db.prepare("UPDATE artist_accounts SET status='ok' WHERE user_id=?").run(user);
    else db.prepare('DELETE FROM artist_accounts WHERE user_id=?').run(user);
    notify(user, { type: 'artist_answer', title: req.body?.ok ? `Du bist jetzt als „${r.name}“ eingetragen` : `„${r.name}“ wurde nicht freigegeben`, link: '/studio' });
    return { ok: true };
  });

  api.post('/studio/upload', async (req, reply) => {
    const owner = req.query.for ? +req.query.for : req.user.id;
    if (owner !== req.user.id && req.user.role !== 'admin') return reply.code(403).send({ error: 'Nur Admins' });
    const me = account(owner);
    if (me?.status === 'blocked') return reply.code(403).send({ error: 'Dieser Künstler ist gesperrt' });
    if (me?.status !== 'ok') return reply.code(403).send({ error: 'Erst als Künstler eintragen' });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-'));
    const songs = [], failed = [];
    let cover = null, n = 0;
    try {
      for await (const part of req.files({ limits: { fileSize: MAX_FILE, files: 30 } })) {
        const original = path.basename(part.filename || '');
        const ext = path.extname(original).toLowerCase();
        if (!AUDIO.has(ext) && !IMAGE.has(ext)) { part.file.resume(); failed.push(original); continue; }
        const file = path.join(tmp, `${n++}${ext}`);
        await pipeline(part.file, fs.createWriteStream(file));
        if (part.file.truncated) { failed.push(original); continue; }
        if (IMAGE.has(ext)) cover = file; else songs.push({ file, original });
      }
      const published = [];
      for (const s of songs) {
        try { published.push(await publish({ id: owner }, me, s.file, s.original, cover)); } catch (e) { console.warn('studio upload', e.message); failed.push(s.original); }
      }
      if (published.length) {
        const artistId = db.prepare('SELECT id FROM artists WHERE norm=?').get(me.key)?.id;
        for (const f of db.prepare('SELECT user_id FROM follows WHERE key=? AND user_id!=?').all(norm(me.name), req.user.id)) {
          notify(f.user_id, { type: 'artist_upload', title: `Neu von ${me.name}`, body: published.slice(0, 3).join(', '), link: artistId ? `/artist/${artistId}` : '/' });
        }
      }
      return { published, failed };
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  // ---- admin: everybody's songs, blocking, accounts for others ----
  const admin = { preHandler: async (req, reply) => { if (req.user.role !== 'admin') return reply.code(403).send({ error: 'Nur Admins' }); } };

  api.get('/studio/admin', admin, async () => ({
    artists: db.prepare('SELECT a.user_id, a.name, a.key, a.status, u.name AS user FROM artist_accounts a JOIN users u ON u.id=a.user_id ORDER BY a.name COLLATE NOCASE').all()
      .map(({ key, ...a }) => ({ ...a, songs: allSongs(key).map(({ path: _p, ...s }) => s), blocked: blockedSongs(key) })),
    users: db.prepare('SELECT id, name FROM users WHERE id NOT IN (SELECT user_id FROM artist_accounts) ORDER BY name COLLATE NOCASE').all(),
  }));

  api.post('/studio/admin/artists', admin, async (req, reply) => {
    const user = +req.body?.user;
    const name = String(req.body?.name || '').replace(/[\x00-\x1f]/g, ' ').trim().replace(/\s+/g, ' ');
    const key = nameKey(name);
    if (!db.prepare('SELECT 1 FROM users WHERE id=?').get(user) || name.length < 2 || name.length > 60 || !key) return reply.code(400).send({ error: 'Person und Name angeben' });
    if (account(user) || db.prepare('SELECT 1 FROM artist_accounts WHERE key=?').get(key)) return reply.code(409).send({ error: 'Person oder Name ist schon vergeben' });
    db.prepare("INSERT INTO artist_accounts(user_id,name,key,status,ts) VALUES(?,?,?,'ok',?)").run(user, name, key, Date.now());
    notify(user, { type: 'artist_answer', title: `Du bist jetzt als „${name}“ eingetragen`, link: '/studio' });
    return { ok: true };
  });

  // block an artist: no uploads, every song disappears until the block is lifted
  api.post('/studio/admin/artists/:user/block', admin, async (req, reply) => {
    const user = +req.params.user;
    const me = account(user);
    if (!me || me.status === 'pending') return reply.code(404).send({ error: 'not found' });
    const on = !!req.body?.on;
    db.prepare('UPDATE artist_accounts SET status=? WHERE user_id=?').run(on ? 'blocked' : 'ok', user);
    let failed = 0;
    if (on) { for (const s of allSongs(me.key)) { try { block(me.key, s); } catch (e) { failed++; console.warn('block', e.message); } } }
    else for (const row of db.prepare('SELECT * FROM studio_blocked WHERE artist_key=?').all(me.key)) { try { await unblock(row); } catch (e) { failed++; console.warn('unblock', e.message); } }
    audit('artist_block', req, { by: req.user.name, artist: me.name, on, failed });
    return { ok: true, failed };
  });

  api.delete('/studio/admin/artists/:user', admin, async (req) => { // the songs stay, only the person is no longer this artist
    db.prepare("DELETE FROM artist_accounts WHERE user_id=? AND status!='blocked'").run(+req.params.user);
    return { ok: true };
  });

  api.post('/studio/admin/songs/:id/:action', admin, async (req, reply) => {
    const { id, action } = req.params;
    if (action === 'unblock') {
      const row = db.prepare('SELECT * FROM studio_blocked WHERE id=?').get(+id);
      if (!row) return reply.code(404).send({ error: 'not found' });
      await unblock(row);
      return { ok: true };
    }
    const song = db.prepare('SELECT t.id, t.title, t.path, t.album_id, ar.norm AS key FROM tracks t JOIN artists ar ON ar.id=t.artist_id WHERE t.id=?').get(+id);
    if (!song || !db.prepare('SELECT 1 FROM artist_accounts WHERE key=?').get(song.key)) return reply.code(404).send({ error: 'not found' });
    audit(`song_${action}`, req, { by: req.user.name, title: song.title });
    if (action === 'block') { try { block(song.key, song); } catch (e) { return reply.code(500).send({ error: `Sperren nicht möglich: ${e.message}` }); } return { ok: true }; }
    if (action === 'delete') { removeTracks([song.id]); return { ok: true }; }
    if (action === 'rename') {
      const title = String(req.body?.title || '').replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 160);
      if (!title) return reply.code(400).send({ error: 'Titel fehlt' });
      const ext = path.extname(song.path).toLowerCase();
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-'));
      const single = db.prepare('SELECT COUNT(*) FROM tracks WHERE album_id=?').pluck().get(song.album_id) === 1; // a single carries the song's name
      try {
        const tags = [['title', title], ...(single ? [['album', title]] : [])];
        const out = path.join(tmp, `renamed${ext}`);
        await ffmpeg(['-i', song.path, '-map', '0', '-c', 'copy', ...tags.flatMap(([k, v]) => ['-metadata', `${k}=${v}`, '-metadata:s:a:0', `${k}=${v}`]), out]);
        await pipeline(fs.createReadStream(out), fs.createWriteStream(`${song.path}.part`));
        fs.renameSync(`${song.path}.part`, song.path);
        shareMusic(song.path);
        db.prepare('UPDATE tracks SET title=? WHERE id=?').run(title, song.id);
        if (single) db.prepare('UPDATE albums SET title=? WHERE id=?').run(title, song.album_id); // so the scanner keeps cover and date
        await addFiles([song.path]);
      } catch (e) { return reply.code(500).send({ error: `Umbenennen nicht möglich: ${e.message}` }); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
      return { ok: true };
    }
    return reply.code(400).send({ error: 'bad request' });
  });

  api.delete('/studio/songs/:id', async (req, reply) => {
    const id = +req.params.id;
    if (!songsOf(req.user.id).some((s) => s.id === id)) return reply.code(404).send({ error: 'not found' });
    removeTracks([id]);
    return { ok: true };
  });
}
