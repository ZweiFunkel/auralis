// Audiobooks and audio plays are ordinary albums in the library (streaming services release them like that). For these the
// position is remembered per person, so that playing music in between does not send you back to the start.
// An album counts as one if it is recognised by its names or genre, or if somebody marked it by hand.
import { db } from './db.js';

db.exec('CREATE TABLE IF NOT EXISTS spoken_albums(album_id INTEGER PRIMARY KEY REFERENCES albums(id) ON DELETE CASCADE, spoken INTEGER NOT NULL)');

const NAMES = /die drei (\?\?\?|!!!|fragezeichen)|\bTKKG\b|bibi (blocksberg|und tina|& tina)|benjamin bl(ü|ue)mchen|f(ü|ue)nf freunde|h(ö|oe)rspiel|h(ö|oe)rbuch|audiobook/i;
const GENRE = /h(ö|oe)rspiel|h(ö|oe)rbuch|audio ?book|spoken/i;

const ROWS = `SELECT al.id, al.title, al.artist_id, ar.name AS artist, al.cover IS NOT NULL AS has_cover, s.spoken AS marked,
  COUNT(t.id) AS parts, SUM(t.duration) AS duration, GROUP_CONCAT(DISTINCT t.genre) AS genres
  FROM albums al JOIN artists ar ON ar.id=al.artist_id JOIN tracks t ON t.album_id=al.id LEFT JOIN spoken_albums s ON s.album_id=al.id`;
const isSpoken = (a) => (a.marked === null ? NAMES.test(`${a.artist} ${a.title}`) || GENRE.test(a.genres || '') : !!a.marked);
const albumRow = (id) => db.prepare(`${ROWS} WHERE al.id=? GROUP BY al.id`).get(id);
const partsOf = (id) => db.prepare('SELECT id, duration FROM tracks WHERE album_id=? ORDER BY disc_no, track_no, title').all(id);
const progressOf = (userId, albumId) => db.prepare("SELECT position, done, ts FROM listen_progress WHERE user_id=? AND kind='album' AND ref=?").get(userId, String(albumId));

// position within the whole album -> which part, and how far into it
function where(id, position) {
  let left = position;
  const parts = partsOf(id);
  for (let i = 0; i < parts.length; i++) {
    if (left < (parts[i].duration || 0) || i === parts.length - 1) return { trackId: parts[i].id, position: left, part: i + 1 };
    left -= parts[i].duration || 0;
  }
  return null;
}

export function hoerbuchRoutes(api) {
  // for the start page: what was broken off last, audio plays and podcast episodes together
  api.get('/resume', async (req) => {
    const rows = db.prepare("SELECT kind, ref, position, ts FROM listen_progress WHERE user_id=? AND done=0 AND position>30 ORDER BY ts DESC LIMIT 12").all(req.user.id);
    const episode = db.prepare('SELECT e.title, e.duration, e.summary, f.title AS sub, f.image FROM podcast_episodes e JOIN podcast_feeds f ON f.id=e.feed_id WHERE e.id=?');
    const items = [];
    for (const r of rows) {
      if (items.length >= 4) break;
      if (r.kind === 'podcast') {
        const e = episode.get(+r.ref);
        if (e) items.push({ kind: 'podcast', id: +r.ref, position: r.position, ...e });
      } else {
        const a = albumRow(+r.ref);
        if (a && isSpoken(a)) items.push({ kind: 'album', id: a.id, title: a.title, sub: a.artist, has_cover: !!a.has_cover, position: r.position, duration: Math.round(a.duration || 0) });
      }
    }
    return { items };
  });

  api.get('/hoerbuecher', async (req) => {
    const mine = new Map(db.prepare("SELECT ref, position, done, ts FROM listen_progress WHERE user_id=? AND kind='album'").all(req.user.id).map((r) => [+r.ref, r]));
    const books = db.prepare(`${ROWS} GROUP BY al.id`).all().filter(isSpoken).map((a) => ({
      id: a.id, title: a.title, artist: a.artist, has_cover: !!a.has_cover, parts: a.parts, duration: Math.round(a.duration || 0),
      position: mine.get(a.id)?.position || 0, done: !!mine.get(a.id)?.done, ts: mine.get(a.id)?.ts || 0,
    }));
    books.sort((a, b) => b.ts - a.ts || a.artist.localeCompare(b.artist, 'de') || a.title.localeCompare(b.title, 'de', { numeric: true }));
    return { books };
  });

  api.get('/albums/:id/spoken', async (req) => {
    const a = albumRow(+req.params.id);
    if (!a || !isSpoken(a)) return { spoken: false };
    const p = progressOf(req.user.id, a.id);
    const at = p && !p.done && p.position > 10 ? where(a.id, p.position) : null;
    return { spoken: true, done: !!p?.done, resume: at && { ...at, ts: p.ts } };
  });

  api.put('/albums/:id/spoken', async (req, reply) => {
    const id = +req.params.id;
    if (!db.prepare('SELECT 1 FROM albums WHERE id=?').get(id)) return reply.code(404).send({ error: 'not found' });
    db.prepare('INSERT INTO spoken_albums(album_id,spoken) VALUES(?,?) ON CONFLICT(album_id) DO UPDATE SET spoken=excluded.spoken').run(id, req.body?.on ? 1 : 0);
    return { ok: true };
  });

  // sent by the player for whatever it is playing; the answer tells it to stop asking for albums that are music
  api.put('/spoken/progress', async (req, reply) => {
    const { trackId, position } = req.body || {};
    if (!(position >= 0)) return reply.code(400).send({ error: 'bad request' });
    const t = db.prepare('SELECT album_id FROM tracks WHERE id=?').get(+trackId);
    const a = t && albumRow(t.album_id);
    if (!a || !isSpoken(a)) return { spoken: false, albumId: t?.album_id };
    const parts = partsOf(a.id);
    const i = parts.findIndex((p) => p.id === +trackId);
    const total = parts.reduce((s, p) => s + (p.duration || 0), 0);
    const at = parts.slice(0, i).reduce((s, p) => s + (p.duration || 0), 0) + +position;
    const done = total - at < 30;
    db.prepare(`INSERT INTO listen_progress(user_id,kind,ref,position,done,ts) VALUES(?,'album',?,?,?,?)
      ON CONFLICT(user_id,kind,ref) DO UPDATE SET position=excluded.position, done=excluded.done, ts=excluded.ts`)
      .run(req.user.id, String(a.id), done ? 0 : at, done ? 1 : 0, Date.now());
    return { spoken: true, albumId: a.id };
  });
}
