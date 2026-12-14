import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
const gzipAsync = promisify(zlib.gzip);
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { db, getSetting, setSetting, MUSIC_DIR, UPLOAD_DIR, DATA_DIR } from './db.js';
import { hashPw, checkPw, createSession, mediaKey, verifyMediaKey, scopedKey, verifyScopedKey, authHook, adminOnly, leaseSig } from './auth.js';
import { scanLibrary, scanChanged, scanState, addFiles, checkSince } from './scan.js';
import { removeTracks } from './remove.js';
import { mashupRoutes } from './mashup.js';
import { youtubeRoutes } from './youtube.js';
import { podcastRoutes, podcastMedia } from './podcasts.js';
import { releaseRoutes, wantReleases } from './releases.js';
import { studioRoutes, isVerifiedArtist } from './studio.js';
import { hoerbuchRoutes } from './hoerbuecher.js';
import { ocrImage, tracksFromText } from './ocr.js';
import { startLinkImport, linkJob, previewLink } from './spotifylinks.js';
import { startFinder, finderStats } from './finder.js';
import { statusCache, smartlibSongs, startSmartlib, smartlibConfigured, smartlibState, smartlibDashboard, smartlibCheck, syncSmartlib } from './smartlib.js';
import { startVideoWorker, videoFor, videoPath, videoStats, requestVideo } from './videos.js';
import { lidarrConfigured, lidarrState, processWanted, startLidarrWorker, discover, requestAlbumById, saveAlbumForUser, albumTotal, deezerAlbumTotal, wishAlbumFromDeezer, wishArtistFromDeezer, requestArtistById, downloadQueue, missingList, searchAlbumAgain, retryQueueItem, queueIndex, albumIndex } from './lidarr.js';
import { handleAlexa, linkAlexa, listAlexa, unlinkAlexa, alexaReady } from './alexa.js';
import { followInLidarr, unfollowInLidarr, artistInfo, downloadWholeArtist, artistCatalog } from './lidarr.js';
import { startMonitors, diskInfo, checkDisk, notify, notifyArrived, checkFollowedReleases } from './notify.js';
import { norm, recheckWanted, findTrack, wantedState, importCollection, addWishes, likeWishes } from './wanted.js';
import { nameKey, shareMusic, shareTree } from './util.js';
import { getLyrics } from './lyrics.js';
import { detectAiAll } from './ai.js';
import { recheckCovers, ensureArtistImage } from './covers.js';
import { statsRoutes } from './stats.js';
import { deezerArtist, titleKey, deezerSearch } from './deezer.js';
import { connectRoutes } from './connect.js';
import { jamRoutes, jamOf } from './jam.js';
import { echoRoutes } from './echo.js';
import { shareRoutes } from './share.js';
import { sampleRoutes } from './samplelink.js';
import { monthlyRoutes, startMonthly } from './monthly.js';
import { chartsRoutes, startCharts } from './charts.js';
import { feedbackRoutes } from './feedback.js';
import { loudnessRoutes, startLoudness } from './loudness.js';
import { accountRoutes, publicAccountRoutes, mailReady } from './account.js';
import multipart from '@fastify/multipart';
import { pipeline } from 'node:stream/promises';
import { importFile, spotifyCallback, spotifyStart } from './importers.js';
import { jobs, viewOf, startJob } from './importflow.js';
import { tidalCallback, tidalStart } from './tidal.js';

const PORT = +(process.env.PORT || 4533);
const HOOK_TOKEN = process.env.LIDARR_HOOK_TOKEN || '';
const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');

// Only believe X-Forwarded-* from the proxy we sit behind (TRUST_PROXY=<address of your reverse proxy>), otherwise anyone could fake their IP.
const trustProxy = process.env.TRUST_PROXY ? process.env.TRUST_PROXY.split(',').map((s) => s.trim()) : false;
const app = Fastify({ logger: { level: 'warn' }, trustProxy, bodyLimit: 1024 * 1024 });

const audit = (event, req, extra = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), event, ip: req?.ip, ...extra }));

// never leak internals
app.setErrorHandler((err, req, reply) => {
  if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
  console.error(JSON.stringify({ t: new Date().toISOString(), event: 'error', url: req.url.split('?')[0], msg: err.message }));
  return reply.code(500).send({ error: 'internal error' });
});

// says in the log when the server stood still (slow disk, long database work), so a lost connection can be explained afterwards
let tickAt = Date.now();
setInterval(() => { const late = Date.now() - tickAt - 1000; if (late > 3000) console.log(JSON.stringify({ t: new Date().toISOString(), event: 'server_stalled', ms: late })); tickAt = Date.now(); }, 1000).unref();

// ---- global request limiter (per IP, per minute); stricter for unauthenticated endpoints ----
const buckets = new Map();
app.addHook('onRequest', (req, reply, done) => {
  const url = req.url;
  const heavyAuth = url.startsWith('/api/auth/') || url.startsWith('/api/companion/redeem') || url.startsWith('/api/alexa') || url.startsWith('/api/import/spotify/callback') || url.startsWith('/api/import/tidal/callback');
  const media = url.startsWith('/api/stream/') || url.startsWith('/api/cover/') || !url.startsWith('/api/');
  const limit = heavyAuth ? 40 : media ? 1500 : 400;
  const key = `${req.ip}|${heavyAuth ? 'a' : media ? 'm' : 'x'}|${Math.floor(Date.now() / 60000)}`;
  const n = (buckets.get(key) || 0) + 1;
  buckets.set(key, n);
  if (n > limit) { reply.code(429).header('Retry-After', '30').send({ error: 'too many requests' }); return; }
  done();
});
setInterval(() => { const m = Math.floor(Date.now() / 60000); for (const k of buckets.keys()) if (+k.split('|')[2] < m - 1) buckets.delete(k); }, 60000).unref();

// ---- security headers: no sniffing, no framing, tight CSP for the PWA ----
app.addHook('onSend', async (req, reply, payload) => {
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('Cross-Origin-Opener-Policy', 'same-origin');
  reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  // the PWA only loads its own scripts; images may come from https (artist pictures), audio from itself or decrypted offline blobs
  reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
  if (req.protocol === 'https') reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  // only the default: routes for pictures set their own lifetime (overwriting it made every cover load again while scrolling)
  if (req.url.startsWith('/api/') && !reply.getHeader('cache-control')) reply.header('Cache-Control', 'no-store');
  // JSON answers (home, lists) are big and repetitive: gzip them when the browser accepts it
  if (typeof payload === 'string' && payload.length > 1500 && req.url.startsWith('/api/') && /\bgzip\b/.test(req.headers['accept-encoding'] || '') && String(reply.getHeader('content-type') || '').includes('json')) {
    reply.header('Content-Encoding', 'gzip').header('Vary', 'Accept-Encoding').removeHeader('content-length');
    return await gzipAsync(payload, { level: 3 });
  }
  return payload;
});
// slow answers show up in the log (which route, how long): the first place to look when the app feels sluggish
app.addHook('onResponse', (req, reply, done) => {
  const ms = reply.elapsedTime;
  if (ms > 1500 && !req.url.startsWith('/api/stream/')) console.warn(JSON.stringify({ event: 'slow_request', ms: Math.round(ms), url: req.url.split('?')[0], status: reply.statusCode }));
  done();
});

await app.register(multipart, { limits: { fileSize: 1024 ** 3, files: 200 } });
const AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.ogg', '.opus', '.wav', '.aac', '.wma']);
const nowPlaying = new Map(); // userId -> last state
const listeners = new Map(); // userId -> Set of SSE responses

// keep the raw JSON body: Alexa request signatures are computed over the exact bytes
app.removeContentTypeParser('application/json');
app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
  req.rawBody = body;
  try { done(null, body ? JSON.parse(body) : {}); } catch (e) { e.statusCode = 400; done(e); }
});

// ---- tiny login rate limit ----
const fails = new Map();
const tooMany = (ip) => (fails.get(ip)?.filter((t) => Date.now() - t < 15 * 60e3).length || 0) >= 8;
const noteFail = (ip) => fails.set(ip, [...(fails.get(ip) || []).filter((t) => Date.now() - t < 15 * 60e3), Date.now()]);

// ---- SQL helpers ----
const TRACK_SQL = `SELECT t.id, t.title, t.track_no, t.disc_no, t.duration, t.genre, t.year, COALESCE(t.rg_calc, t.rg_gain) AS rg_gain, t.format, t.bitrate, t.size, t.sample_rate, t.bit_depth, t.lossless,
  t.album_id, al.title AS album, t.artist_id, COALESCE(t.credit, ar.name) AS artist, CASE WHEN t.ai=1 OR ar.ai=1 THEN 1 ELSE 0 END AS ai, t.ai_reason,
  0 AS liked
  FROM tracks t JOIN albums al ON al.id=t.album_id JOIN artists ar ON ar.id=t.artist_id`;
const ALBUM_SQL = `SELECT al.id, al.title, al.year, al.released, al.artist_id, ar.name AS artist, al.cover IS NOT NULL AS has_cover,
  (SELECT COUNT(*) FROM tracks tt WHERE tt.album_id=al.id) AS track_count
  FROM albums al JOIN artists ar ON ar.id=al.artist_id`;
// liked flags come from one set per call (a per-row EXISTS over all of a user's likes was quadratic: 11 s for a big "My music")
const likedSet = (u) => new Set(db.prepare('SELECT COALESCE(l.track_id, w.track_id) FROM likes l LEFT JOIN wanted w ON w.id=l.wanted_id WHERE l.user_id=?').pluck().all(u));
const tracks = (where = '', params = {}, tail = '') => {
  const rows = db.prepare(`${TRACK_SQL} ${where} ${tail}`).all(params);
  const liked = params.u != null && rows.length ? likedSet(params.u) : null;
  return rows.map((t) => ({ ...t, liked: !!liked?.has(t.id), ai: !!t.ai }));
};
const albums = (where = '', params = {}, tail = '') =>
  db.prepare(`${ALBUM_SQL} ${where} ${tail}`).all(params).map((a) => ({ ...a, has_cover: !!a.has_cover }));

// rows from likes / playlist_tracks joined with wanted -> real tracks, or greyed-out placeholders for songs we don't have yet
function entriesToTracks(rows, uid, queue = new Map(), albumsIdx = new Map()) {
  const ids = [...new Set(rows.map((r) => r.tid).filter(Boolean))];
  const map = new Map(ids.length ? tracks(`WHERE t.id IN (${ids.map(Number).join(',')})`, { u: uid }).map((t) => [t.id, t]) : []);
  const out = [];
  for (const r of rows) {
    if (r.tid) { const t = map.get(r.tid); if (t) out.push({ ...t, entry: r.entry, ...(r.grp ? { grp: r.grp } : {}) }); }
    else if (r.wid) {
      out.push({ id: `w${r.wid}`, entry: r.entry, ...(r.grp ? { grp: r.grp } : {}), wanted_id: r.wid, missing: true, status: r.ws, note: r.wn, title: r.wt, artist: r.wa,
        album: r.wal || '', album_id: null, artist_id: null, duration: r.wd || 0, liked: false,
        ...(queue.get(`${norm(r.wa)}|${norm(r.wal || '')}`) ? { status: 'downloading', progress: queue.get(`${norm(r.wa)}|${norm(r.wal || '')}`).progress }
          : (() => { const a = albumsIdx.get(`${norm(r.wa)}|${norm(r.wal || '')}`); return a && a.monitored && a.searched && !a.files ? { status: 'nosource' } : {}; })()) });
    }
  }
  return out;
}
const W_COLS = 'w.id AS wid, w.title AS wt, w.artist AS wa, w.album AS wal, w.duration AS wd, w.status AS ws, w.note AS wn';

// ---- public auth routes ----
const BUILD_ID = (() => { try { return String(fs.statSync(path.join(WEB_DIR, 'index.html')).mtimeMs); } catch { return 'dev'; } })();
app.get('/api/health', async () => ({ ok: true, build: BUILD_ID }));
app.get('/api/auth/status', async () => ({ needsSetup: db.prepare('SELECT COUNT(*) c FROM users').get().c === 0, mailReady: mailReady() }));

app.post('/api/auth/setup', async (req, reply) => {
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c > 0) return reply.code(403).send({ error: 'already set up' });
  const { name, password, device } = req.body || {};
  if (!name || !password || password.length < 10 || String(name).length > 40) return reply.code(400).send({ error: 'name + password (min 10) required' });
  const { salt, hash } = hashPw(password);
  const id = db.prepare('INSERT INTO users(name,salt,hash,role,created) VALUES(?,?,?,?,?)').run(name.trim(), salt, hash, 'admin', Date.now()).lastInsertRowid;
  audit('setup_admin', req, { user: name });
  return { token: createSession(id, device), user: { id, name, role: 'admin' } };
});

const DUMMY = hashPw('dummy-password-for-timing');
const userFails = new Map(); // username -> timestamps
app.post('/api/auth/login', async (req, reply) => {
  const { name, password, device } = req.body || {};
  const uname = String(name || '').trim().slice(0, 40);
  const ukey = uname.toLowerCase() + '|' + req.ip; // per name AND address: strangers cannot lock the real owner out of his own account
  const recentUser = (userFails.get(ukey) || []).filter((t) => Date.now() - t < 15 * 60e3);
  if (tooMany(req.ip) || recentUser.length >= 20) { audit('login_blocked', req, { user: uname }); return reply.code(429).send({ error: 'too many attempts' }); }
  const u = db.prepare('SELECT * FROM users WHERE name=? COLLATE NOCASE').get(uname);
  // same work whether or not the user exists, so response time does not reveal valid usernames
  const ok = u ? checkPw(String(password || '').slice(0, 200), u.salt, u.hash) : (checkPw(String(password || '').slice(0, 200), DUMMY.salt, DUMMY.hash), false);
  if (!ok) { noteFail(req.ip); userFails.set(ukey, [...recentUser, Date.now()]); if (userFails.size > 5000) userFails.clear(); audit('login_failed', req, { user: uname }); return reply.code(401).send({ error: 'invalid credentials' }); }
  audit('login', req, { user: u.name });
  return { token: createSession(u.id, device), user: { id: u.id, name: u.name, role: u.role, mustChange: !!u.must_change } };
});

// ---- Quick Connect (like Jellyfin): a new device shows a 6-digit code, an already signed-in device approves it ----
const quick = new Map(); // secret -> { code, exp, device, token, userId, name, role }
const quickFails = new Map(); // userId -> [timestamps]
const purgeQuick = () => { for (const [k, v] of quick) if (v.exp < Date.now()) quick.delete(k); };

app.post('/api/auth/quick/start', async (req, reply) => {
  purgeQuick();
  if ([...quick.values()].length > 200) return reply.code(429).send({ error: 'busy' });
  let code;
  do { code = String(crypto.randomInt(0, 1e6)).padStart(6, '0'); } while ([...quick.values()].some((v) => v.code === code && !v.token));
  const secret = crypto.randomBytes(24).toString('base64url');
  const device = String(req.body?.device || '').slice(0, 60);
  quick.set(secret, { code, exp: Date.now() + 5 * 60e3, device, token: null });
  return { code, secret, expiresIn: 300 };
});

app.get('/api/auth/quick/status', async (req) => {
  const v = quick.get(String(req.query.secret || ''));
  if (!v || v.exp < Date.now()) return { status: 'expired' };
  if (!v.token) return { status: 'pending' };
  quick.delete(req.query.secret); // token is handed out exactly once
  return { status: 'authorized', token: v.token, user: v.user };
});

