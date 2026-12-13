// Daily charts: every user gets playlists "Charts Deutschland" / "Charts Weltweit" that are refreshed once a day from Deezer's public charts.
// Songs the library does not have yet become wishes (source 'charts') and go to the library service like every other request.
import { db } from './db.js';
import { addWishes } from './wanted.js';

const LISTS = [
  { period: 'de', name: 'Charts Deutschland', url: 'https://api.deezer.com/playlist/1111143121/tracks?limit=100' },
  { period: 'world', name: 'Charts Weltweit', url: 'https://api.deezer.com/chart/0/tracks?limit=100' },
];

const getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
const setSetting = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
const today = () => new Date().toISOString().slice(0, 10);

async function fetchChart(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`deezer ${r.status}`);
  const j = await r.json();
  return (j.data || []).map((t) => ({ title: t.title, artist: t.artist?.name, isrc: t.isrc, album: t.album?.title, duration: t.duration })).filter((t) => t.title && t.artist);
}

function fill(userId, list, ids) {
  const get = db.prepare('SELECT track_id FROM wanted WHERE id=?');
  let pl = db.prepare("SELECT id FROM playlists WHERE user_id=? AND kind='charts' AND period=?").get(userId, list.period)?.id;
  if (!pl) pl = db.prepare("INSERT INTO playlists(user_id,name,created,kind,period) VALUES(?,?,?,'charts',?)").run(userId, list.name, Date.now(), list.period).lastInsertRowid;
  const ins = db.prepare('INSERT INTO playlist_tracks(playlist_id,track_id,wanted_id,pos) VALUES(?,?,?,?)');
  db.transaction(() => {
    db.prepare('DELETE FROM playlist_tracks WHERE playlist_id=?').run(pl);
    ids.forEach((id, i) => { const tid = get.get(id)?.track_id || null; ins.run(pl, tid, tid ? null : id, i); });
  })();
}

export async function runCharts() {
  let done = 0;
  for (const list of LISTS) {
    try {
      const tracks = await fetchChart(list.url);
      if (!tracks.length) continue;
      const ids = [...new Set(addWishes(tracks, 'charts'))];
      for (const u of db.prepare('SELECT id FROM users').all()) fill(u.id, list, ids);
      done++;
    } catch (e) { console.error('charts', list.name, e.message); return false; }
  }
  if (done) { setSetting('charts_last', today()); setSetting('charts_updated', Date.now()); }
  return done > 0;
}

export function startCharts() {
  const tick = () => { if (getSetting('charts_last') !== today()) runCharts().catch((e) => console.error('charts', e.message)); };
  setTimeout(tick, 180e3);
  setInterval(tick, 3600e3);
}

export function chartsRoutes(api, { adminOnly }) {
  api.post('/admin/charts/run', { preHandler: adminOnly }, async () => ({ ok: await runCharts() }));
}
