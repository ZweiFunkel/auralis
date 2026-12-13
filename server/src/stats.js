import fs from 'node:fs';
import os from 'node:os';
import { db, DATA_DIR, MUSIC_DIR, getSetting, setSetting } from './db.js';
import { scanState } from './scan.js';
import { lidarrState } from './lidarr.js';
import { diskInfo } from './notify.js';
import { smartlibState, smartlibConfigured } from './smartlib.js';

const DAY = 86400e3;
const startedAt = Date.now();

function cpuTemp() {
  try { return +fs.readFileSync('/sys/class/thermal/thermal_zone0/temp', 'utf8') / 1000; } catch { return null; }
}
// the service cannot see /proc/cpuinfo (os.cpus() is empty), so count the cores from sysfs
function coreCount() {
  const n = os.availableParallelism?.() || os.cpus().length;
  if (n > 0) return n;
  try {
    return fs.readFileSync('/sys/devices/system/cpu/online', 'utf8').trim().split(',').reduce((a, r) => { const [x, y = x] = r.split('-').map(Number); return a + (y - x + 1); }, 0) || 1;
  } catch { return 1; }
}
// the Pi's power supply sensor: true once the voltage fell below ~4.63 V since boot
function undervolt() {
  try {
    for (const h of fs.readdirSync('/sys/class/hwmon')) {
      if (fs.readFileSync(`/sys/class/hwmon/${h}/name`, 'utf8').trim() === 'rpi_volt') return fs.readFileSync(`/sys/class/hwmon/${h}/in0_lcrit_alarm`, 'utf8').trim() === '1';
    }
  } catch { /* no such sensor */ }
  return null;
}
// ---- electricity: the Pi 4 has no power meter, so the draw is estimated from the load (idle ~2.7 W, full load ~6.4 W) and summed up per hour ----
const HOUR = 3600e3;
const estWatts = () => 2.7 + 3.7 * Math.min(1, os.loadavg()[0] / Math.max(1, coreCount()));
db.exec('CREATE TABLE IF NOT EXISTS power_hourly(hour INTEGER PRIMARY KEY, wh REAL NOT NULL)');
const addWh = db.prepare('INSERT INTO power_hourly(hour, wh) VALUES(?, ?) ON CONFLICT(hour) DO UPDATE SET wh = wh + excluded.wh');
setInterval(() => { try { addWh.run(Math.floor(Date.now() / HOUR) * HOUR, estWatts() / 60); } catch { /* db busy: skip one minute */ } }, 60e3).unref();

function powerReport() {
  const now = Date.now();
  const price = +getSetting('power_price', '0.35') || 0; // EUR per kWh
  const first = db.prepare('SELECT MIN(hour) h FROM power_hourly').get().h || now;
  const sum = (from) => (db.prepare('SELECT COALESCE(SUM(wh),0) w FROM power_hourly WHERE hour>=?').get(from).w) / 1000;
  const hoursSince = Math.max(1, (now - first) / HOUR);
  const mk = (key, days) => {
    const kwh = sum(days ? now - days * DAY : 0);
    const span = days ? Math.min(days * 24, hoursSince) : hoursSince;
    return { key, kwh, cost: kwh * price, hours: Math.round(span) };
  };
  const periods = [mk('day', 1), mk('week', 7), mk('month', 30), mk('half', 182), mk('year', 365), mk('all', 0)];
  const avgKw = sum(0) / hoursSince;
  const months = db.prepare("SELECT strftime('%Y-%m', hour/1000, 'unixepoch', 'localtime') m, SUM(wh)/1000 kwh FROM power_hourly GROUP BY m ORDER BY m DESC LIMIT 12").all()
    .map((x) => ({ month: x.m, kwh: x.kwh, cost: x.kwh * price }));
  return {
    price, since: first, watts: estWatts(), periods, months,
    forecast: { month: avgKw * 24 * 30.4 * price, year: avgKw * 24 * 365 * price, kwhYear: avgKw * 24 * 365 },
  };
}

function dirSize(f) { try { return fs.statSync(f).size; } catch { return 0; } }
function total(p) { try { const s = fs.statfsSync(p); return s.blocks * s.bsize; } catch { return null; } }

// "listening" stats for one user (own page) or everyone (admin)
function topFor(uid, since) {
  const w = uid ? 'p.user_id=? AND p.ts>?' : '1=1 AND p.ts>?';
  const args = uid ? [uid, since] : [since];
  return {
    plays: db.prepare(`SELECT COUNT(*) c, COALESCE(SUM(t.duration),0) secs FROM plays p JOIN tracks t ON t.id=p.track_id WHERE ${w}`).get(...args),
    tracks: db.prepare(`SELECT t.id, t.title, a.name artist, t.album_id albumId, COUNT(*) n FROM plays p JOIN tracks t ON t.id=p.track_id JOIN artists a ON a.id=t.artist_id WHERE ${w} GROUP BY t.id ORDER BY n DESC LIMIT 10`).all(...args),
    artists: db.prepare(`SELECT a.id, a.name, COUNT(*) n FROM plays p JOIN tracks t ON t.id=p.track_id JOIN artists a ON a.id=t.artist_id WHERE ${w} GROUP BY a.id ORDER BY n DESC LIMIT 10`).all(...args),
  };
}