// ---- media routes (auth via short-lived media key, so <audio>/<img> work) ----
const MIME = { '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav', '.aac': 'audio/aac', '.wma': 'audio/x-ms-wma', '.mp4': 'video/mp4' };

function streamFile(req, reply, file) {
  const st = fs.statSync(file);
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;
  reply.header('Accept-Ranges', 'bytes').header('Content-Type', type).header('Cache-Control', 'private, no-store');
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m[1] ? +m[1] : 0;
    let end = m[2] ? +m[2] : st.size - 1;
    if (!m[1] && m[2]) { start = Math.max(0, st.size - +m[2]); end = st.size - 1; }
    if (start >= st.size || end >= st.size || start > end) return reply.code(416).header('Content-Range', `bytes */${st.size}`).send();
    return reply.code(206).header('Content-Range', `bytes ${start}-${end}/${st.size}`).header('Content-Length', end - start + 1)
      .send(fs.createReadStream(file, { start, end }));
  }
  return reply.header('Content-Length', st.size).send(fs.createReadStream(file));
}

let transcodes = 0;
podcastMedia(app);
app.get('/api/stream/:id', async (req, reply) => {
  const s = verifyMediaKey(req.query.k) || verifyScopedKey(req.query.k, 's', req.params.id);
  if (!s) return reply.code(401).send({ error: 'unauthorized' });
  const t = db.prepare('SELECT path FROM tracks WHERE id=?').get(+req.params.id);
  if (!t || !fs.existsSync(t.path)) return reply.code(404).send({ error: 'not found' });
  const br = { low: 96, mid: 160, high: 256, alexa: 192 }[req.query.q];
  if (br) {
    if (transcodes >= 3) return reply.code(429).header('Retry-After', '5').send({ error: 'busy' }); // a Pi has 4 cores: never more than 3 ffmpeg at once
    transcodes++;
    // optional on-the-fly mp3 transcode (needs ffmpeg) to save mobile data / for Alexa; no range support
    const ss = +req.query.ss > 0 ? ['-ss', String(+req.query.ss)] : [];
    const ff = spawn('ffmpeg', ['-v', 'error', ...ss, '-i', t.path, '-vn', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', `${br}k`, '-f', 'mp3', '-']);
    let freed = false;
    const free = () => { if (!freed) { freed = true; transcodes--; } };
    ff.on('error', free); ff.on('close', free);
    reply.raw.on('close', () => ff.kill('SIGKILL'));
    return reply.header('Content-Type', 'audio/mpeg').header('Cache-Control', 'private, no-store').send(ff.stdout);
  }
  return streamFile(req, reply, t.path);
});

// music video of a song (already a browser-playable mp4, made by videos.js); same media-key protection and no download header
app.get('/api/video/:id', async (req, reply) => {
  if (!verifyMediaKey(req.query.k)) return reply.code(401).send({ error: 'unauthorized' });
  const f = videoPath(+req.params.id);
  if (!f || !fs.existsSync(f)) return reply.code(404).send({ error: 'not found' });
  return streamFile(req, reply, f);
});

app.get('/api/cover/:id', async (req, reply) => {
  if (!verifyMediaKey(req.query.k) && !verifyScopedKey(req.query.k, 'c', req.params.id)) return reply.code(401).send();
  const a = db.prepare('SELECT cover FROM albums WHERE id=?').get(+req.params.id);
  if (!a?.cover || !fs.existsSync(a.cover)) return reply.code(404).send();
  const want = +req.query.s;
  if (want === 192 || want === 400) {
    // small versions for lists and cards: a 56 px thumbnail must not pull the full-size file over the tunnel
    // a busy thumbnail queue (a page with dozens of new covers) would make the first visit wait for ffmpeg: small originals go out at once
    // while the thumbnail is made in the background for the next visit
    if (thumbWait.length >= 6 && !thumbReady(a.cover, +req.params.id, want)) {
      let size = Infinity; try { size = fs.statSync(a.cover).size; } catch { /* gone */ }
      thumbOf(a.cover, +req.params.id, want).catch(() => {});
      if (size <= 600 * 1024) {
        const e = path.extname(a.cover).toLowerCase();
        return reply.header('Content-Type', e === '.png' ? 'image/png' : e === '.webp' ? 'image/webp' : 'image/jpeg').header('Cache-Control', 'private, max-age=120').send(fs.createReadStream(a.cover));
      }
    }
    const th = await thumbOf(a.cover, +req.params.id, want);
    if (th) return reply.header('Content-Type', 'image/jpeg').header('Cache-Control', 'private, max-age=604800').send(fs.createReadStream(th));
  }
  const ext = path.extname(a.cover).toLowerCase();
  return reply.header('Content-Type', ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg')
    .header('Cache-Control', 'private, max-age=86400').send(fs.createReadStream(a.cover));
});
const THUMB_DIR = path.join(DATA_DIR, 'thumbs');
fs.mkdirSync(THUMB_DIR, { recursive: true });
const thumbJobs = new Map(); let thumbRunning = 0; const thumbWait = [];
function thumbReady(src, id, size, kind = 'c') {
  try { return fs.existsSync(path.join(THUMB_DIR, `${kind}${id}-${size}-${Math.round(fs.statSync(src).mtimeMs)}.jpg`)); } catch { return false; }
}
async function thumbOf(src, id, size, kind = 'c') {
  let mt = 0; try { mt = Math.round(fs.statSync(src).mtimeMs); } catch { return null; }
  const out = path.join(THUMB_DIR, `${kind}${id}-${size}-${mt}.jpg`);
  if (fs.existsSync(out)) return out;
  if (thumbJobs.has(out)) return thumbJobs.get(out);
  const job = (async () => {
    while (thumbRunning >= 2) await new Promise((r) => thumbWait.push(r)); // two ffmpeg at a time, the Pi is small
    thumbRunning++;
    try {
      const tmp = `${out}.${process.pid}.tmp.jpg`;
      await new Promise((ok, no) => execFile('ffmpeg', ['-v', 'error', '-y', '-i', src, '-vf', `scale=${size}:${size}:force_original_aspect_ratio=increase,crop=${size}:${size}`, '-frames:v', '1', '-q:v', '5', tmp], { timeout: 20000 }, (e) => (e ? no(e) : ok())));
      fs.renameSync(tmp, out);
      return out;
    } catch { return null; } finally { thumbRunning--; thumbWait.shift()?.(); thumbJobs.delete(out); }
  })();
  thumbJobs.set(out, job);
  return job;
}

// own picture of a playlist (same media-key auth as covers, and it has to be the owner's)
app.get('/api/playlist-image/:id', async (req, reply) => {
  const sess = verifyMediaKey(req.query.k);
  if (!sess) return reply.code(401).send();
  const p = db.prepare('SELECT image, user_id FROM playlists WHERE id=?').get(+req.params.id);
  if (!p?.image || p.user_id !== sess.user_id || !fs.existsSync(p.image)) return reply.code(404).send();
  const head = Buffer.alloc(12); const fd = fs.openSync(p.image, 'r'); fs.readSync(fd, head, 0, 12, 0); fs.closeSync(fd);
  const type = head[0] === 0x89 && head[1] === 0x50 ? 'image/png' : head.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : 'image/jpeg';
  return reply.header('Content-Type', type).header('Cache-Control', 'private, max-age=3600').send(fs.createReadStream(p.image));
});

// profile picture (visible for everybody who is signed in; same media-key auth as covers)
app.get('/api/avatar/:id', async (req, reply) => {
  if (!verifyMediaKey(req.query.k)) return reply.code(401).send();
  const u = db.prepare('SELECT avatar FROM users WHERE id=?').get(+req.params.id);
  if (!u?.avatar || !fs.existsSync(u.avatar)) return reply.code(404).send();
  return reply.header('Content-Type', 'image/jpeg').header('Cache-Control', 'private, max-age=86400').send(fs.createReadStream(u.avatar));
});

app.get('/api/artist-image/:id', async (req, reply) => {
  if (!verifyMediaKey(req.query.k)) return reply.code(401).send();
  const a = db.prepare('SELECT image FROM artists WHERE id=?').get(+req.params.id);
  if (!a?.image || !fs.existsSync(a.image)) return reply.code(404).send();
  const want = +req.query.s;
  if (want === 192 || want === 400) {
    const th = await thumbOf(a.image, +req.params.id, want, 'a');
    if (th) return reply.header('Content-Type', 'image/jpeg').header('Cache-Control', 'private, max-age=604800').send(fs.createReadStream(th));
  }
  return reply.header('Content-Type', 'image/jpeg').header('Cache-Control', 'private, max-age=86400').send(fs.createReadStream(a.image));
});

// pre-make the small covers while the Pi is cool, so the first visit is not the slow one
async function warmThumbs() {
  const temp = () => { try { return +fs.readFileSync('/sys/class/thermal/thermal_zone0/temp', 'utf8'); } catch { return 0; } };
  // liked songs' albums first; list size first (that is what scrolls), the card size afterwards
  const rows = db.prepare(`SELECT id, cover FROM albums WHERE cover IS NOT NULL
    ORDER BY id IN (SELECT t.album_id FROM likes l JOIN tracks t ON t.id=l.track_id) DESC, id DESC`).all();
  for (const size of [192, 400]) {
    for (const r of rows) {
      if (thumbReady(r.cover, r.id, size) || !fs.existsSync(r.cover)) continue;
      // a hot Pi (above 80 °C) still gets the list size, but only one every few seconds; waiting for it to cool meant never
      while (size === 400 && temp() > 80000) await new Promise((ok) => setTimeout(ok, 30000));
      await thumbOf(r.cover, r.id, size);
      await new Promise((ok) => setTimeout(ok, temp() > 80000 ? 4000 : 250));
    }
  }
  console.log(JSON.stringify({ event: 'thumbs_warm_done', albums: rows.length }));
}
setTimeout(() => warmThumbs().catch((e) => console.warn('thumbs', e.message)), 4 * 60e3).unref();

// ---- Spotify OAuth redirect target (browser redirect carries no bearer token; the state ties it to the user) ----
app.get('/api/import/spotify/callback', async (req, reply) => {
  try {
    if (req.query.error) throw new Error(req.query.error);
    const id = await spotifyCallback(req.query.state, req.query.code);
    return reply.redirect(`/import?import=${id}`);
  } catch (e) {
    return reply.redirect(`/import?importError=${encodeURIComponent(String(e.message || 'failed').replace(/[^\w .,:'-]/g, '').slice(0, 80))}`);
  }
});

publicAccountRoutes(app, audit);

// ---- Alexa skill endpoint (verified with Amazon's request signature) ----
app.post('/api/alexa', async (req, reply) => {
  const res = await handleAlexa(req, reply);
  if (reply.sent) return reply; // request was rejected and answered already
  return reply.type('application/json').send(res);
});

// ---- Discord companion (desktop helper): one-time pairing code -> restricted token that can only read the listening status ----
const companionCodes = new Map(); // code -> { userId, exp }
// the helper updates itself from its tray menu: version + installer, no login (the program holds nothing secret)
const COMPANION_VERSION = 8;
app.get('/api/companion/latest', async () => ({ version: COMPANION_VERSION }));
app.get('/api/companion/update/AuralisCompanion.exe', async (req, reply) => {
  const f = path.join(DATA_DIR, 'downloads', 'AuralisCompanion.exe');
  if (!fs.existsSync(f)) return reply.code(404).send({ error: 'not available' });
  return reply.header('Content-Type', 'application/octet-stream').header('Cache-Control', 'no-cache').header('Content-Length', fs.statSync(f).size).send(fs.createReadStream(f));
});
app.get('/api/companion/download', async (req, reply) => {
  if (!verifyMediaKey(req.query.k)) return reply.code(401).send({ error: 'unauthorized' });
  const f = path.join(DATA_DIR, 'downloads', 'AuralisCompanion.exe');
  if (!fs.existsSync(f)) return reply.code(404).send({ error: 'not available' });
  return reply.header('Content-Type', 'application/octet-stream').header('Content-Disposition', 'attachment; filename="AuralisCompanion.exe"').header('Content-Length', fs.statSync(f).size).send(fs.createReadStream(f));
});

app.get('/api/desktop/download', async (req, reply) => {
  if (!verifyMediaKey(req.query.k)) return reply.code(401).send({ error: 'unauthorized' });
  const f = path.join(DATA_DIR, 'downloads', 'AuralisDesktop-Setup.exe');
  if (!fs.existsSync(f)) return reply.code(404).send({ error: 'not available' });
  return reply.header('Content-Type', 'application/octet-stream').header('Content-Disposition', 'attachment; filename="AuralisDesktop-Setup.exe"').header('Content-Length', fs.statSync(f).size).send(fs.createReadStream(f));
});

// public on purpose: a friend without an account has to be able to install the app before signing in (the app itself needs a login)
app.get('/api/android/download', async (req, reply) => {
  const f = path.join(DATA_DIR, 'downloads', 'Auralis.apk');
  if (!fs.existsSync(f)) return reply.code(404).send({ error: 'not available' });
  return reply.header('Content-Type', 'application/vnd.android.package-archive').header('Content-Disposition', 'attachment; filename="Auralis.apk"').header('Content-Length', fs.statSync(f).size).send(fs.createReadStream(f));
});

// 30 s sample of a song we do not have yet (Spotify's public preview), passed through so the page's media-src stays 'self'
app.get('/api/spotify/sample', async (req, reply) => {
  if (!verifyMediaKey(req.query.k)) return reply.code(401).send({ error: 'unauthorized' });
  const id = String(req.query.s || '');
  if (!/^[a-f0-9]{30,64}$/.test(id)) return reply.code(400).send({ error: 'bad id' });
  try {
    const r = await fetch(`https://p.scdn.co/mp3-preview/${id}`, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) return reply.code(404).send({ error: 'no sample' });
    const buf = Buffer.from(await r.arrayBuffer());
    return reply.header('Content-Type', 'audio/mpeg').header('Cache-Control', 'private, max-age=86400').header('Content-Length', buf.length).send(buf);
  } catch { return reply.code(502).send({ error: 'sample unavailable' }); }
});

// every open page asks for this; when it changes (a deploy) the page reloads itself
app.get('/api/version', async (req, reply) => reply.header('Cache-Control', 'no-store').send({ build: BUILD_ID }));

// updates of the desktop app (electron-updater, generic provider): latest.yml + installer, nothing else
app.get('/api/desktop/update/:file', async (req, reply) => {
  const name = String(req.params.file || '');
  if (!/^(latest\.yml|AuralisDesktop-Setup\.exe(\.blockmap)?)$/.test(name)) return reply.code(404).send({ error: 'not found' });
  const f = path.join(DATA_DIR, 'downloads', 'update', name);
  if (!fs.existsSync(f)) return reply.code(404).send({ error: 'not found' });
  return reply.header('Content-Type', name.endsWith('.yml') ? 'text/yaml' : 'application/octet-stream').header('Cache-Control', 'no-cache').header('Content-Length', fs.statSync(f).size).send(fs.createReadStream(f));
});

app.post('/api/companion/redeem', async (req, reply) => {
  const code = String(req.body?.code || '').toUpperCase();
  const c = companionCodes.get(code);
  companionCodes.delete(code); // one try per code
  if (!c || c.exp < Date.now()) return reply.code(404).send({ error: 'invalid or expired code' });
  const device = String(req.body?.device || 'companion').slice(0, 60);
  audit('companion_paired', req, { userId: c.userId, device });
  return { token: createSession(c.userId, 'companion: ' + device, 'companion'), discordClientId: getSetting('discord_client_id', process.env.DISCORD_CLIENT_ID || '') };
});

app.get('/api/import/tidal/callback', async (req, reply) => {
  try {
    if (req.query.error) throw new Error(req.query.error);
    const id = await tidalCallback(req.query.state, req.query.code);
    return reply.redirect(`/import?import=${id}`);
  } catch (e) {
    return reply.redirect(`/import?importError=${encodeURIComponent(String(e.message || 'failed').replace(/[^\w .,:'-]/g, '').slice(0, 80))}`);
  }
});

// ---- Lidarr webhook (set LIDARR_HOOK_TOKEN; Lidarr: Settings > Connect > Webhook, URL .../api/hooks/lidarr?token=...) ----
app.post('/api/hooks/lidarr', async (req, reply) => {
  const a = Buffer.from(String(req.query.token || ''));
  const b = Buffer.from(HOOK_TOKEN);
  if (!HOOK_TOKEN || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return reply.code(401).send();
  // nothing to do: the file watcher sees what Lidarr imports
  return { ok: true };
});

// ---- authenticated API ----
await app.register(async (api) => {
  api.addHook('onRequest', authHook);
  accountRoutes(api, { adminOnly, audit });
  mashupRoutes(api);
  youtubeRoutes(api);
  podcastRoutes(api);
  releaseRoutes(api);
  studioRoutes(api, { removeTracks, audit });
  hoerbuchRoutes(api);
  statsRoutes(api, { adminOnly, nowPlaying });
  connectRoutes(api);
  jamRoutes(api);
  echoRoutes(api, { adminOnly });
  shareRoutes(api);
  sampleRoutes(app, api);
  monthlyRoutes(api, { adminOnly });
  chartsRoutes(api, { adminOnly });
  feedbackRoutes(api, { adminOnly });
  loudnessRoutes(api);

  api.post('/me/avatar', async (req, reply) => {
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.data || ''));
    if (!m) return reply.code(400).send({ error: 'send a JPEG' });
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length > 700 * 1024 || buf[0] !== 0xff || buf[1] !== 0xd8) return reply.code(400).send({ error: 'invalid or too large image' });
    fs.mkdirSync(path.join(DATA_DIR, 'avatars'), { recursive: true });
    const file = path.join(DATA_DIR, 'avatars', `${req.user.id}.img`);
    fs.writeFileSync(file, buf);
    const ts = Date.now();
    db.prepare('UPDATE users SET avatar=?, avatar_ts=? WHERE id=?').run(file, ts, req.user.id);
    return { ok: true, avatar: ts };
  });
  api.delete('/me/avatar', async (req) => {
    const u = db.prepare('SELECT avatar FROM users WHERE id=?').get(req.user.id);
    if (u?.avatar) { try { fs.rmSync(u.avatar, { force: true }); } catch { /* gone */ } }
    db.prepare('UPDATE users SET avatar=NULL, avatar_ts=NULL WHERE id=?').run(req.user.id);
    return { ok: true };
  });
  api.get('/me', async (req) => ({ id: req.user.id, avatar: db.prepare('SELECT avatar_ts FROM users WHERE id=? AND avatar IS NOT NULL').get(req.user.id)?.avatar_ts || null, name: req.user.name, role: req.user.role, mustChange: !!db.prepare('SELECT must_change FROM users WHERE id=?').get(req.user.id)?.must_change, aiMode: db.prepare('SELECT ai_mode FROM users WHERE id=?').get(req.user.id)?.ai_mode || 'mark' }));
  api.post('/auth/logout', async (req) => { db.prepare('DELETE FROM sessions WHERE id=?').run(req.user.session); return { ok: true }; });
  api.get('/media-key', async (req) => ({ key: mediaKey(req.user.session) }));
  api.post('/auth/quick/authorize', async (req, reply) => {
    const recent = (quickFails.get(req.user.id) || []).filter((t) => Date.now() - t < 5 * 60e3);
    if (recent.length >= 5) return reply.code(429).send({ error: 'too many attempts' });
    const code = String(req.body?.code || '').replace(/\s/g, '');
    const entry = [...quick.values()].find((v) => v.code === code && !v.token && v.exp > Date.now());
    if (!entry) { quickFails.set(req.user.id, [...recent, Date.now()]); return reply.code(404).send({ error: 'invalid or expired code' }); }
    entry.token = createSession(req.user.id, entry.device || 'quick-connect');
    entry.user = { id: req.user.id, name: req.user.name, role: req.user.role };
    return { ok: true, device: entry.device };
  });

  // users (admin)
  api.get('/users', { preHandler: adminOnly }, async () => db.prepare('SELECT id,name,role,created, email IS NOT NULL AS has_email, email_verified FROM users').all().map((u) => ({ ...u, has_email: !!u.has_email, email_verified: !!u.email_verified })));
  api.post('/users', { preHandler: adminOnly }, async (req, reply) => {
    const { name, password, role } = req.body || {};
    if (!name || !password || password.length < 10 || String(name).length > 40) return reply.code(400).send({ error: 'name + password (min 10) required' });
    const { salt, hash } = hashPw(password);
    audit('user_created', req, { by: req.user.name, user: name });
    try {
      const id = db.prepare('INSERT INTO users(name,salt,hash,role,created) VALUES(?,?,?,?,?)').run(name.trim(), salt, hash, role === 'admin' ? 'admin' : 'user', Date.now()).lastInsertRowid;
      return { id };
    } catch { return reply.code(409).send({ error: 'exists' }); }
  });
  api.delete('/users/:id', { preHandler: adminOnly }, async (req, reply) => {
    if (+req.params.id === req.user.id) return reply.code(400).send({ error: 'cannot delete self' });
    audit('user_deleted', req, { by: req.user.name, id: +req.params.id });
    db.prepare('DELETE FROM users WHERE id=?').run(+req.params.id);
    return { ok: true };
  });

  // library
  api.get('/library/status', async (req) => ({
    ...scanState, ...(req.user.role === 'admin' ? { musicDir: MUSIC_DIR } : {}),
    tracks: db.prepare('SELECT COUNT(*) c FROM tracks').get().c,
    albums: db.prepare('SELECT COUNT(*) c FROM albums').get().c,
    artists: db.prepare('SELECT COUNT(*) c FROM artists').get().c,
  }));
  // admin: look again for every greyed-out song (all users) with a looser match, tell the people whose song just arrived
  api.post('/library/recheck-wanted', { preHandler: adminOnly }, async () => {
    const r = recheckWanted();
    const arrived = [...r.strict, ...r.loose];
    if (arrived.length) notifyArrived(arrived);
    return { found: arrived.length, looser: r.loose.length, stillOpen: r.stillOpen };
  });
  api.post('/library/scan', { preHandler: adminOnly }, async () => { scanLibrary({ force: true }).catch(() => {}); return { ok: true }; });

  // list answers that only change when the library changes: served from memory for 30 s, refreshed in the background after that
  const swrCache = new Map();
  const swr = (key, ttl, fn) => {
    const c = swrCache.get(key);
    if (c && Date.now() - c.at < ttl) return c.data;
    if (c) { if (!c.busy) { c.busy = true; setImmediate(() => { try { swrCache.set(key, { at: Date.now(), data: fn() }); } catch { c.busy = false; } }); } return c.data; }
    const data = fn(); swrCache.set(key, { at: Date.now(), data }); return data;
  };
  api.get('/albums', async (req) => swr(`albums|${req.url}`, 30e3, () => {
    const sort = { recent: 'al.added DESC', title: 'al.title COLLATE NOCASE', artist: 'ar.name COLLATE NOCASE, al.year', year: 'al.year DESC' }[req.query.sort] || 'al.added DESC';
    return albums('', {}, `ORDER BY ${sort} LIMIT ${Math.max(1, Math.min(+req.query.limit || 60, 500))} OFFSET ${Math.max(0, +req.query.offset || 0)}`);
  }));
  api.get('/albums/saved', async (req) => {
    const ids = db.prepare('SELECT album_id FROM saved_albums WHERE user_id=? ORDER BY ts DESC').pluck().all(req.user.id);
    const byId = new Map(albums('WHERE al.id IN (SELECT value FROM json_each(@ids))', { ids: JSON.stringify(ids) }).map((a) => [a.id, a]));
    return ids.map((id) => byId.get(id)).filter(Boolean); // the last saved first
  });
  api.put('/albums/:id/save', async (req, reply) => {
    if (!db.prepare('SELECT 1 FROM albums WHERE id=?').get(+req.params.id)) return reply.code(404).send({ error: 'not found' });
    db.prepare('INSERT OR IGNORE INTO saved_albums(user_id,album_id,ts) VALUES(?,?,?)').run(req.user.id, +req.params.id, Date.now());
    return { saved: true };
  });
  api.delete('/albums/:id/save', async (req) => { db.prepare('DELETE FROM saved_albums WHERE user_id=? AND album_id=?').run(req.user.id, +req.params.id); return { saved: false }; });
  api.get('/albums/:id', async (req, reply) => {
    const [album] = albums('WHERE al.id=@id', { id: +req.params.id });
    if (!album) return reply.code(404).send({ error: 'not found' });
    const saved = !!db.prepare('SELECT 1 FROM saved_albums WHERE user_id=? AND album_id=?').get(req.user.id, album.id);
    return { ...album, saved, tracks: tracks('WHERE t.album_id=@id', { id: album.id, u: req.user.id }, 'ORDER BY t.disc_no, t.track_no, t.title') };
  });
  // an album we only hold part of (e.g. "Teil 01" of an audio play): how many songs it really has, so the page can ask for the rest
  api.get('/albums/:id/gaps', async (req) => {
    const al = db.prepare('SELECT al.id, al.title, ar.name artist, (SELECT COUNT(*) FROM tracks WHERE album_id=al.id) have FROM albums al JOIN artists ar ON ar.id=al.artist_id WHERE al.id=?').get(+req.params.id);
    if (!al || !lidarrConfigured) return null;
    const t = lidarrConfigured ? await albumTotal(al.artist, al.title).catch(() => null) : null;
    if (t && t.total > al.have) return { source: 'lidarr', foreignAlbumId: t.foreignAlbumId, have: al.have, total: t.total };
    const d = await deezerAlbumTotal(al.artist, al.title).catch(() => null);
    return d && d.total > al.have ? { source: 'deezer', deezerId: d.deezerId, have: al.have, total: d.total } : null;
  });
  // the missing songs go to the library service as wishes (it searches everywhere); Lidarr is asked too when it knows the album
  api.post('/albums/:id/request-rest', async (req, reply) => {
    const al = db.prepare('SELECT al.title, ar.name artist FROM albums al JOIN artists ar ON ar.id=al.artist_id WHERE al.id=?').get(+req.params.id);
    if (!al) return reply.code(404).send({ error: 'not found' });
    const b = req.body || {};
    let n = 0;
    if (b.foreignAlbumId && lidarrConfigured) await requestAlbumById(String(b.foreignAlbumId), req.user.id).catch(() => {});
    const d = b.deezerId ? { deezerId: +b.deezerId } : await deezerAlbumTotal(al.artist, al.title).catch(() => null);
    if (d) n = await wishAlbumFromDeezer(d.deezerId, req.user.id).catch(() => 0);
    return { ok: true, songs: n };
  });
  api.get('/artists', async (req) => swr(`artists|${req.user.id}`, 30e3, () => { const fol = new Set(db.prepare('SELECT key FROM follows WHERE user_id=?').all(req.user.id).map((f) => f.key)); return db.prepare(`SELECT ar.id, ar.name, ar.image IS NOT NULL AS has_image, COUNT(DISTINCT al.id) AS albums,
    (SELECT id FROM albums WHERE artist_id=ar.id AND cover IS NOT NULL LIMIT 1) AS cover_album
    FROM artists ar JOIN albums al ON al.artist_id=ar.id GROUP BY ar.id ORDER BY ar.name COLLATE NOCASE`).all().map((a) => ({ ...a, has_image: !!a.has_image, following: fol.has(norm(a.name)) })); }));
  api.get('/artists/:id', async (req, reply) => {
    const ar = db.prepare('SELECT id,name FROM artists WHERE id=?').get(+req.params.id);
    if (!ar) return reply.code(404).send({ error: 'not found' });
    const dz = await Promise.race([deezerArtist(ar.name), new Promise((r) => setTimeout(() => r(null), 5000))]).catch(() => null);
    const mine = tracks('WHERE t.artist_id=@id', { id: ar.id, u: req.user.id }, 'ORDER BY (SELECT COUNT(*) FROM plays p WHERE p.track_id=t.id) DESC, t.title');
    // "popular": what the world listens to most (Deezer) first, then what you play most
    const rank = new Map((dz?.top || []).map((t, i) => [titleKey(t), i]));
    const hits = mine.filter((x) => rank.has(titleKey(x.title))).sort((a, b) => rank.get(titleKey(a.title)) - rank.get(titleKey(b.title)));
    const seen = new Set();
    const top = [...hits, ...mine].filter((x) => { const k = titleKey(x.title); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 10);
    const have = new Map(db.prepare('SELECT id, name FROM artists').all().map((x) => [nameKey(x.name), x.id]));
    const similar = (dz?.related || []).filter((r) => nameKey(r.name) !== nameKey(ar.name)).slice(0, 12).map((r) => ({ name: r.name, picture: r.picture, id: have.get(nameKey(r.name)) || null }));
    const discography = albums('WHERE al.artist_id=@id', { id: ar.id }, 'ORDER BY al.year DESC');
    wantReleases(discography.map((x) => x.id));
    return {
      ...ar,
      albums: discography,
      verified: isVerifiedArtist(ar.name),
      youtube: !!db.prepare("SELECT 1 FROM tracks WHERE artist_id=? AND path LIKE '%/_youtube/%'").get(ar.id),
      top, popularSource: hits.length ? 'deezer' : 'plays', similar,
    };
  });
  api.get('/tracks', async (req) =>
    tracks('', { u: req.user.id }, `ORDER BY t.title COLLATE NOCASE LIMIT ${Math.max(1, Math.min(+req.query.limit || 100, 1000))} OFFSET ${Math.max(0, +req.query.offset || 0)}`));
  api.post('/tracks/delete', { preHandler: adminOnly }, async (req, reply) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger))].slice(0, 500);
    if (!ids.length) return reply.code(400).send({ error: 'no songs' });
    const res = removeTracks(ids);
    audit('delete_tracks', req, { by: req.user.name, removed: res.removed, kept: res.kept });
    return res;
  });

  // the player's remembered queue may be older than the library: fresh data for those songs
  api.post('/tracks/lookup', async (req) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger))].slice(0, 500);
    return ids.length ? tracks(`WHERE t.id IN (${ids.join(',')})`, { u: req.user.id }) : [];
  });

  api.get('/tracks/:id', async (req, reply) => {
    const [t] = tracks('WHERE t.id=@id', { id: +req.params.id, u: req.user.id });
    return t || reply.code(404).send({ error: 'not found' });
  });

  api.get('/search', async (req) => {
    const s = String(req.query.q || '').trim();
    if (!s) return { tracks: [], albums: [], artists: [], playlists: [] };
    const like = `%${s.replace(/[%_]/g, '')}%`;
    // every word has to appear somewhere, so "artist song title" finds the song even though no single column contains the whole text
    const words = s.replace(/[%_]/g, '').split(/[\s\-–]+/).filter(Boolean).slice(0, 10);
    const p = Object.fromEntries(words.map((w, i) => [`w${i}`, `%${w}%`]));
    const all = (cols) => (words.length ? words.map((_, i) => `(${cols.map((c) => `${c} LIKE @w${i}`).join(' OR ')})`).join(' AND ') : '0');
    return {
      tracks: tracks(`WHERE ${all(['t.title', 'ar.name', 'al.title'])}`, { ...p, u: req.user.id }, 'ORDER BY t.title LIMIT 30'),
      albums: albums(`WHERE ${all(['al.title', 'ar.name'])}`, p, 'LIMIT 20'),
      // own playlists first, then the public ones of others
      playlists: !words.length ? [] : db.prepare(`SELECT p.id, p.name, p.user_id, p.image IS NOT NULL AS has_image, u.name AS owner, (SELECT COUNT(*) FROM playlist_tracks WHERE playlist_id=p.id) AS count
        FROM playlists p JOIN users u ON u.id=p.user_id WHERE (p.user_id=@u OR p.public=1) AND ${all(['p.name'])} ORDER BY p.user_id=@u DESC, p.name COLLATE NOCASE LIMIT 20`)
        .all({ ...p, u: req.user.id }).map(({ user_id: uid, ...x }) => ({ ...x, mine: uid === req.user.id, has_image: uid === req.user.id && !!x.has_image, covers: coversOf(x.id, x.count) })),
      artists: db.prepare('SELECT id, name, image IS NOT NULL AS has_image, (SELECT id FROM albums WHERE artist_id=artists.id AND cover IS NOT NULL LIMIT 1) AS cover_album FROM artists WHERE name LIKE ? ORDER BY name LIMIT 15').all(like).map((a) => ({ ...a, has_image: !!a.has_image })),
    };
  });

  // ---- free "smart" features: plain SQL heuristics, no paid AI, tiny CPU cost ----
  // lyrics for the full player (local files first, LRCLIB as fallback)
  // ---- browse by genre: tags like "Techno, Hardstyle, Dance" or "Hip-Hop/Rap" count for every part, spelling differences are merged ----
  const genreParts = (g) => String(g || '').split(/[;,/\\]+/).map((x) => x.trim()).filter((x) => x.length > 1);
  const genreIndex = () => { // normalized name -> { name, raw: Set of tag values, n }
    const idx = new Map();
    for (const r of db.prepare("SELECT genre g, COUNT(*) n FROM tracks WHERE genre IS NOT NULL AND genre != '' GROUP BY genre").all()) {
      for (const part of genreParts(r.g)) {
        const k = part.toLowerCase().replace(/[^a-z0-9]+/g, '');
        if (!k) continue;
        const e = idx.get(k) || { name: part, raw: new Set(), n: 0, best: 0 };
        e.raw.add(r.g); e.n += r.n;
        if (r.n > e.best) { e.best = r.n; e.name = part; }
        idx.set(k, e);
      }
    }
    return idx;
  };
  api.get('/genres', async () => {
    const out = [];
    for (const e of genreIndex().values()) {
      if (e.n < 3) continue;
      const covers = db.prepare(`SELECT DISTINCT t.album_id id FROM tracks t JOIN albums al ON al.id=t.album_id WHERE t.genre IN (${[...e.raw].map(() => '?').join(',')}) AND al.cover IS NOT NULL ORDER BY t.id DESC LIMIT 4`).all(...e.raw).map((r) => r.id);
      out.push({ name: e.name, tracks: e.n, covers });
    }
    return out.sort((a, b) => b.tracks - a.tracks);
  });
  api.get('/genres/:name', async (req, reply) => {
    const e = genreIndex().get(String(req.params.name).toLowerCase().replace(/[^a-z0-9]+/g, ''));
    if (!e) return reply.code(404).send({ error: 'not found' });
    const raw = [...e.raw];
    const ph = raw.map((_, i) => `@g${i}`).join(',');
    const p = { u: req.user.id, ...Object.fromEntries(raw.map((g, i) => [`g${i}`, g])) };
    return {
      name: e.name, total: e.n,
      tracks: tracks(`WHERE t.genre IN (${ph})`, p, 'ORDER BY RANDOM() LIMIT 300'),
      albums: albums(`WHERE al.id IN (SELECT album_id FROM tracks WHERE genre IN (${ph}) GROUP BY album_id ORDER BY COUNT(*) DESC LIMIT 24)`, Object.fromEntries(raw.map((g, i) => [`g${i}`, g])), ''),
      artists: db.prepare(`SELECT ar.id, ar.name FROM artists ar JOIN tracks t ON t.artist_id=ar.id WHERE t.genre IN (${raw.map(() => '?').join(',')}) GROUP BY ar.id ORDER BY COUNT(*) DESC LIMIT 16`).all(...raw),
    };
  });
  api.get('/tracks/:id/video', async (req) => videoFor(+req.params.id));
  api.post('/tracks/:id/video/request', async (req, reply) => {
    const k = `vreq|${req.user.id}`, now = Date.now();
    const recent = (rate.get(k) || []).filter((x) => now - x < 60e3);
    if (recent.length >= 6) return reply.code(429).send({ error: 'zu viele Anfragen, kurz warten' });
    rate.set(k, [...recent, now]);
    try { return await requestVideo(+req.params.id); } catch (e) { return reply.code(502).send({ error: e.message }); }
  });
  api.get('/finder/stats', { preHandler: adminOnly }, async () => finderStats());
  // library service: comparison of all wishes with both collections + per-song progress
  api.get('/smartlib/status', { preHandler: adminOnly }, async () => {
    if (!smartlibConfigured) return { configured: false };
    return { configured: true, ...smartlibState, dashboard: statusCache.dashboard, dashboardAt: statusCache.dashboardAt, dashboardError: statusCache.dashboardError,
      releases: statusCache.releases, releasesAt: statusCache.releasesAt, releasesError: statusCache.releasesError };
  });
  api.get('/smartlib/songs', async (req) => {
    if (!smartlibConfigured) return { configured: false, list: [], counts: {} };
    try { return { configured: true, ...(await smartlibSongs(req.user.id, req.user.role === 'admin')) }; } catch (e) { return { configured: true, error: e.message, list: [], counts: {} }; }
  });
  api.post('/smartlib/check', { preHandler: adminOnly }, async () => { await syncSmartlib(); await smartlibCheck(); return { ok: true }; });
  api.get('/videos/stats', { preHandler: adminOnly }, async () => videoStats());
  // credits from the file's own tags (artists, composer, lyricist, producer, label ...); what the file does not say is left out
  api.get('/tracks/:id/credits', async (req, reply) => {
    const t = db.prepare('SELECT t.path, t.title, t.year, t.genre, t.isrc, ar.name artist, al.title album FROM tracks t JOIN artists ar ON ar.id=t.artist_id JOIN albums al ON al.id=t.album_id WHERE t.id=?').get(+req.params.id);
    if (!t) return reply.code(404).send({ error: 'not found' });
    const roles = [];
    const add = (role, v) => { const names = [...new Set([].concat(v || []).flatMap((x) => String(x).split(/\s*[;/]\s*/)).map((x) => x.trim()).filter(Boolean))]; if (names.length) roles.push({ role, names }); };
    try {
      const { parseFile } = await import('music-metadata');
      const c = (await parseFile(t.path, { duration: false, skipCovers: true })).common;
      add('artists', c.artists?.length ? c.artists : c.artist);
      add('albumartist', c.albumartist);
      add('composer', c.composer); add('lyricist', c.lyricist); add('producer', c.producer); add('remixer', c.remixer);
      add('mixer', c.mixer); add('engineer', c.engineer); add('conductor', c.conductor); add('label', c.label);
      add('copyright', c.copyright);
    } catch { /* file not readable: fall back to what the library knows */ }
    if (!roles.some((r) => r.role === 'artists')) add('artists', t.artist);
    return { title: t.title, album: t.album, year: t.year || null, genre: t.genre || null, isrc: t.isrc || null, roles };
  });
  api.get('/tracks/:id/lyrics', async (req) => getLyrics(+req.params.id, req.query.force === '1'));

  // ---- Spotify link -> what is it, do we have it, ask for it. Nothing is requested before the user has seen the song. ----
  const stateOf = (title, artist) => {
    const id = findTrack(title, artist);
    if (id) return { trackId: id };
    const w = wantedState(title, artist);
    return { trackId: null, requested: w ? w.status : null };
  };
  api.post('/spotify/preview', async (req, reply) => {
    const text = String(req.body?.text || '').slice(0, 2000);
    let p;
    try { p = await previewLink(text); } catch (e) { return reply.code(400).send({ error: e.message }); }
    if (p.kind === 'track') {
      const s = stateOf(p.title, p.artist);
      const [track] = s.trackId ? tracks('WHERE t.id=@id', { id: s.trackId, u: req.user.id }) : [];
      return { ...p, track: track || null, requested: s.requested ?? null };
    }
    const list = p.tracks.slice(0, 100).map((t) => ({ ...t, ...stateOf(t.title, t.artist) }));
    return { kind: p.kind, name: p.name, capped: p.capped, count: list.length,
      inLibrary: list.filter((t) => t.trackId).length,
      alreadyRequested: list.filter((t) => !t.trackId && t.requested).length,
      toRequest: list.filter((t) => !t.trackId && !t.requested).length,
      tracks: list.slice(0, 60) };
  });
  // ask for one song that is not in the library; if somebody asked before, it is only added to the asker's songs
  api.post('/spotify/request', async (req, reply) => {
    const title = String(req.body?.title || '').trim().slice(0, 300), artist = String(req.body?.artist || '').trim().slice(0, 300);
    if (!title || !artist) return reply.code(400).send({ error: 'title and artist required' });
    const id = findTrack(title, artist);
    if (id) return { trackId: id };
    const before = wantedState(title, artist);
    importCollection(req.user.id, { likes: [{ title, artist, album: String(req.body?.album || '').slice(0, 300) || undefined }] }, 'spotify');
    processWanted().catch(() => {});
    const now = wantedState(title, artist);
    return { requested: true, already: !!before, status: now?.status || 'pending' };
  });

  // ---- automatic playlist from a few seed songs: same artist / genre / era, and songs that other playlists and likes put next to them ----
  api.post('/playlists/auto', async (req, reply) => {
    const seeds = [...new Set([].concat(req.body?.seeds ?? []).map(Number).filter(Boolean))].slice(0, 50);
    const count = Math.max(5, Math.min(200, Math.round(+req.body?.count || 30)));
    if (!seeds.length) return reply.code(400).send({ error: 'pick at least one song' });
    const seedRows = tracks(`WHERE t.id IN (${seeds.join(',')})`, { u: req.user.id });
    if (!seedRows.length) return reply.code(404).send({ error: 'songs not found' });
    const ids = seedRows.map((t) => t.id).join(',');
    const artists = new Set(seedRows.map((t) => t.artist_id));
    const genres = new Set(seedRows.map((t) => t.genre).filter(Boolean));
    const years = seedRows.map((t) => t.year).filter(Boolean);
    const co = new Map();
    for (const r of db.prepare(`SELECT pt2.track_id id, COUNT(*) c FROM playlist_tracks pt JOIN playlist_tracks pt2 ON pt2.playlist_id=pt.playlist_id WHERE pt.track_id IN (${ids}) AND pt2.track_id IS NOT NULL GROUP BY pt2.track_id`).all()) co.set(r.id, r.c);
    for (const r of db.prepare(`SELECT l2.track_id id, COUNT(*) c FROM likes l JOIN likes l2 ON l2.user_id=l.user_id WHERE l.track_id IN (${ids}) AND l2.track_id IS NOT NULL GROUP BY l2.track_id`).all()) co.set(r.id, (co.get(r.id) || 0) + r.c);
    const hide = hideAi(req.user.id);
    const seedSet = new Set(seedRows.map((t) => t.id));
    const scored = [];
    for (const c of db.prepare('SELECT t.id, t.artist_id, t.genre, t.year, t.ai FROM tracks t').all()) {
      if (seedSet.has(c.id) || (hide && c.ai === 1)) continue;
      const base = (artists.has(c.artist_id) ? 3 : 0) + (c.genre && genres.has(c.genre) ? 2 : 0)
        + (c.year && years.some((y) => Math.abs(y - c.year) <= 5) ? 1 : 0) + Math.min(co.get(c.id) || 0, 3) * 1.5;
      if (base > 0) scored.push({ id: c.id, artist: c.artist_id, score: base + Math.random() * 1.5 });
    }
    scored.sort((a, b) => b.score - a.score);
    const perArtist = Math.max(3, Math.ceil(count / 8));
    const used = new Map(seedRows.map((t) => [t.artist_id, 1]));
    const picks = [];
    for (const s of scored) {
      if (picks.length >= count - seedRows.length) break;
      if ((used.get(s.artist) || 0) >= perArtist) continue;
      used.set(s.artist, (used.get(s.artist) || 0) + 1);
      picks.push(s.id);
    }
    const order = [...seedRows.map((t) => t.id), ...picks];
    const name = String(req.body?.name || '').trim().slice(0, 120) || `Mix: ${[...new Set(seedRows.map((t) => t.artist))].slice(0, 3).join(', ')}`;
    const pid = db.transaction(() => {
      const id = db.prepare('INSERT INTO playlists(user_id,name,created) VALUES(?,?,?)').run(req.user.id, name, Date.now()).lastInsertRowid;
      const ins = db.prepare('INSERT INTO playlist_tracks(playlist_id,track_id,pos) VALUES(?,?,?)');
      order.forEach((t, i) => ins.run(id, t, i));
      return id;
    })();
    return { id: pid, name, count: order.length, wanted: count, short: order.length < count };
  });

  const hideAi = (uid) => db.prepare('SELECT ai_mode FROM users WHERE id=?').get(uid)?.ai_mode === 'hide';
  // artist radio: the artist's own songs first, then songs of the same genres
  api.get('/artists/:id/radio', async (req) => {
    const id = +req.params.id;
    const genres = db.prepare('SELECT DISTINCT genre FROM tracks WHERE artist_id=? AND genre IS NOT NULL LIMIT 6').all(id).map((r) => r.genre);
    const u = req.user.id;
    const own = tracks('WHERE t.artist_id=@a', { a: id, u }, 'ORDER BY RANDOM() LIMIT 15');
    const more = genres.length ? tracks(`WHERE t.artist_id != @a AND t.genre IN (${genres.map((_, i) => '@g' + i).join(',')})`, { a: id, u, ...Object.fromEntries(genres.map((g, i) => ['g' + i, g])) }, 'ORDER BY RANDOM() LIMIT 35') : [];
    const out = [...own.slice(0, 5), ...more.slice(0, 10), ...own.slice(5), ...more.slice(10)];
    return out;
  });
  // songs that have a music video (ready), the artist's own first
  api.get('/tracks/:id/video-mates', async (req) => {
    const [t] = tracks('WHERE t.id=@id', { id: +req.params.id, u: req.user.id });
    if (!t) return [];
    return tracks("WHERE t.id != @id AND t.id IN (SELECT track_id FROM videos WHERE status='ready')", { id: t.id, u: req.user.id, artist: t.artist_id }, 'ORDER BY (t.artist_id=@artist) DESC, RANDOM() LIMIT 8');
  });
  // DJ / autoplay: songs that fit what this user listened to lately. Taste = recent plays (newer count more) + the songs of this
  // session (?seed=), candidates come from the library minus what was just played (?exclude=), no artist more than twice.
  api.get('/dj', async (req) => {
    const u = req.user.id;
    const ids = (v, max) => String(v || '').split(',').map(Number).filter((x) => Number.isInteger(x) && x > 0).slice(0, max);
    const seed = ids(req.query.seed, 8);
    const exclude = new Set([...ids(req.query.exclude, 300), ...seed]);
    const n = Math.max(5, Math.min(60, +req.query.n || 25));
    const recent = db.prepare('SELECT track_id FROM plays WHERE user_id=? ORDER BY ts DESC LIMIT 120').pluck().all(u);
    const order = [...seed.slice().reverse(), ...recent]; // newest first, this session's songs first of all
    const uniq = []; for (const id of order) if (!uniq.includes(id)) uniq.push(id);
    const src = uniq.slice(0, 40);
    if (!src.length) return { tracks: [], why: [] };
    const base = new Map(tracks(`WHERE t.id IN (${src.join(',')})`, { u }).map((t) => [t.id, t]));
    const artistW = new Map(); const genreW = new Map(); let yearSum = 0; let yearW = 0;
    src.forEach((id, rank) => {
      const t = base.get(id); if (!t) return;
      const w = (seed.includes(id) ? 3 : 1) * 0.94 ** rank;
      artistW.set(t.artist_id, (artistW.get(t.artist_id) || 0) + w);
      if (t.genre) genreW.set(t.genre, (genreW.get(t.genre) || 0) + w);
      if (t.year) { yearSum += t.year * w; yearW += w; }
    });
    const topArtists = [...artistW].sort((a, b) => b[1] - a[1]).slice(0, 12);
    const topGenres = [...genreW].sort((a, b) => b[1] - a[1]).slice(0, 6);
    const year = yearW ? yearSum / yearW : 0;
    const maxA = topArtists[0]?.[1] || 1; const maxG = topGenres[0]?.[1] || 1;
    const params = { u }; topGenres.forEach(([g], i) => { params[`g${i}`] = g; });
    const hide = hideAi(u) ? ' AND t.ai IS NOT 1 AND ar.ai = 0' : '';
    const excl = exclude.size ? ` AND t.id NOT IN (${[...exclude].join(',')})` : '';
    const played = new Set(recent.slice(0, 60));
    const fit = tracks(`WHERE (${[...topGenres.map((_, i) => `t.genre=@g${i}`), `t.artist_id IN (${topArtists.map((a) => a[0]).join(',') || 0})`].join(' OR ')})${excl}${hide}`, params, 'ORDER BY RANDOM() LIMIT 500');
    const wild = tracks(`WHERE 1=1${excl}${hide}`, { u }, 'ORDER BY RANDOM() LIMIT 60'); // a little surprise
    const seen = new Set();
    const scored = [...fit, ...wild].filter((t) => !seen.has(t.id) && seen.add(t.id) && !played.has(t.id)).map((t) => {
      const a = (artistW.get(t.artist_id) || 0) / maxA;
      const g = (genreW.get(t.genre) || 0) / maxG;
      const y = year && t.year ? Math.max(0, 1 - Math.abs(t.year - year) / 15) : 0.3;
      return { t, score: a * 2.2 + g * 2 + y * 0.8 + (t.liked ? 0.9 : 0) + Math.random() * 1.1 };
    }).sort((x, y2) => y2.score - x.score);
    const out = []; const per = new Map();
    for (const { t } of scored) {
      if ((per.get(t.artist_id) || 0) >= 2) continue;
      if (out.length && out[out.length - 1].artist_id === t.artist_id) continue;
      per.set(t.artist_id, (per.get(t.artist_id) || 0) + 1); out.push(t);
      if (out.length >= n) break;
    }
    return { tracks: out, why: topGenres.slice(0, 3).map((g) => g[0]) };
  });
  api.get('/tracks/:id/similar', async (req) => {
    const [t] = tracks('WHERE t.id=@id', { id: +req.params.id, u: req.user.id });
    if (!t) return [];
    return tracks(
      `WHERE t.id != @id${hideAi(req.user.id) ? ' AND t.ai IS NOT 1 AND ar.ai = 0' : ''}`,
      { id: t.id, u: req.user.id, artist: t.artist_id, genre: t.genre ?? '', year: t.year ?? 0 },
      `ORDER BY ((t.artist_id=@artist)*3 + (t.genre IS NOT NULL AND t.genre=@genre)*2 + (t.year IS NOT NULL AND @year>0 AND ABS(t.year-@year)<=5)*1) DESC, RANDOM() LIMIT 50`
    );
  });

  // home is expensive (random mixes, suggestions): answer from the last result at once, refresh it in the background
  const homeCache = new Map(); // userId -> { at, data, busy }
  // listening history: the last 300 plays of this user, newest first, one entry per play (with the time it was played)
  api.delete('/history', async (req) => ({ ok: true, deleted: db.prepare('DELETE FROM plays WHERE user_id=?').run(req.user.id).changes }));
  api.get('/history', async (req) => {
    const u = req.user.id;
    const plays = db.prepare('SELECT track_id, ts FROM plays WHERE user_id=? ORDER BY ts DESC LIMIT 300').all(u);
    if (!plays.length) return [];
    const ids = [...new Set(plays.map((p) => p.track_id))];
    const map = new Map(tracks(`WHERE t.id IN (${ids.map(Number).join(',')})`, { u }).map((t) => [t.id, t]));
    return plays.filter((p) => map.has(p.track_id)).map((p) => ({ ...map.get(p.track_id), played_at: p.ts }));
  });
  api.get('/home', async (req) => {
    const u = req.user.id;
    const c = homeCache.get(u);
    const refresh = () => {
      const e = homeCache.get(u) || { at: 0, data: null };
      if (e.busy) return e.busy;
      e.busy = computeHome(u).then((data) => { e.data = data; e.at = Date.now(); }).catch(() => {}).finally(() => { e.busy = null; });
      homeCache.set(u, e);
      return e.busy;
    };
    if (c?.data) { if (Date.now() - c.at > 45e3) refresh(); return c.data; }
    await refresh();
    return homeCache.get(u).data || computeHome(u);
  });
  const computeHome = async (u) => {
    const recentlyPlayed = albums(
      'WHERE al.id IN (SELECT t.album_id FROM plays p JOIN tracks t ON t.id=p.track_id WHERE p.user_id=@u GROUP BY t.album_id ORDER BY MAX(p.ts) DESC LIMIT 12)',
      { u });
    const newest = albums('', {}, 'ORDER BY al.added DESC LIMIT 12');
    const topGenres = db.prepare(`SELECT t.genre g, COUNT(*) c FROM (
        SELECT track_id FROM plays WHERE user_id=@u UNION ALL SELECT track_id FROM likes WHERE user_id=@u) x
      JOIN tracks t ON t.id=x.track_id WHERE t.genre IS NOT NULL GROUP BY t.genre ORDER BY c DESC LIMIT 4`).all({ u });
    const genres = topGenres.length ? topGenres.map((r) => r.g)
      : db.prepare('SELECT genre g FROM tracks WHERE genre IS NOT NULL GROUP BY genre ORDER BY COUNT(*) DESC LIMIT 4').all().map((r) => r.g);
    const mixes = genres.map((g) => ({ id: `genre:${g}`, name: g, tracks: tracks('WHERE t.genre=@g', { g, u }, 'ORDER BY RANDOM() LIMIT 40') }));
    const rotation = tracks(
      'WHERE t.id IN (SELECT track_id FROM plays WHERE user_id=@u AND ts>@since GROUP BY track_id ORDER BY COUNT(*) DESC LIMIT 30)',
      { u, since: Date.now() - 30 * 86400e3 });
    const discover = tracks('WHERE t.id NOT IN (SELECT track_id FROM plays WHERE user_id=@u)', { u }, 'ORDER BY RANDOM() LIMIT 40');
    const fkeys = new Set(db.prepare('SELECT key FROM follows WHERE user_id=?').all(u).map((f) => f.key));
    const fromFollowed = fkeys.size ? albums('', {}, 'ORDER BY al.added DESC LIMIT 200').filter((a) => fkeys.has(norm(a.artist))).slice(0, 12) : [];
    // suggestions: artists similar to the ones you play most (from the internet), and unplayed albums of your favourites
    const favs = db.prepare(`SELECT a.id, a.name, COUNT(*) c FROM (SELECT track_id FROM plays WHERE user_id=@u UNION ALL SELECT track_id FROM likes WHERE user_id=@u AND track_id IS NOT NULL) x
      JOIN tracks t ON t.id=x.track_id JOIN artists a ON a.id=t.artist_id GROUP BY a.id ORDER BY c DESC LIMIT 6`).all({ u });
    const have = new Map(db.prepare('SELECT id, name FROM artists').all().map((x) => [nameKey(x.name), x.id]));
    const favKeys = new Set(favs.map((f) => nameKey(f.name)));
    const rel = await Promise.all(favs.slice(0, 4).map((f) => Promise.race([deezerArtist(f.name), new Promise((r) => setTimeout(() => r(null), 800))]).catch(() => null)));
    const seenA = new Set();
    const suggestArtists = [];
    for (let round = 0; round < 6; round++) {
      rel.forEach((d, i) => {
        const r = d?.related?.[round];
        if (!r || seenA.has(nameKey(r.name)) || favKeys.has(nameKey(r.name))) return;
        seenA.add(nameKey(r.name));
        suggestArtists.push({ name: r.name, picture: r.picture, id: have.get(nameKey(r.name)) || null, because: favs[i].name });
      });
    }
    const moreFrom = favs.length ? albums('WHERE al.artist_id IN (' + favs.map((f) => f.id).join(',') + ') AND al.id NOT IN (SELECT t.album_id FROM plays p JOIN tracks t ON t.id=p.track_id WHERE p.user_id=@u)', { u }, 'ORDER BY RANDOM() LIMIT 12') : [];
    const radios = db.prepare('SELECT id, name, image IS NOT NULL AS has_image FROM artists WHERE id IN (' + (favs.length ? favs.map((f) => f.id).join(',') : '0') + ')').all().map((r) => ({ ...r, has_image: !!r.has_image }));
    return { recentlyPlayed, newest, mixes, rotation, discover, fromFollowed, suggestArtists: suggestArtists.slice(0, 14), moreFrom, radios };
  };

  // likes / plays
  api.get('/likes', async (req) => entriesToTracks(db.prepare(`SELECT l.id AS entry, COALESCE(l.track_id, w.track_id) AS tid, ${W_COLS}
    FROM likes l LEFT JOIN wanted w ON w.id=l.wanted_id WHERE l.user_id=? ORDER BY l.ts DESC, l.id ASC`).all(req.user.id), req.user.id, await queueIndex(), await albumIndex()));
  api.put('/likes/:id', async (req) => {
    const has = db.prepare('SELECT 1 FROM likes l LEFT JOIN wanted w ON w.id=l.wanted_id WHERE l.user_id=? AND COALESCE(l.track_id,w.track_id)=?').get(req.user.id, +req.params.id);
    if (!has) db.prepare('INSERT INTO likes(user_id,track_id,ts) VALUES(?,?,?)').run(req.user.id, +req.params.id, Date.now());
    return { ok: true };
  });
  api.delete('/likes/:id', async (req) => {
    db.prepare('DELETE FROM likes WHERE user_id=? AND (track_id=? OR wanted_id IN (SELECT id FROM wanted WHERE track_id=?))').run(req.user.id, +req.params.id, +req.params.id);
    return { ok: true };
  });
  api.delete('/likes/wanted/:id', async (req) => { db.prepare('DELETE FROM likes WHERE user_id=? AND wanted_id=?').run(req.user.id, +req.params.id); return { ok: true }; });
  api.post('/plays/:id', async (req) => { db.prepare('INSERT INTO plays(user_id,track_id,ts) VALUES(?,?,?)').run(req.user.id, +req.params.id, Date.now()); return { ok: true }; });

  // playlists
  const ownPl = (req) => db.prepare('SELECT * FROM playlists WHERE id=? AND user_id=?').get(+req.params.id, req.user.id);
  // up to four different album covers in playlist order (a 2x2 mosaic like Spotify's)
  // only the first entries decide the mosaic; the result is remembered per playlist and recomputed when its length changes
  const coverMemo = new Map();
  const coversOf = (pid, count = -1) => {
    const m = coverMemo.get(pid);
    if (m && m.count === count && count >= 0) return m.covers;
    const covers = db.prepare(`SELECT t.album_id FROM (SELECT track_id, wanted_id, pos FROM playlist_tracks WHERE playlist_id=? ORDER BY pos LIMIT 60) pt
      JOIN tracks t ON t.id = COALESCE(pt.track_id, (SELECT track_id FROM wanted WHERE id=pt.wanted_id))
      JOIN albums al ON al.id = t.album_id
      WHERE al.cover IS NOT NULL GROUP BY t.album_id ORDER BY MIN(pt.pos) LIMIT 4`).all(pid).map((r) => r.album_id);
    coverMemo.set(pid, { count, covers });
    return covers;
  };
  api.get('/playlists', async (req) => db.prepare(`SELECT p.id, p.name, p.kind, p.public, p.image IS NOT NULL AS has_image, (SELECT COUNT(*) FROM playlist_tracks WHERE playlist_id=p.id) AS count,
    (SELECT COUNT(*) FROM playlist_tracks pt LEFT JOIN wanted w ON w.id=pt.wanted_id WHERE pt.playlist_id=p.id AND (pt.track_id IS NOT NULL OR w.track_id IS NOT NULL)) AS have
    FROM playlists p WHERE p.user_id=? ORDER BY p.created DESC`).all(req.user.id).map((p) => ({ ...p, has_image: !!p.has_image, covers: coversOf(p.id, p.count) })));
  api.post('/playlists', async (req, reply) => {
    const name = String(req.body?.name || '').trim();
    if (!name) return reply.code(400).send({ error: 'name required' });
    return { id: db.prepare('INSERT INTO playlists(user_id,name,created) VALUES(?,?,?)').run(req.user.id, name, Date.now()).lastInsertRowid };
  });
  api.post('/playlists/:id/image', async (req, reply) => {
    const p = ownPl(req);
    if (!p) return reply.code(404).send({ error: 'not found' });
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.data || ''));
    if (!m) return reply.code(400).send({ error: 'send a JPEG' });
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length > 700 * 1024 || buf[0] !== 0xff || buf[1] !== 0xd8) return reply.code(400).send({ error: 'invalid or too large image' });
    fs.mkdirSync(path.join(DATA_DIR, 'playlists'), { recursive: true });
    const file = path.join(DATA_DIR, 'playlists', `${p.id}.img`);
    fs.writeFileSync(file, buf);
    db.prepare('UPDATE playlists SET image=? WHERE id=?').run(file, p.id);
    return { ok: true };
  });
  api.delete('/playlists/:id/image', async (req, reply) => {
    const p = ownPl(req);
    if (!p) return reply.code(404).send({ error: 'not found' });
    if (p.image) { try { fs.rmSync(p.image, { force: true }); } catch { /* gone */ } }
    db.prepare('UPDATE playlists SET image=NULL WHERE id=?').run(p.id);
    return { ok: true };
  });
  api.get('/playlists/:id', async (req, reply) => {
    const p = ownPl(req) || db.prepare('SELECT * FROM playlists WHERE id=? AND public=1').get(+req.params.id);
    if (!p) return reply.code(404).send({ error: 'not found' });
    const mine = p.user_id === req.user.id;
    const rows = db.prepare(`SELECT pt.rowid AS entry, pt.grp, COALESCE(pt.track_id, w.track_id) AS tid, ${W_COLS}
      FROM playlist_tracks pt LEFT JOIN wanted w ON w.id=pt.wanted_id WHERE pt.playlist_id=? ORDER BY pt.pos, pt.rowid`).all(p.id);
    const setting = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
    // charts: when the list was last filled (older runs only remembered the day)
    const updated = p.kind === 'charts' ? Number(setting('charts_updated')) || Date.parse(setting('charts_last')) || null : undefined;
    return { id: p.id, name: p.name, updated, kind: p.kind, period: p.period, has_image: mine && !!p.image, public: !!p.public, readonly: !mine, owner: db.prepare('SELECT id, name FROM users WHERE id=?').get(p.user_id), covers: coversOf(p.id), tracks: entriesToTracks(rows, req.user.id, await queueIndex(), await albumIndex()) };
  });
  api.delete('/playlists/:id/entries/:entry', async (req, reply) => {
    if (!ownPl(req)) return reply.code(404).send({ error: 'not found' });
    db.prepare('DELETE FROM playlist_tracks WHERE playlist_id=? AND rowid=?').run(+req.params.id, +req.params.entry);
    return { ok: true };
  });
  api.post('/playlists/:id/public', async (req, reply) => {
    if (!ownPl(req)) return reply.code(404).send({ error: 'not found' });
    db.prepare('UPDATE playlists SET public=? WHERE id=?').run(req.body?.public ? 1 : 0, +req.params.id);
    return { ok: true };
  });
  // ---- people: profiles with public playlists, follow each other ----
  const person = (u, me) => ({ id: u.id, name: u.name, avatar: u.avatar ? u.avatar_ts : null, isMe: u.id === me,
    followers: db.prepare('SELECT COUNT(*) c FROM user_follows WHERE followee_id=?').get(u.id).c,
    following: db.prepare('SELECT COUNT(*) c FROM user_follows WHERE follower_id=?').get(u.id).c,
    iFollow: !!db.prepare('SELECT 1 FROM user_follows WHERE follower_id=? AND followee_id=?').get(me, u.id) });
  // what the others are hearing right now: only those who switched sharing on
  api.get('/friends/live', async (req) => {
    const user = db.prepare('SELECT id, name, avatar, avatar_ts FROM users WHERE id=?');
    const out = [];
    for (const [uid, s] of nowPlaying) {
      if (uid === req.user.id || !s?.share || !s.playing) continue;
      const gone = Date.now() - s.at > Math.max(0, (s.duration - s.position) * 1000) + 30000; // app closed without saying so
      const u = !gone && user.get(uid);
      if (!u) continue;
      let jam = null;
      const j = jamOf(uid);
      if (j && j.hostName === u.name) jam = j.code;
      out.push({ id: u.id, name: u.name, avatar: u.avatar ? u.avatar_ts : null, title: s.title, artist: s.artist, trackId: s.trackId, albumId: s.albumId,
        position: Math.min(s.duration || 0, s.position + (Date.now() - s.at) / 1000), jam, podcast: s.podcast, image: s.image, duration: s.duration });
    }
    return out;
  });
  api.get('/people', async (req) => db.prepare('SELECT id, name, avatar, avatar_ts FROM users ORDER BY name COLLATE NOCASE').all().map((u) => person(u, req.user.id)));
  api.get('/people/:id', async (req, reply) => {
    const u = db.prepare('SELECT id, name, avatar, avatar_ts FROM users WHERE id=?').get(+req.params.id);
    if (!u) return reply.code(404).send({ error: 'not found' });
    const pub = db.prepare('SELECT p.id, p.name, (SELECT COUNT(*) FROM playlist_tracks WHERE playlist_id=p.id) AS count FROM playlists p WHERE p.user_id=? AND p.public=1 ORDER BY p.created DESC').all(u.id).map((p) => ({ ...p, has_image: false, covers: coversOf(p.id) }));
    const list = (sql) => db.prepare(sql).all(u.id).map((x) => person(x, req.user.id));
    return { ...person(u, req.user.id), playlists: pub,
      followerList: list('SELECT u.id, u.name, u.avatar, u.avatar_ts FROM user_follows f JOIN users u ON u.id=f.follower_id WHERE f.followee_id=? ORDER BY f.ts DESC LIMIT 30'),
      followingList: list('SELECT u.id, u.name, u.avatar, u.avatar_ts FROM user_follows f JOIN users u ON u.id=f.followee_id WHERE f.follower_id=? ORDER BY f.ts DESC LIMIT 30') };
  });
  api.post('/people/:id/follow', async (req, reply) => {
    const id = +req.params.id;
    if (id === req.user.id || !db.prepare('SELECT 1 FROM users WHERE id=?').get(id)) return reply.code(400).send({ error: 'invalid' });
    db.prepare('INSERT OR IGNORE INTO user_follows(follower_id, followee_id, ts) VALUES(?,?,?)').run(req.user.id, id, Date.now());
    return { ok: true };
  });
  api.delete('/people/:id/follow', async (req) => { db.prepare('DELETE FROM user_follows WHERE follower_id=? AND followee_id=?').run(req.user.id, +req.params.id); return { ok: true }; });
  api.patch('/playlists/:id', async (req, reply) => {
    if (!ownPl(req)) return reply.code(404).send({ error: 'not found' });
    db.prepare('UPDATE playlists SET name=? WHERE id=?').run(String(req.body?.name || '').trim() || 'Playlist', +req.params.id);
    return { ok: true };
  });
  api.delete('/playlists/:id', async (req, reply) => {
    const p = ownPl(req);
    if (!p) return reply.code(404).send({ error: 'not found' });
    if (p.kind === 'charts') return reply.code(403).send({ error: 'Chart-Playlists kann man nicht löschen' });
    db.prepare('DELETE FROM playlists WHERE id=?').run(+req.params.id);
    return { ok: true };
  });
  api.post('/playlists/:id/tracks', async (req, reply) => {
    if (!ownPl(req)) return reply.code(404).send({ error: 'not found' });
    const ids = [].concat(req.body?.trackIds ?? []).map(Number).filter(Boolean);
    const ins = db.prepare('INSERT INTO playlist_tracks(playlist_id,track_id,pos) VALUES(?,?,?)');
    db.transaction(() => {
      let pos = db.prepare('SELECT COALESCE(MAX(pos),-1)+1 p FROM playlist_tracks WHERE playlist_id=?').get(+req.params.id).p;
      for (const id of ids) ins.run(+req.params.id, id, pos++);
    })();
    return { ok: true };
  });
  api.delete('/playlists/:id/tracks/:trackId', async (req, reply) => {
    if (!ownPl(req)) return reply.code(404).send({ error: 'not found' });
    db.prepare('DELETE FROM playlist_tracks WHERE playlist_id=? AND track_id=?').run(+req.params.id, +req.params.trackId);
    return { ok: true };
  });

  // ---- offline: per-device lease. Files go out only to registered, non-revoked devices; client encrypts at rest. ----
  api.post('/offline/license', async (req, reply) => {
    const { deviceId, name } = req.body || {};
    if (!deviceId || String(deviceId).length < 16) return reply.code(400).send({ error: 'deviceId required' });
    const dev = db.prepare('SELECT revoked FROM devices WHERE id=? AND user_id=?').get(deviceId, req.user.id);
    if (dev?.revoked) return reply.code(403).send({ error: 'device revoked', revoked: true });
    db.prepare(`INSERT INTO devices(id,user_id,name,last) VALUES(?,?,?,?)
      ON CONFLICT(id,user_id) DO UPDATE SET last=excluded.last, name=COALESCE(excluded.name,devices.name)`).run(deviceId, req.user.id, name || null, Date.now());
    const days = +getSetting('lease_days', 30);
    const exp = Date.now() + days * 86400e3;
    return { exp, days, sig: leaseSig(req.user.id, deviceId, exp) };
  });
  api.get('/offline/devices', async (req) => db.prepare('SELECT id,name,revoked,last FROM devices WHERE user_id=? ORDER BY last DESC').all(req.user.id));
  api.post('/offline/devices/:id/revoke', async (req) => {
    db.prepare('UPDATE devices SET revoked=1 WHERE id=? AND user_id=?').run(req.params.id, req.user.id);
    return { ok: true };
  });
  api.get('/offline/:id', async (req, reply) => {
    const deviceId = req.headers['x-device-id'];
    const dev = deviceId && db.prepare('SELECT revoked FROM devices WHERE id=? AND user_id=?').get(deviceId, req.user.id);
    if (!dev || dev.revoked) return reply.code(403).send({ error: 'device not licensed' });
    const t = db.prepare('SELECT path FROM tracks WHERE id=?').get(+req.params.id);
    if (!t || !fs.existsSync(t.path)) return reply.code(404).send({ error: 'not found' });
    const st = fs.statSync(t.path);
    return reply.header('Content-Type', 'application/octet-stream').header('Content-Length', st.size)
      .header('X-Audio-Mime', MIME[path.extname(t.path).toLowerCase()] || 'audio/mpeg').send(fs.createReadStream(t.path));
  });

  // ---- import from Spotify / Tidal; songs we don't own become "wanted" placeholders and Lidarr is asked to fetch them ----
  api.post('/import/file', { bodyLimit: 25 * 1024 * 1024 }, async (req, reply) => {
    const { source, kind, name, text } = req.body || {};
    if (typeof text !== 'string' || !text.trim()) return reply.code(400).send({ error: 'empty file' });
    try {
      const stats = importFile(req.user.id, { source, kind, name, text });
      processWanted().catch(() => {});
      return stats;
    } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  // paste Spotify links (copied from the Spotify app): no developer app, no Premium, no file
  const rate = new Map();
  api.post('/import/links', { bodyLimit: 5 * 1024 * 1024 }, async (req, reply) => {
    const { text, kind, name, format, order } = req.body || {};
    if (typeof text !== 'string' || !text.trim()) return reply.code(400).send({ error: 'empty' });
    try { return { id: startLinkImport(req.user.id, { text, kind, format: format === 'list' ? 'list' : 'links', order: order === 'artist-title' ? 'artist-title' : 'title-artist', name: String(name || '').slice(0, 100) }) }; } catch (e) { return reply.code(400).send({ error: e.message }); }
  });
  // a picture of a track list (concert programme, poster, sleeve): the text is read and returned for checking; the picture is deleted at once.
  // the user then sends the corrected lines to /import/links (format list), which builds the playlist and asks for missing songs
  api.post('/import/image', async (req, reply) => {
    const part = await req.file({ limits: { fileSize: 15 * 1024 * 1024 } });
    if (!part) return reply.code(400).send({ error: 'Bild fehlt' });
    if (!String(part.mimetype || '').startsWith('image/')) { part.file.resume(); return reply.code(400).send({ error: 'Das ist kein Bild' }); }
    const buf = await part.toBuffer();
    if (part.file.truncated) return reply.code(413).send({ error: 'Bild zu groß (max. 15 MB)' });
    const f = (k) => String(part.fields?.[k]?.value ?? '').slice(0, 120);
    try {
      const text = await ocrImage(buf);
      const tracks = tracksFromText(text, { artist: f('artist').trim(), order: f('order') === 'title-artist' ? 'title-artist' : 'artist-title' });
      if (!tracks.length) return reply.code(422).send({ error: 'Im Bild wurde keine Songliste erkannt. Ein gerades, scharfes Foto mit viel Licht hilft.' });
      return { tracks: tracks.slice(0, 300) };
    } catch (e) { return reply.code(500).send({ error: `Bild konnte nicht gelesen werden: ${String(e.message).slice(0, 120)}` }); }
  });
  api.get('/import/links/:id', async (req, reply) => {
    const j = linkJob(req.params.id, req.user.id);
    if (!j) return reply.code(404).send({ error: 'not found' });
    if (j.state === 'done') processWanted().catch(() => {});
    return j;
  });
  // the developer-app ids belong to the admin (Settings > Administration); users only press "sign in"
  api.get('/import/providers', async () => ({
    spotify: !!getSetting('spotify_client_id', ''),
    tidal: !!getSetting('tidal_client_id', ''),
    tidalScopes: getSetting('tidal_scopes', 'user.read collection.read playlists.read'),
  }));
  api.post('/import/spotify/start', async (req, reply) => {
    const clientId = getSetting('spotify_client_id', '');
    if (!clientId) return reply.code(409).send({ error: 'Spotify is not set up yet (ask an admin)' });
    return spotifyStart(req.user.id, clientId, `${req.protocol}://${req.headers.host}`);
  });
  api.post('/import/tidal/start', async (req, reply) => {
    const clientId = getSetting('tidal_client_id', '');
    if (!clientId) return reply.code(409).send({ error: 'Tidal is not set up yet (ask an admin)' });
    return tidalStart(req.user.id, clientId, `${req.protocol}://${req.headers.host}`, getSetting('tidal_scopes', 'user.read collection.read playlists.read'));
  });
  api.get('/import/last', async (req) => {
    const mine = [...jobs.entries()].filter(([, j]) => j.userId === req.user.id && Date.now() - (j.ts || 0) < 24 * 3600e3).pop();
    return mine ? { id: mine[0], status: mine[1].status } : null;
  });
  api.get('/import/jobs/:id', async (req, reply) => {
    const j = jobs.get(req.params.id);
    if (!j || j.userId !== req.user.id) return reply.code(404).send({ error: 'not found' });
    return viewOf(j);
  });
  api.post('/import/jobs/:id/start', async (req, reply) => {
    const j = jobs.get(req.params.id);
    if (!j || j.userId !== req.user.id) return reply.code(404).send({ error: 'not found' });
    try { startJob(j, { liked: !!req.body?.liked, playlists: [].concat(req.body?.playlists ?? []).map(String) }); } catch (e) { return reply.code(400).send({ error: e.message }); }
    return viewOf(j);
  });
  api.get('/wanted', async (req) => {
    const mine = `w.track_id IS NULL AND (w.id IN (SELECT wanted_id FROM likes WHERE user_id=@u)
        OR w.id IN (SELECT pt.wanted_id FROM playlist_tracks pt JOIN playlists p ON p.id=pt.playlist_id WHERE p.user_id=@u))`;
    const rows = db.prepare(`SELECT w.id, w.title, w.artist, w.album, w.status, w.note, w.source, f.state AS f_state, f.ts AS f_ts, f.release AS f_release, (SELECT 1 FROM smartlib_sent s WHERE s.wanted_id=w.id) AS sl FROM wanted w LEFT JOIN finder_try f ON f.wanted_id=w.id WHERE ${mine} ORDER BY w.id DESC LIMIT 6000`).all({ u: req.user.id });
    // the numbers come from the whole list, not from the (capped) rows that are sent
    const counts = {};
    for (const r of db.prepare(`SELECT w.status, COUNT(*) n FROM wanted w WHERE ${mine} GROUP BY w.status`).all({ u: req.user.id })) counts[r.status] = r.n;
    return { items: rows, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
  });
  api.post('/wanted/:id/retry', async (req) => {
    // only songs that are on the caller's own lists (admins: any)
    const own = req.user.role === 'admin' ? '' : ` AND (wanted.id IN (SELECT wanted_id FROM likes WHERE user_id=@u) OR wanted.id IN (SELECT pt.wanted_id FROM playlist_tracks pt JOIN playlists p ON p.id=pt.playlist_id WHERE p.user_id=@u))`;
    db.prepare(`UPDATE wanted SET status='pending', note=NULL WHERE id=@id AND track_id IS NULL${own}`).run({ id: +req.params.id, ...(own ? { u: req.user.id } : {}) });
    processWanted().catch(() => {});
    return { ok: true };
  });
  api.post('/wanted/retry-all', async (req) => {
    const own = req.user.role === 'admin' ? '' : ' AND (wanted.id IN (SELECT wanted_id FROM likes WHERE user_id=@u) OR wanted.id IN (SELECT pt.wanted_id FROM playlist_tracks pt JOIN playlists p ON p.id=pt.playlist_id WHERE p.user_id=@u))'; // everybody retries their own, only admins everybody's
    db.prepare(`UPDATE wanted SET status='pending', note=NULL WHERE track_id IS NULL AND status IN ('notfound','failed')${own}`).run(own ? { u: req.user.id } : {});
    processWanted().catch(() => {});
    return { ok: true };
  });
  api.get('/lidarr/status', async () => ({ configured: lidarrConfigured, ...lidarrState }));

  // ---- discover: search the web through Lidarr, request, watch downloads ----
  const lidarrErr = (reply, e) => reply.code(e.status && e.status < 500 ? e.status : 502).send({ error: e.message });
  api.get('/discover/search', async (req, reply) => {
    const q = String(req.query.q || '').trim();
    if (!lidarrConfigured) return reply.code(503).send({ error: 'Lidarr not configured' });
    if (q.length < 2) return { albums: [], artists: [] };
    try { return await discover(q); } catch (e) { return lidarrErr(reply, e); }
  });
  // songs / albums / artists from Deezer (free catalog search); requesting = wishes, the same path as everything else
  api.get('/discover/deezer', async (req, reply) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return { tracks: [], albums: [], artists: [] };
    try { return await deezerSearch(q); } catch (e) { return reply.code(502).send({ error: e.message }); }
  });
  api.post('/discover/deezer/track', async (req, reply) => {
    const b = req.body || {};
    if (!b.title || !b.artist) return reply.code(400).send({ error: 'title/artist' });
    const ids = addWishes([{ title: String(b.title), artist: String(b.artist), album: String(b.album || '') }], 'discover');
    likeWishes(req.user.id, ids, 'song');
    return { ok: true, songs: ids.length };
  });
  api.post('/discover/deezer/album', async (req, reply) => {
    try { return { ok: true, songs: await wishAlbumFromDeezer(String(req.body?.deezerId || '').replace(/\D/g, ''), req.user.id) }; } catch (e) { return reply.code(502).send({ error: e.message }); }
  });
  // "request everything" from the search: runs in the background, the songs appear in "Meine Anfragen" one album after the other
  const artistWishes = new Set();
  api.post('/discover/deezer/artist', async (req, reply) => {
    const name = String(req.body?.name || '').trim().slice(0, 200);
    if (!name) return reply.code(400).send({ error: 'name' });
    if (artistWishes.size >= 3) return reply.code(429).send({ error: 'Es laufen schon mehrere große Anfragen, bitte gleich noch einmal' });
    const key = `${req.user.id}:${name.toLowerCase()}`;
    if (!artistWishes.has(key)) {
      artistWishes.add(key);
      wishArtistFromDeezer(name, req.user.id).catch((e) => console.warn('artist wish', name, e.message)).finally(() => artistWishes.delete(key));
    }
    return { ok: true };
  });
  api.post('/discover/album', async (req, reply) => {
    try { return await requestAlbumById(String(req.body?.foreignAlbumId || ''), req.user.id); } catch (e) { return lidarrErr(reply, e); }
  });
  // every artist can get a profile page (also one without songs yet): the page then shows the full catalog and, for admins, "request everything"
  api.post('/artists/ensure', async (req, reply) => {
    const name = String(req.body?.name || '').trim();
    if (!name) return reply.code(400).send({ error: 'name' });
    let id = db.prepare('SELECT id FROM artists WHERE name=? COLLATE NOCASE').get(name)?.id;
    if (!id) id = Number(db.prepare('INSERT INTO artists(name) VALUES(?)').run(name.slice(0, 200)).lastInsertRowid);
    db.prepare('INSERT OR REPLACE INTO artist_keep(artist_id, ts) VALUES(?,?)').run(id, Date.now());
    await Promise.race([ensureArtistImage(id, name).catch(() => {}), new Promise((r) => setTimeout(r, 4000))]); // the page shows the picture at once
    return { id };
  });
  api.post('/discover/album/save', async (req, reply) => {
    try { return { ok: true, songs: await saveAlbumForUser(String(req.body?.foreignAlbumId || ''), req.user.id) }; } catch (e) { return lidarrErr(reply, e); }
  });
  api.post('/discover/artist', { preHandler: adminOnly }, async (req, reply) => {
    try { return await requestArtistById(String(req.body?.foreignArtistId || '')); } catch (e) { return lidarrErr(reply, e); }
  });
  api.get('/discover/missing', async (req, reply) => {
    if (!lidarrConfigured) return [];
    try { return await missingList(); } catch (e) { return lidarrErr(reply, e); }
  });
  api.post('/discover/missing/:id/search', async (req, reply) => {
    try { await searchAlbumAgain(req.params.id); return { ok: true }; } catch (e) { return lidarrErr(reply, e); }
  });
  // admin: drop a bad release, blocklist it and let Lidarr look for another one (or just remove it)
  api.post('/discover/queue/:id/retry', { preHandler: adminOnly }, async (req, reply) => {
    try { await retryQueueItem(req.params.id, { blocklist: true, research: true }); return { ok: true }; } catch (e) { return lidarrErr(reply, e); }
  });
  api.post('/discover/queue/:id/remove', { preHandler: adminOnly }, async (req, reply) => {
    try { await retryQueueItem(req.params.id, { blocklist: false, research: false }); return { ok: true }; } catch (e) { return lidarrErr(reply, e); }
  });
  // new albums of the artists this user follows (found via Deezer), with how many songs are already in the library
  api.get('/discover/upcoming', async (req) => {
    const from = new Date(Date.now() - 45 * 86400e3).toISOString().slice(0, 10);
    const rows = db.prepare('SELECT rs.deezer_id AS id, rs.artist, rs.title, rs.date, rs.cover FROM release_seen rs JOIN follows f ON f.key=rs.key AND f.user_id=? WHERE rs.date >= ? ORDER BY rs.date DESC LIMIT 40').all(req.user.id, from);
    const st = db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(track_id IS NOT NULL),0) AS have FROM wanted WHERE lower(artist)=lower(?) AND lower(album)=lower(?)');
    const al = db.prepare('SELECT al.id FROM albums al JOIN artists ar ON ar.id=al.artist_id WHERE lower(ar.name)=lower(?) AND lower(al.title)=lower(?) LIMIT 1'); // to open the release directly
    const out = rows.map((r) => ({ ...r, ...st.get(r.artist, r.title), albumId: al.get(r.artist, r.title)?.id || null }));
    // what is already in the library and freshly released (YouTube channels, artists on this server) belongs in the row too
    const followed = new Set(db.prepare('SELECT key FROM follows WHERE user_id=?').pluck().all(req.user.id));
    const listed = new Set(out.map((r) => r.albumId));
    const fresh = followed.size ? db.prepare(`SELECT al.id, al.title, al.released AS date, ar.name AS artist FROM albums al JOIN artists ar ON ar.id=al.artist_id
      WHERE al.released >= ? ORDER BY al.released DESC LIMIT 400`).all(from).filter((a) => followed.has(norm(a.artist)) && !listed.has(a.id)).slice(0, 12) : [];
    return [...out, ...fresh.map((a) => ({ id: `a${a.id}`, artist: a.artist, title: a.title, date: a.date, cover: null, total: 0, have: 0, albumId: a.id }))]
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  });
  api.get('/discover/queue', async (req, reply) => {
    if (!lidarrConfigured) return [];
    try { return await downloadQueue(); } catch (e) { return lidarrErr(reply, e); }
  });

  // ---- upload audio files (admin) into UPLOAD_DIR; the scanner picks them up and sorts them by tags ----
  api.post('/upload', { preHandler: adminOnly }, async (req, reply) => {
    const saved = [], skipped = [];
    for await (const part of req.files()) {
      const base = path.basename(part.filename || '').replace(/[^\p{L}\p{N}._ ()'&+-]/gu, '_').slice(0, 180);
      if (!AUDIO_EXT.has(path.extname(base).toLowerCase())) { part.file.resume(); skipped.push(base); continue; }
      let dest = path.join(UPLOAD_DIR, base), n = 1;
      while (fs.existsSync(dest)) dest = path.join(UPLOAD_DIR, `${path.parse(base).name} (${n++})${path.extname(base)}`);
      try {
        await pipeline(part.file, fs.createWriteStream(dest));
        shareMusic(dest);
        if (part.file.truncated) { fs.rmSync(dest, { force: true }); skipped.push(base); } else saved.push(path.basename(dest));
      } catch (e) { fs.rmSync(dest, { force: true }); return reply.code(500).send({ error: `upload failed: ${e.message}` }); }
    }
    audit('upload', req, { by: req.user.name, files: saved.length });
    if (saved.length) addFiles(saved.map((n) => path.join(UPLOAD_DIR, n))).catch(() => {});
    return { saved, skipped };
  });

  // ---- artist profile: bio/picture from Lidarr's metadata, cached for a week ----
  api.get('/artists/:id/info', async (req) => {
    const ar = db.prepare('SELECT id, name FROM artists WHERE id=?').get(+req.params.id);
    if (!ar) return null;
    const key = norm(ar.name);
    const hit = db.prepare('SELECT json, fetched FROM artist_info WHERE key=?').get(key);
    let info = hit ? JSON.parse(hit.json) : null;
    if ((!hit || Date.now() - hit.fetched > 7 * 86400e3) && lidarrConfigured) {
      try {
        const fresh = await artistInfo({ name: ar.name });
        if (fresh) { info = fresh; db.prepare('INSERT INTO artist_info(key,json,fetched) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched=excluded.fetched').run(key, JSON.stringify(fresh), Date.now()); }
      } catch { /* show what we have */ }
    }
    const stats = db.prepare(`SELECT COUNT(*) AS tracks, (SELECT COUNT(*) FROM albums WHERE artist_id=@a) AS albums,
      (SELECT COUNT(*) FROM plays p JOIN tracks t ON t.id=p.track_id WHERE t.artist_id=@a AND p.user_id=@u) AS plays FROM tracks WHERE artist_id=@a`).get({ a: ar.id, u: req.user.id });
    const genres = db.prepare('SELECT genre FROM tracks WHERE artist_id=? AND genre IS NOT NULL GROUP BY genre ORDER BY COUNT(*) DESC LIMIT 4').all(ar.id).map((r) => r.genre);
    const following = !!db.prepare('SELECT 1 FROM follows WHERE user_id=? AND key=?').get(req.user.id, key);
    const followers = db.prepare('SELECT COUNT(*) c FROM follows WHERE key=?').get(key).c;
    const related = db.prepare(`SELECT DISTINCT ar2.id, ar2.name FROM tracks t2 JOIN artists ar2 ON ar2.id=t2.artist_id
      WHERE t2.genre IN (SELECT genre FROM tracks WHERE artist_id=? AND genre IS NOT NULL) AND ar2.id != ? ORDER BY RANDOM() LIMIT 8`).all(ar.id, ar.id);
    return { ...(info || {}), name: ar.name, genres: info?.genres?.length ? info.genres : genres, stats, following, followers, related };
  });

  api.get('/artists/:id/catalog', async (req) => {
    const ar = db.prepare('SELECT name FROM artists WHERE id=?').get(+req.params.id);
    if (!ar || !lidarrConfigured) return [];
    try { return await artistCatalog({ name: ar.name }); } catch { return []; }
  });
  api.post('/artists/:id/download-all', { preHandler: adminOnly }, async (req, reply) => {
    const ar = db.prepare('SELECT name FROM artists WHERE id=?').get(+req.params.id);
    if (!ar) return reply.code(404).send({ error: 'not found' });
    if (!lidarrConfigured) return reply.code(503).send({ error: 'Lidarr not configured' });
    try { return await downloadWholeArtist({ name: ar.name }); } catch (e) { return reply.code(502).send({ error: e.message }); }
  });

  // ---- follow artists: Lidarr then monitors and downloads their future releases; we notify about them ----
  api.get('/follows', async (req) => db.prepare('SELECT key, name, mbid, created FROM follows WHERE user_id=? ORDER BY name COLLATE NOCASE').all(req.user.id));
  api.get('/follows/artists', async (req) => {
    const mine = db.prepare('SELECT key, name, mbid, created FROM follows WHERE user_id=? ORDER BY created DESC').all(req.user.id);
    const lib = new Map(db.prepare(`SELECT ar.id, ar.name, COUNT(DISTINCT al.id) AS albums,
      (SELECT id FROM albums WHERE artist_id=ar.id AND cover IS NOT NULL LIMIT 1) AS cover_album FROM artists ar JOIN albums al ON al.artist_id=ar.id GROUP BY ar.id`).all().map((a) => [norm(a.name), a]));
    return mine.map((f) => ({ key: f.key, name: f.name, id: lib.get(f.key)?.id ?? null, albums: lib.get(f.key)?.albums ?? 0, cover_album: lib.get(f.key)?.cover_album ?? null }));
  });
  api.post('/follow', async (req, reply) => {
    const name = String(req.body?.name || '').trim();
    if (!name) return reply.code(400).send({ error: 'name required' });
    db.prepare('INSERT OR IGNORE INTO artists(name) VALUES(?)').run(name); // following gives the artist a profile page
    let mbid = req.body?.mbid || null, lidarr = null;
    if (lidarrConfigured) {
      try { lidarr = await followInLidarr({ name, mbid }); mbid = lidarr.mbid || mbid; } catch (e) { lidarr = { status: 'error', error: e.message }; }
    }
    db.prepare('INSERT OR REPLACE INTO follows(user_id,key,name,mbid,created) VALUES(?,?,?,?,?)').run(req.user.id, norm(name), name, mbid, Date.now());
    checkFollowedReleases().catch(() => {}); // pick up this artist's fresh releases right away
    return { ok: true, lidarr: lidarr?.status || 'off', error: lidarr?.error };
  });
  api.post('/unfollow', async (req) => {
    const name = String(req.body?.name || '').trim();
    db.prepare('DELETE FROM follows WHERE user_id=? AND key=?').run(req.user.id, norm(name));
    // stop auto-downloading new releases only if nobody else follows the artist
    if (lidarrConfigured && !db.prepare('SELECT 1 FROM follows WHERE key=?').get(norm(name))) { try { await unfollowInLidarr({ name }); } catch { /* ignore */ } }
    return { ok: true };
  });

  // ---- notifications ----
  api.get('/notifications', async (req) => ({
    unread: db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read=0').get(req.user.id).c,
    items: db.prepare('SELECT id,type,title,body,link,ts,read FROM notifications WHERE user_id=? ORDER BY ts DESC LIMIT 100').all(req.user.id),
  }));
  api.post('/notifications/read', async (req) => { db.prepare('UPDATE notifications SET read=1 WHERE user_id=?').run(req.user.id); return { ok: true }; });
  api.delete('/notifications/read', async (req) => ({ ok: true, removed: db.prepare('DELETE FROM notifications WHERE user_id=? AND read=1').run(req.user.id).changes }));
  api.get('/disk', { preHandler: adminOnly }, async () => diskInfo());

  api.post('/companion/pair', async (req, reply) => {
    if (req.user.scope) return reply.code(403).send({ error: 'token scope' });
    for (const [k, v] of companionCodes) if (v.exp < Date.now()) companionCodes.delete(k);
    const code = crypto.randomBytes(5).toString('hex').toUpperCase();
    companionCodes.set(code, { userId: req.user.id, exp: Date.now() + 120e3 });
    return { code, discordConfigured: !!getSetting('discord_client_id', process.env.DISCORD_CLIENT_ID || '') };
  });
  // the Windows helper is stored next to the database (not in the web build) and handed out to signed-in users only
  api.get('/companion/info', async () => {
    const f = path.join(DATA_DIR, 'downloads', 'AuralisCompanion.exe');
    const apk = path.join(DATA_DIR, 'downloads', 'Auralis.apk');
    // Auralis.version (one line, e.g. 1.1.6) next to the APK lets the app offer the update
    let version = '';
    try { version = fs.readFileSync(path.join(DATA_DIR, 'downloads', 'Auralis.version'), 'utf8').trim(); } catch { /* no notice then */ }
    return { available: fs.existsSync(f), size: fs.existsSync(f) ? fs.statSync(f).size : 0, android: fs.existsSync(apk) ? { size: fs.statSync(apk).size, version } : null };
  });
  api.get('/desktop/info', async () => {
    const f = path.join(DATA_DIR, 'downloads', 'AuralisDesktop-Setup.exe');
    return { available: fs.existsSync(f), size: fs.existsSync(f) ? fs.statSync(f).size : 0 };
  });
  api.delete('/companion', async (req) => { db.prepare("DELETE FROM sessions WHERE user_id=? AND scope='companion'").run(req.user.id); return { ok: true }; });

  // ---- AI-made music: choice per user (show / mark / hide), manual marks by admins ----
  api.put('/account/ai-mode', async (req, reply) => {
    const mode = String(req.body?.mode || '');
    if (!['show', 'mark', 'hide'].includes(mode)) return reply.code(400).send({ error: 'bad mode' });
    db.prepare('UPDATE users SET ai_mode=? WHERE id=?').run(mode, req.user.id);
    return { ok: true };
  });
  api.post('/tracks/:id/ai', { preHandler: adminOnly }, async (req) => {
    const on = !!req.body?.ai;
    db.prepare('UPDATE tracks SET ai=?, ai_reason=? WHERE id=?').run(on ? 1 : 0, on ? 'marked by admin' : null, +req.params.id);
    return { ok: true };
  });
  api.post('/artists/:id/ai', { preHandler: adminOnly }, async (req) => {
    db.prepare('UPDATE artists SET ai=? WHERE id=?').run(req.body?.ai ? 1 : 0, +req.params.id);
    return { ok: true };
  });
  api.post('/library/recheck-covers', { preHandler: adminOnly }, async () => { recheckCovers().catch(() => {}); return { ok: true }; });
  api.post('/library/detect-ai', { preHandler: adminOnly }, async () => { db.prepare('UPDATE tracks SET ai=NULL WHERE ai_reason IS NULL OR ai_reason != \'marked by admin\'').run(); detectAiAll().catch(() => {}); return { ok: true }; });

  // ---- Alexa pairing (the code is spoken by the skill on first launch) ----
  api.get('/alexa', async (req) => ({ ready: alexaReady(), devices: listAlexa(req.user.id) }));
  api.post('/alexa/link', async (req, reply) => {
    const ok = linkAlexa(req.user.id, req.body?.code);
    return ok ? { ok: true } : reply.code(404).send({ error: 'invalid or expired code' });
  });
  api.delete('/alexa/:id', async (req) => { unlinkAlexa(req.user.id, req.params.id); return { ok: true }; });

  // ---- now playing relay: the web app posts what you listen to, a helper on your PC (Discord) subscribes via SSE ----
  const npOwner = new Map();
  api.post('/now-playing', async (req) => {
    const b = req.body || {};
    const uid = req.user.id;
    let state = null;
    if (!b.clear && b.title) {
      const pub = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
      // podcasts: the show's picture, looked up here (never an address a client sends)
      const show = +b.podcast ? db.prepare('SELECT f.id, f.image FROM podcast_episodes e JOIN podcast_feeds f ON f.id=e.feed_id WHERE e.id=?').get(+b.podcast) : null;
      const image = show?.image;
      state = {
        podcast: +b.podcast || null, image: image?.startsWith('https://') ? image : null,
        playing: !!b.playing, title: String(b.title).slice(0, 128), artist: String(b.artist || '').slice(0, 128), album: show || db.prepare("SELECT 1 FROM tracks WHERE album_id=? AND path LIKE '%/_youtube/%'").get(+b.albumId || 0) ? '' : String(b.album || '').slice(0, 128),
        quality: String(b.quality || '').slice(0, 64), duration: +b.duration || 0, position: +b.position || 0, at: Date.now(),
        // Discord fetches the cover itself, so it needs a public URL with a temporary key
        cover: pub && show?.image ? `${pub}/api/podcast-art/${show.id}?k=${encodeURIComponent(scopedKey('p', show.id, req.user.session))}` : pub && b.albumId && db.prepare('SELECT cover FROM albums WHERE id=?').get(+b.albumId)?.cover ? `${pub}/api/cover/${+b.albumId}?k=${encodeURIComponent(scopedKey('c', b.albumId, req.user.session))}` : null,
        display: ['title', 'artist', 'app'].includes(b.display) ? b.display : 'artist',
        discord: b.discord !== false, share: !!b.share, trackId: +b.trackId || null, albumId: +b.albumId || null,
      };
    }
    // phone plays, PC is idle: the idle PC must not wipe the status (a stopped / empty report only counts from the device that owns it)
    const cur = nowPlaying.get(uid), owner = npOwner.get(uid);
    const ownerLive = cur && cur.playing && owner && owner !== req.user.session && Date.now() - cur.at < Math.max(0, (cur.duration - cur.position) * 1000) + 60000;
    if (ownerLive && !(state && state.playing)) return { ok: true, ignored: true };
    npOwner.set(uid, req.user.session);
    nowPlaying.set(uid, state);
    const forDiscord = state?.discord ? { ...state, jam: jamOf(uid) } : null; // shared with friends only: Discord hears nothing
    for (const res of listeners.get(uid) || []) res.write(`data: ${JSON.stringify(forDiscord)}\n\n`);
    return { ok: true };
  });
  // lets the settings page show whether a Discord helper is connected and whether updates arrive
  // the phone app sets the Discord status itself: it needs the application id and a public cover link (Discord fetches the image)
  api.get('/discord/phone', async (req, reply) => {
    const pub = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
    const albumId = +req.query.album || 0;
    const has = albumId && db.prepare('SELECT cover FROM albums WHERE id=?').get(albumId)?.cover;
    return { appId: String(getSetting('discord_client_id', process.env.DISCORD_CLIENT_ID || '') || ''), cover: pub && has ? `${pub}/api/cover/${albumId}?k=${encodeURIComponent(scopedKey('c', albumId, req.user.session))}` : '' };
  });
  api.get('/now-playing/status', async (req) => ({ bridges: listeners.get(req.user.id)?.size || 0, bridgeVersion: Math.min(0, 0) || Math.min(...[...(listeners.get(req.user.id) || [])].map((r) => r.cv || 1), 99), latestVersion: COMPANION_VERSION, last: nowPlaying.get(req.user.id)?.at || null, publicUrl: !!process.env.PUBLIC_URL?.startsWith('https://') }));
  api.get('/now-playing/stream', (req, reply) => {
    const uid = req.user.id;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(`data: ${JSON.stringify(nowPlaying.get(uid)?.discord ? { ...nowPlaying.get(uid), jam: jamOf(uid) } : null)}\n\n`);
    if (!listeners.has(uid)) listeners.set(uid, new Set());
    res.cv = +req.query.cv || 1; // helper version (old helpers send none)
    listeners.get(uid).add(res);
    const ka = setInterval(() => res.write(': ka\n\n'), 25000);
    res.on('close', () => { clearInterval(ka); listeners.get(uid)?.delete(res); });
  });

  // admin settings
  api.get('/admin/settings', { preHandler: adminOnly }, async () => ({ lease_days: +getSetting('lease_days', 30), scan_minutes: +getSetting('scan_minutes', 0), disk_warn_gb: +getSetting('disk_warn_gb', 250), discord_client_id: getSetting('discord_client_id', process.env.DISCORD_CLIENT_ID || ''), spotify_client_id: getSetting('spotify_client_id', ''), spotify_secret_set: !!getSetting('spotify_client_secret', ''), tidal_client_id: getSetting('tidal_client_id', ''), tidal_scopes: getSetting('tidal_scopes', 'user.read collection.read playlists.read') }));
  api.put('/admin/settings', { preHandler: adminOnly }, async (req) => {
    const { lease_days, scan_minutes, disk_warn_gb } = req.body || {};
    for (const [k, re] of [['spotify_client_id', /^[a-f0-9]{32}$|^$/i], ['tidal_client_id', /^[A-Za-z0-9_-]{8,64}$|^$/], ['tidal_scopes', /^[a-z_.]+( [a-z_.]+){0,8}$/]]) {
      if (typeof req.body?.[k] === 'string' && re.test(req.body[k].trim())) setSetting(k, req.body[k].trim());
    }
    if (typeof req.body?.spotify_client_secret === 'string' && /^([a-f0-9]{32})?$/i.test(req.body.spotify_client_secret.trim()) && req.body.spotify_client_secret.trim()) setSetting('spotify_client_secret', req.body.spotify_client_secret.trim());
    if (typeof req.body?.discord_client_id === 'string' && /^([0-9]{15,25})?$/.test(req.body.discord_client_id.trim())) setSetting('discord_client_id', req.body.discord_client_id.trim());
    if (disk_warn_gb) { setSetting('disk_warn_gb', Math.min(Math.max(+disk_warn_gb, 1), 100000)); checkDisk().catch(() => {}); }
    if (lease_days) setSetting('lease_days', Math.min(Math.max(+lease_days, 1), 365));
    if (scan_minutes !== undefined) setSetting('scan_minutes', Math.max(+scan_minutes, 0));
    scheduleScan();
    return { ok: true };
  });
}, { prefix: '/api' });

// ---- static PWA ----
if (fs.existsSync(WEB_DIR)) {
  // hashed files never change: cache them for a year; the .br/.gz copies are made at build time (web/precompress.mjs)
  await app.register(fastifyStatic, {
    root: WEB_DIR,
    preCompressed: true,
    setHeaders(res, p) {
      if (/[\\/]assets[\\/]/.test(p)) res.header('Cache-Control', 'public, max-age=31536000, immutable');
      else res.header('Cache-Control', 'no-cache');
    },
  });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
    return reply.sendFile('index.html');
  });
}

