// Listening sample (30 s) of one song as a link that can be shared, e.g. into Discord.
//  - the link is /s/<token>: unguessable, expires, can be revoked by its owner
//  - link-preview robots (Discord, Telegram, ...) get a small page with title, cover and the 30 s clip
//  - a person who opens the link only sees "Anmelden": no title, no cover, no link into the app
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { db, DATA_DIR } from './db.js';
import { resolve as publicLinks } from './share.js';

db.exec('CREATE TABLE IF NOT EXISTS share_samples(token TEXT PRIMARY KEY, track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL)');

const DIR = path.join(DATA_DIR, 'samples');
try { db.exec('ALTER TABLE share_samples ADD COLUMN link TEXT'); } catch { /* already there */ }
try { fs.mkdirSync(DIR, { recursive: true }); } catch { /* read-only: no samples */ }
const DAYS = 30;
const CLIP = 30; // seconds
const BOT = /(Discordbot|Twitterbot|facebookexternalhit|Slackbot|TelegramBot|WhatsApp|Mastodon|Bluesky|embedly|SkypeUriPreview|Signal|iMessage|LinkedInBot)/i;
const TOKEN = /^[A-Za-z0-9_-]{11,16}$/; // 16 = older links

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pub = () => (process.env.PUBLIC_URL || '').replace(/\/$/, '');

// expired links and their clips go away
function purge() {
  const gone = db.prepare('SELECT token FROM share_samples WHERE expires < ?').all(Date.now());
  for (const r of gone) { try { fs.unlinkSync(path.join(DIR, `${r.token}.mp3`)); } catch { /* none */ } }
  db.prepare('DELETE FROM share_samples WHERE expires < ?').run(Date.now());
}
purge();
setInterval(purge, 6 * 3600e3).unref();

const making = new Map(); // token -> promise, so two robots at once make the clip only once
let running = 0;
function makeClip(token, track) {
  const out = path.join(DIR, `${token}.mp3`);
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (making.has(token)) return making.get(token);
  if (running >= 2) return Promise.reject(Object.assign(new Error('busy'), { busy: true }));
  running++;
  const dur = track.duration || 0;
  const start = dur > CLIP * 2 ? Math.round(dur * 0.3) : 0; // from the first third on: usually the chorus, not the intro
  const p = new Promise((resolve, reject) => {
    const tmp = `${out}.part`;
    const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-ss', String(start), '-t', String(CLIP), '-i', track.path, '-vn', '-map_metadata', '-1',
      '-af', `afade=t=in:d=0.4,afade=t=out:st=${CLIP - 2}:d=2`, '-c:a', 'libmp3lame', '-b:a', '128k', '-f', 'mp3', tmp]);
    const kill = setTimeout(() => ff.kill('SIGKILL'), 60e3);
    ff.on('error', (e) => { clearTimeout(kill); reject(e); });
    ff.on('close', (code) => {
      clearTimeout(kill);
      if (code === 0 && fs.existsSync(tmp)) { fs.renameSync(tmp, out); resolve(out); } else { try { fs.unlinkSync(tmp); } catch { /* none */ } reject(new Error('ffmpeg failed')); }
    });
  }).finally(() => { running--; making.delete(token); });
  making.set(token, p);
  return p;
}

const find = (token) => {
  if (!TOKEN.test(String(token))) return null;
  return db.prepare('SELECT s.token, s.link, t.id, t.title, t.path, t.duration, t.album_id, ar.name AS artist, al.title AS album, al.cover FROM share_samples s JOIN tracks t ON t.id=s.track_id LEFT JOIN artists ar ON ar.id=t.artist_id LEFT JOIN albums al ON al.id=t.album_id WHERE s.token=? AND s.expires > ?').get(token, Date.now()) || null;
};