export function statsRoutes(api, { adminOnly, nowPlaying }) {
  // own listening statistics (every user)
  api.get('/me/stats', async (req) => {
    const uid = req.user.id;
    const recent = db.prepare('SELECT p.ts, t.id, t.title, a.name artist, t.album_id albumId FROM plays p JOIN tracks t ON t.id=p.track_id JOIN artists a ON a.id=t.artist_id WHERE p.user_id=? ORDER BY p.ts DESC LIMIT 15').all(uid);
    return {
      week: topFor(uid, Date.now() - 7 * DAY), month: topFor(uid, Date.now() - 30 * DAY), all: topFor(uid, 0),
      likes: db.prepare('SELECT COUNT(*) c FROM likes WHERE user_id=?').get(uid).c,
      playlists: db.prepare('SELECT COUNT(*) c FROM playlists WHERE user_id=?').get(uid).c,
      recent,
    };
  });

  // who was here when, what did they listen to (admin)
  api.get('/admin/people', { preHandler: adminOnly }, async () => {
    const now = Date.now();
    const users = db.prepare('SELECT id,name,role,created FROM users ORDER BY name').all();
    return users.map((u) => {
      const s = db.prepare('SELECT MAX(last) last, MIN(created) first, COUNT(*) n FROM sessions WHERE user_id=? AND scope IS NULL').get(u.id);
      return {
        id: u.id, name: u.name, role: u.role, created: u.created,
        lastSeen: s.last || null, firstSeen: s.first || null, sessions: s.n,
        devices: db.prepare('SELECT name,last,revoked FROM devices WHERE user_id=? ORDER BY last DESC LIMIT 5').all(u.id),
        online: !!s.last && now - s.last < 15 * 60e3,
      };
    });
  });

  // overall numbers (admin)
  api.get('/admin/overview', { preHandler: adminOnly }, async () => {
    const now = Date.now();
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const from = new Date(new Date(now - i * DAY).toDateString()).getTime();
      days.push({ day: from, plays: db.prepare('SELECT COUNT(*) c FROM plays WHERE ts>=? AND ts<?').get(from, from + DAY).c });
    }
    return {
      days, ...topFor(0, now - 30 * DAY),
    };
  });

  // electricity use and cost (admin)
  api.get('/admin/power', { preHandler: adminOnly }, async () => powerReport());
  api.post('/admin/power', { preHandler: adminOnly }, async (req, reply) => {
    const p = Number(String(req.body?.price ?? '').replace(',', '.'));
    if (!(p >= 0 && p < 10)) return reply.code(400).send({ error: 'price per kWh in EUR, e.g. 0.35' });
    setSetting('power_price', String(p));
    return powerReport();
  });

  // how the Pi is doing (admin)
  api.get('/admin/system', { preHandler: adminOnly }, async () => {
    const mem = process.memoryUsage();
    const wanted = Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM wanted WHERE track_id IS NULL GROUP BY status').all().map((r) => [r.status, r.n]));
    const c = (sql) => db.prepare(sql).get().c;
    const disk = diskInfo();
    return {
      host: os.hostname(), platform: `${os.type()} ${os.release()} ${os.arch()}`, node: process.version,
      uptime: os.uptime(), appUptime: Math.round((Date.now() - startedAt) / 1000),
      cores: coreCount(), load: os.loadavg(), temp: cpuTemp(), undervolt: undervolt(),
      memTotal: os.totalmem(), memFree: os.freemem(), appRss: mem.rss, heap: mem.heapUsed,
      disk: { musicFree: disk.music, musicTotal: total(MUSIC_DIR), dataFree: disk.data, dataTotal: total(DATA_DIR) },
      dbSize: dirSize(fs.realpathSync(`${DATA_DIR}/auralis.db`)) + dirSize(`${fs.realpathSync(`${DATA_DIR}/auralis.db`)}-wal`), // the database may be a link to another drive
      counts: {
        tracks: c('SELECT COUNT(*) c FROM tracks'), albums: c('SELECT COUNT(*) c FROM albums'), artists: c('SELECT COUNT(*) c FROM artists'),
        users: c('SELECT COUNT(*) c FROM users'), plays: c('SELECT COUNT(*) c FROM plays'), sessions: c('SELECT COUNT(*) c FROM sessions WHERE scope IS NULL'),
        playlists: c('SELECT COUNT(*) c FROM playlists'),
      },
      wanted, scan: { ...scanState }, lidarr: { ...lidarrState },
      services: {
        smartlib: smartlibConfigured ? { error: smartlibState.error, last: smartlibState.last } : null,
        finder: null,
        sab: null,
      },
    };
  });
}
