import { db } from './db.js';
import { notify } from './notify.js';

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const ym = (y, m) => `${y}-${String(m + 1).padStart(2, '0')}`;
const once = (uid, key) => db.prepare('INSERT OR IGNORE INTO notified(user_id,key) VALUES(?,?)').run(uid, key).changes > 0;

// the 30th of November: from then on the year recap is open
export const recapOpensAt = (year) => new Date(year, 10, 30).getTime();

function topTrackIds(uid, from, to, limit) {
  return db.prepare('SELECT track_id id, COUNT(*) n FROM plays WHERE user_id=? AND ts>=? AND ts<? GROUP BY track_id ORDER BY n DESC, MAX(ts) DESC LIMIT ?').all(uid, from, to, limit).map((r) => r.id);
}

function makePlaylist(uid, name, ids, kind, period) {
  const now = Date.now();
  const id = db.prepare('INSERT INTO playlists(user_id,name,created,kind,period) VALUES(?,?,?,?,?)').run(uid, name, now, kind, period).lastInsertRowid;
  const ins = db.prepare('INSERT INTO playlist_tracks(playlist_id,track_id,pos) VALUES(?,?,?)');
  db.transaction(() => ids.forEach((t, i) => ins.run(id, t, i)))();
  return id;
}

// On the 1st of every month: everybody gets a "top 50" playlist of the month before. The previous unsaved one is replaced; saved ones stay.
export function runMonthly(now = new Date()) {
  const y = now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
  const m = (now.getMonth() + 11) % 12;
  const period = ym(y, m);
  const from = new Date(y, m, 1).getTime(), to = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  let made = 0;
  for (const u of db.prepare('SELECT id FROM users').all()) {
    if (db.prepare("SELECT 1 FROM playlists WHERE user_id=? AND period=? AND kind IN ('monthly','kept')").get(u.id, period)) continue;
    if (db.prepare("SELECT 1 FROM notified WHERE user_id=? AND key=?").get(u.id, `monthly:${period}`)) continue; // already handled (and maybe deleted by the user)
    const ids = topTrackIds(u.id, from, to, 50);
    if (!ids.length) continue;
    db.prepare("DELETE FROM playlists WHERE user_id=? AND kind='monthly'").run(u.id);
    const pid = makePlaylist(u.id, `Dein Monat: ${MONTHS[m]} ${y}`, ids, 'monthly', period);
    once(u.id, `monthly:${period}`);
    notify(u.id, { type: 'monthly', title: `Deine Top ${ids.length} aus dem ${MONTHS[m]} ist da`, body: 'Wird nächsten Monat ersetzt – speichere sie, wenn du sie behalten willst.', link: `/playlist/${pid}` });
    made++;
  }
  return made;
}