const GATE = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Anmelden</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0b;color:#ddd;font:16px system-ui}a{display:inline-block;margin-top:14px;padding:10px 22px;border-radius:99px;background:#1ed760;color:#000;text-decoration:none;font-weight:600}div{text-align:center}</style></head>
<body><div><h1 style="font-weight:600;margin:0">Anmelden</h1><a href="/">Anmelden</a></div></body></html>`;

export function sampleRoutes(app, api) {
  // the owner makes a link
  api.post('/share/sample', async (req, reply) => {
    const id = +req.body?.trackId;
    const t = db.prepare('SELECT id FROM tracks WHERE id=?').get(id);
    if (!t) return reply.code(404).send({ error: 'not found' });
    if (!pub()) return reply.code(400).send({ error: 'PUBLIC_URL fehlt' });
    // at most 30 links per person and day
    const n = db.prepare('SELECT COUNT(*) c FROM share_samples WHERE user_id=? AND created > ?').get(req.user.id, Date.now() - 86400e3).c;
    if (n >= 30) return reply.code(429).send({ error: 'Heute schon viele Links erstellt' });
    // the title of the embed in Discord links here: a public page of the song (Deezer/Spotify), not this server
    let link = null;
    try {
      const m = db.prepare('SELECT t.title, t.isrc, ar.name AS artist FROM tracks t JOIN artists ar ON ar.id=t.artist_id WHERE t.id=?').get(id);
      const r = m && await publicLinks('track', m.artist, m.title, m.isrc);
      link = r && (r.exact ? r.spotify : /\/track\//.test(r.deezer || '') ? r.deezer : null);
    } catch { /* no public link: the title links to the sign-in page */ }
    const token = crypto.randomBytes(8).toString('base64url') // 11 characters: short in the chat, 64 bits are plenty for a 30-day link;
    db.prepare('INSERT INTO share_samples(token,track_id,user_id,created,expires,link) VALUES(?,?,?,?,?,?)').run(token, id, req.user.id, Date.now(), Date.now() + DAYS * 86400e3, link);
    const info = db.prepare('SELECT t.title, ar.name AS artist FROM tracks t LEFT JOIN artists ar ON ar.id=t.artist_id WHERE t.id=?').get(id);
    return { url: `${pub()}/s/${token}`, days: DAYS, title: info?.artist ? `${info.title} – ${info.artist}` : info?.title || '' };
  });
  api.delete('/share/sample/:token', async (req, reply) => {
    const r = db.prepare('SELECT token, user_id FROM share_samples WHERE token=?').get(String(req.params.token));
    if (!r || (r.user_id !== req.user.id && req.user.role !== 'admin')) return reply.code(404).send({ error: 'not found' });
    db.prepare('DELETE FROM share_samples WHERE token=?').run(r.token);
    try { fs.unlinkSync(path.join(DIR, `${r.token}.mp3`)); } catch { /* none */ }
    return { ok: true };
  });

  // the public side (no sign-in): everything is looked up by the token
  app.get('/s/:token', async (req, reply) => {
    reply.header('Cache-Control', 'no-store').header('X-Robots-Tag', 'noindex, nofollow').type('text/html; charset=utf-8');
    const s = find(req.params.token);
    if (!s || !BOT.test(req.headers['user-agent'] || '')) return reply.send(GATE); // people (and wrong links) only see the sign-in
    const base = `${pub()}/s/${s.token}`;
    const title = s.title; // like Spotify: the song as title, artist and album underneath
    return reply.send(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta property="og:type" content="music.song">${s.link ? `<meta property="og:url" content="${esc(s.link)}">` : ''}<meta property="og:site_name" content="Auralis · Hörprobe"><meta name="theme-color" content="#1ed760"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc([s.artist, s.album].filter(Boolean).join(' · ') || `Hörprobe (${CLIP} s)`)}">
${s.cover ? `<meta property="og:image" content="${base}/cover.jpg"><meta name="twitter:card" content="summary">` : ''}
<meta property="og:audio" content="${base}/audio.mp3"><meta property="og:audio:secure_url" content="${base}/audio.mp3"><meta property="og:audio:type" content="audio/mpeg"></head><body></body></html>`);
  });
  app.get('/s/:token/cover.jpg', async (req, reply) => {
    const s = find(req.params.token);
    if (!s?.cover || !fs.existsSync(s.cover)) return reply.code(404).send();
    const ext = path.extname(s.cover).toLowerCase();
    return reply.header('Content-Type', ext === '.png' ? 'image/png' : 'image/jpeg').header('Cache-Control', 'public, max-age=86400').send(fs.createReadStream(s.cover));
  });
  app.get('/s/:token/audio.mp3', async (req, reply) => {
    const s = find(req.params.token);
    if (!s || !fs.existsSync(s.path)) return reply.code(404).send();
    try {
      const f = await makeClip(s.token, s);
      const st = fs.statSync(f);
      return reply.header('Content-Type', 'audio/mpeg').header('Content-Length', st.size).header('Cache-Control', 'public, max-age=86400').send(fs.createReadStream(f));
    } catch (e) {
      return reply.code(e.busy ? 503 : 500).header('Retry-After', '5').send();
    }
  });
}