// ---- periodic rescan ----
let timer;
// the file watcher reports every new, changed, replaced and deleted file by itself, so there is no timed full walk any more:
// one check right after the start (catches what happened while the server was off) and the manual "scan" button
if (getSetting('scan_minutes_v3', '') !== '1') {
  db.prepare("INSERT INTO settings(key,value) VALUES('scan_minutes_v3','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
  db.prepare("INSERT INTO settings(key,value) VALUES('scan_minutes','0') ON CONFLICT(key) DO UPDATE SET value='0'").run();
}
function scheduleScan() {
  clearInterval(timer);
  const m = +getSetting('scan_minutes', 0);
  if (m > 0) timer = setInterval(() => scanLibrary().catch(() => {}), m * 60e3);
}
scheduleScan();
startLidarrWorker((r) => { for (const u of db.prepare("SELECT id FROM users WHERE role='admin'").all()) notify(u.id, { type: 'import_failed', title: `${r.artist}: ${r.title}`, body: r.reason || 'importFailed', link: '/library/downloads' }); });
startMonitors();
startMonthly();
if (lidarrConfigured) startCharts(); // without a way to fetch songs the chart playlists would stay empty
startLoudness();

process.on('unhandledRejection', (e) => console.error(JSON.stringify({ t: new Date().toISOString(), event: 'unhandled_rejection', msg: String(e?.stack || e).slice(0, 500) })));
process.on('uncaughtException', (e) => console.error(JSON.stringify({ t: new Date().toISOString(), event: 'uncaught_exception', msg: String(e?.stack || e).slice(0, 500) })));

await app.listen({ port: PORT, host: process.env.HOST || '0.0.0.0' });
console.log(`Auralis listening on :${PORT}  music=${MUSIC_DIR}`);
// first the app answers, then only what changed while it was off is looked at (a full scan only for a brand new, empty library)
const seenAt = +getSetting('seen_at', 0) || Date.now() - 24 * 3600e3;
setTimeout(() => {
  const empty = !db.prepare('SELECT 1 FROM tracks LIMIT 1').get();
  (empty ? scanLibrary() : checkSince(seenAt - 5 * 60e3)).then(() => {
    setSetting('seen_at', String(Date.now()));
    setInterval(() => setSetting('seen_at', String(Date.now())), 60e3);
  }).catch((e) => console.warn('start check failed', e.message));
}, 45e3);
startVideoWorker();
startFinder();
startSmartlib();
// music copied into the upload folder or the library (also over the network share) is picked up on its own: only the changed files and
// folders are looked at (new ones read, replaced ones swapped, deleted ones removed); the full walk is just a slow safety net
{
  const files = new Set(), dirs = new Set();
  let timer = null;
  const ignore = (f) => !f || /(^|[\\/])(_finder|_videos)([\\/]|$)/.test(f) || /\.(part|tmp|crdownload|jpg|jpeg|png|webp|nfo|txt|db)$/i.test(f);
  const AUDIO = /\.(mp3|flac|m4a|ogg|opus|wav|aac|wma|aif|aiff|wv|ape|mka)$/i;
  const flush = async () => {
    if (scanState.running) { timer = setTimeout(flush, 30e3); return; } // try again when the running scan is done
    const f = [...files], d = [...dirs];
    files.clear(); dirs.clear();
    await scanChanged(f, d).catch(() => {});
  };
  // one watch per FOLDER only. Node's recursive watch also watches every single file, which hit the system limit (about 30 000) with a big library
  // and silently stopped noticing new music
  const watchers = new Map(); // folder -> FSWatcher
  let full_ = false;
  const skip = (name) => name.startsWith('.') || name === '_finder' || name === '_videos';
  const drop = (dir) => { for (const [d, w] of watchers) if (d === dir || d.startsWith(dir + path.sep)) { try { w.close(); } catch { /* closed */ } watchers.delete(d); } };
  const touched = (dir, name) => {
    if (ignore(name)) return;
    const file = path.join(dir, name);
    let st = null;
    try { st = fs.statSync(file); } catch { /* deleted or moved */ }
    if (st?.isDirectory()) { if (skip(name)) return; watchTree(file).catch(() => {}); dirs.add(file); }
    else if (AUDIO.test(name)) files.add(file);
    else if (!st && watchers.has(file)) { drop(file); dirs.add(file); } // a whole folder was removed
    else return;
    clearTimeout(timer);
    timer = setTimeout(flush, 30e3); // a copy in progress is finished by then
  };
  async function watchTree(dir) {
    if (watchers.has(dir) || full_) return;
    try {
      const w = fs.watch(dir, (_ev, name) => { if (name) touched(dir, String(name)); });
      w.on('error', () => drop(dir));
      watchers.set(dir, w);
    } catch (e) {
      if (e.code === 'ENOSPC') { full_ = true; console.warn(`file watch limit reached after ${watchers.size} folders: raise fs.inotify.max_user_watches`); }
      return;
    }
    let entries = [];
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) if (e.isDirectory() && !skip(e.name)) await watchTree(path.join(dir, e.name));
  }
  (async () => {
    for (const dir of [UPLOAD_DIR, MUSIC_DIR]) await watchTree(dir);
    console.log(`watching ${watchers.size} folders for new music`);
  })().catch((e) => console.warn('file watch not available', e.message));
}