// the year recap, "wrapped" style
export function recapFor(uid, year) {
  const from = new Date(year, 0, 1).getTime(), to = new Date(year + 1, 0, 1).getTime();
  const q = (sql, ...a) => db.prepare(sql).all(uid, from, to, ...a);
  const tot = db.prepare('SELECT COUNT(*) plays, COALESCE(SUM(t.duration),0) secs, COUNT(DISTINCT p.track_id) tracks, COUNT(DISTINCT t.artist_id) artists FROM plays p JOIN tracks t ON t.id=p.track_id WHERE p.user_id=? AND p.ts>=? AND p.ts<?').get(uid, from, to);
  if (!tot.plays) return { year, empty: true };
  const rows = db.prepare('SELECT p.ts FROM plays p WHERE p.user_id=? AND p.ts>=? AND p.ts<?').all(uid, from, to);
  const perDay = new Map(), perMonth = Array(12).fill(0), perHour = Array(24).fill(0);
  for (const r of rows) {
    const d = new Date(r.ts);
    const k = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    perDay.set(k, (perDay.get(k) || 0) + 1); perMonth[d.getMonth()]++; perHour[d.getHours()]++;
  }
  let best = null;
  for (const [k, n] of perDay) if (!best || n > best.n) best = { day: k, n };
  const [by, bm, bd] = best.day.split('-').map(Number);
  // longest streak of consecutive days with at least one play
  const days = [...perDay.keys()].map((k) => { const [a, b, c] = k.split('-').map(Number); return Math.round(new Date(a, b, c).getTime() / 864e5); }).sort((a, b) => a - b);
  let streak = 1, cur = 1;
  for (let i = 1; i < days.length; i++) { cur = days[i] - days[i - 1] <= 1 ? cur + 1 : 1; if (cur > streak) streak = cur; }
  const hour = perHour.indexOf(Math.max(...perHour));
  const topArtists = q('SELECT a.id, a.name, COUNT(*) n, SUM(t.duration) secs FROM plays p JOIN tracks t ON t.id=p.track_id JOIN artists a ON a.id=t.artist_id WHERE p.user_id=? AND p.ts>=? AND p.ts<? GROUP BY a.id ORDER BY n DESC LIMIT 5');
  return {
    year, empty: false,
    plays: tot.plays, minutes: Math.round(tot.secs / 60), tracks: tot.tracks, artists: tot.artists, activeDays: perDay.size, streak,
    bestDay: { date: new Date(by, bm, bd).getTime(), plays: best.n },
    bestMonth: perMonth.indexOf(Math.max(...perMonth)), perMonth,
    hour, topArtists,
    topTracks: q('SELECT t.id, t.title, a.name artist, t.album_id albumId, COUNT(*) n FROM plays p JOIN tracks t ON t.id=p.track_id JOIN artists a ON a.id=t.artist_id WHERE p.user_id=? AND p.ts>=? AND p.ts<? GROUP BY t.id ORDER BY n DESC LIMIT 5'),
    topAlbums: q('SELECT al.id, al.title, a.name artist, COUNT(*) n FROM plays p JOIN tracks t ON t.id=p.track_id JOIN albums al ON al.id=t.album_id JOIN artists a ON a.id=al.artist_id WHERE p.user_id=? AND p.ts>=? AND p.ts<? GROUP BY al.id ORDER BY n DESC LIMIT 5'),
    topGenres: q("SELECT t.genre name, COUNT(*) n FROM plays p JOIN tracks t ON t.id=p.track_id WHERE p.user_id=? AND p.ts>=? AND p.ts<? AND t.genre IS NOT NULL AND t.genre != '' GROUP BY t.genre ORDER BY n DESC LIMIT 5"),
    newArtists: db.prepare('SELECT COUNT(*) c FROM (SELECT t.artist_id FROM plays p JOIN tracks t ON t.id=p.track_id WHERE p.user_id=? GROUP BY t.artist_id HAVING MIN(p.ts)>=? AND MIN(p.ts)<?)').get(uid, from, to).c,
  };
}

// 30 November: tell everybody and drop a "top 100" playlist next to the recap
export function runRecap(now = new Date()) {
  const year = now.getFullYear();
  if (now.getTime() < recapOpensAt(year)) return 0;
  let n = 0;
  for (const u of db.prepare('SELECT id FROM users').all()) {
    if (!once(u.id, `recap:${year}`)) continue;
    const ids = topTrackIds(u.id, new Date(year, 0, 1).getTime(), new Date(year + 1, 0, 1).getTime(), 100);
    if (!ids.length) continue;
    const pid = makePlaylist(u.id, `Deine Top ${ids.length} ${year}`, ids, 'kept', `year-${year}`);
    notify(u.id, { type: 'recap', title: `Dein Jahresrückblick ${year} ist da`, body: `Plus deine Top ${ids.length} als Playlist.`, link: '/recap' });
    n++;
  }
  return n;
}

export function startMonthly() {
  const tick = () => { try { runMonthly(); runRecap(); } catch (e) { console.error('monthly', e.message); } };
  setTimeout(tick, 30e3);
  setInterval(tick, 3600e3);
}

export function monthlyRoutes(api, { adminOnly }) {
  api.get('/me/recap', async (req) => {
    const year = +req.query.year || new Date().getFullYear();
    const open = recapOpensAt(year);
    const preview = req.query.preview === '1' && req.user.role === 'admin';
    if (Date.now() < open && !preview) return { year, available: false, opensAt: open };
    return { available: true, opensAt: open, ...recapFor(req.user.id, year) };
  });
  // keep this month's playlist for good (it is no longer replaced next month)
  api.post('/playlists/:id/keep', async (req, reply) => {
    const r = db.prepare("UPDATE playlists SET kind='kept' WHERE id=? AND user_id=? AND kind='monthly'").run(+req.params.id, req.user.id);
    return r.changes ? { ok: true } : reply.code(404).send({ error: 'not found' });
  });
  // admin: run the jobs by hand for a given date (testing / catch-up)
  api.post('/admin/monthly/run', { preHandler: adminOnly }, async (req) => { const d = req.query.date ? new Date(req.query.date) : new Date(); return { monthly: runMonthly(d), recap: runRecap(d) }; });
}
