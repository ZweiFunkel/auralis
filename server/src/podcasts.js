// Podcasts from RSS feeds. A feed is read once for everybody who subscribed to it, again in the background once an hour (only
// if it changed: ETag / Last-Modified). Episodes are played straight from their source, handed through the server.
// Also owns the table of listening positions (podcast episodes here, audiobook albums in hoerbuecher.js).
import { db } from './db.js';
import { verifyMediaKey } from './auth.js';
import { safeFetch, proxyMedia } from './remote.js';
import { notify } from './notify.js';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { verifyScopedKey } from './auth.js';
import { DATA_DIR } from './db.js';

db.exec(`CREATE TABLE IF NOT EXISTS podcast_feeds(id INTEGER PRIMARY KEY, url TEXT UNIQUE NOT NULL, title TEXT, author TEXT, image TEXT,
  etag TEXT, modified TEXT, fetched INTEGER NOT NULL DEFAULT 0, error TEXT)`);
db.exec(`CREATE TABLE IF NOT EXISTS podcast_episodes(id INTEGER PRIMARY KEY, feed_id INTEGER NOT NULL REFERENCES podcast_feeds(id) ON DELETE CASCADE,
  guid TEXT NOT NULL, title TEXT NOT NULL, summary TEXT, url TEXT NOT NULL, duration INTEGER, published INTEGER NOT NULL, UNIQUE(feed_id, guid))`);
db.exec('CREATE INDEX IF NOT EXISTS podcast_episodes_date ON podcast_episodes(feed_id, published DESC)');
db.exec(`CREATE TABLE IF NOT EXISTS podcast_subs(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  feed_id INTEGER NOT NULL REFERENCES podcast_feeds(id) ON DELETE CASCADE, PRIMARY KEY(user_id, feed_id))`);
db.exec(`CREATE TABLE IF NOT EXISTS listen_progress(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL,
  ref TEXT NOT NULL, position REAL NOT NULL, done INTEGER NOT NULL DEFAULT 0, ts INTEGER NOT NULL, PRIMARY KEY(user_id, kind, ref))`);

const MAX_FEED = 15 * 1048576, KEEP = 300, PAGE = 50;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => (e[0] === '#'
  ? String.fromCodePoint(Math.min(0x10ffff, parseInt(e.slice(e[1] === 'x' || e[1] === 'X' ? 2 : 1), e[1] === 'x' || e[1] === 'X' ? 16 : 10) || 32))
  : ENTITIES[e.toLowerCase()] ?? m));
function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  if (!m) return '';
  const cdata = m[1].match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return (cdata ? cdata[1] : decode(m[1])).trim();
}
const attr = (xml, name, a) => decode(xml.match(new RegExp(`<${name}\\s[^>]*?\\b${a}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, 'i'))?.[2] || '');
const plain = (s, n) => decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, n);
const seconds = (s) => (s ? s.split(':').reduce((t, p) => t * 60 + (parseFloat(p) || 0), 0) | 0 : null);
const https = (u) => (u ? u.replace(/^http:\/\//i, 'https://') : null); // the page's security rules only load pictures over https

export function parseFeed(xml) {
  const first = xml.search(/<item[\s>]/i);
  if (!/<rss[\s>]|<rdf:RDF/i.test(xml.slice(0, 2000)) && first < 0) throw new Error('Das ist kein Podcast-Feed');
  const head = first < 0 ? xml : xml.slice(0, first);
  const episodes = [];
  const re = /<item[\s>][\s\S]*?<\/item>/gi;
  let m;
  while ((m = re.exec(xml)) && episodes.length < KEEP) {
    const it = m[0];
    const url = attr(it, 'enclosure', 'url');
    if (!url) continue;
    episodes.push({
      guid: (tag(it, 'guid') || url).slice(0, 500), title: plain(tag(it, 'title'), 250) || 'Folge', url,
      summary: plain(tag(it, 'itunes:summary') || tag(it, 'description'), 500),
      duration: seconds(tag(it, 'itunes:duration')), published: Date.parse(tag(it, 'pubDate')) || 0,
    });
  }
  return { title: plain(tag(head, 'title'), 200) || 'Podcast', author: plain(tag(head, 'itunes:author'), 120),
    image: https(attr(head, 'itunes:image', 'href') || tag(tag(head, 'image'), 'url')) || null, episodes };
}

async function readText(res) {
  const chunks = [];
  let size = 0;
  for await (const c of res.body) {
    size += c.length;
    if (size > MAX_FEED) break; // newest episodes come first: the rest of a huge feed is not needed
    chunks.push(c);
  }
  const buf = Buffer.concat(chunks);
  const enc = buf.subarray(0, 200).toString('latin1').match(/encoding\s*=\s*["']([\w-]+)["']/i)?.[1] || 'utf-8';
  try { return new TextDecoder(enc).decode(buf); } catch { return buf.toString('utf8'); }
}

const upsert = db.prepare(`INSERT INTO podcast_episodes(feed_id,guid,title,summary,url,duration,published) VALUES(?,?,?,?,?,?,?)
  ON CONFLICT(feed_id,guid) DO UPDATE SET title=excluded.title, summary=excluded.summary, url=excluded.url, duration=excluded.duration`);

async function refresh(feed) {
  const headers = {};
  if (feed.etag) headers['If-None-Match'] = feed.etag;
  if (feed.modified) headers['If-Modified-Since'] = feed.modified;
  const res = await safeFetch(feed.url, { headers, signal: AbortSignal.timeout(20000) });
  if (res.status === 304) { db.prepare('UPDATE podcast_feeds SET fetched=?, error=NULL WHERE id=?').run(Date.now(), feed.id); return; }
  if (!res.ok) throw new Error(`Feed antwortet mit ${res.status}`);
  const f = parseFeed(await readText(res));
  const known = new Set(db.prepare('SELECT guid FROM podcast_episodes WHERE feed_id=?').pluck().all(feed.id));
  const added = known.size ? f.episodes.filter((e) => !known.has(e.guid) && e.published > Date.now() - 7 * 86400e3) : [];
  db.transaction(() => {
    for (const e of f.episodes) upsert.run(feed.id, e.guid, e.title, e.summary, e.url, e.duration, e.published);
    db.prepare('UPDATE podcast_feeds SET title=?, author=?, image=?, etag=?, modified=?, fetched=?, error=NULL WHERE id=?')
      .run(f.title, f.author, f.image, res.headers.get('etag'), res.headers.get('last-modified'), Date.now(), feed.id);
  })();
  if (added.length) {
    for (const s of db.prepare('SELECT user_id FROM podcast_subs WHERE feed_id=?').all(feed.id)) {
      notify(s.user_id, { type: 'podcast_new', title: `Neue Folge: ${f.title}`, body: added[0].title, link: '/podcasts' });
    }
  }
}

let refreshing = false;
async function refreshDue() {
  if (refreshing) return;
  refreshing = true;
  try {
    const due = db.prepare(`SELECT * FROM podcast_feeds f WHERE fetched < ? AND EXISTS(SELECT 1 FROM podcast_subs s WHERE s.feed_id=f.id)
      ORDER BY fetched LIMIT 4`).all(Date.now() - 3600e3);
    for (const f of due) {
      try { await refresh(f); } catch (e) { db.prepare('UPDATE podcast_feeds SET fetched=?, error=? WHERE id=?').run(Date.now(), String(e.message).slice(0, 200), f.id); }
    }
  } finally { refreshing = false; }
}

const searched = new Map(); // term -> { at, results }
async function search(term) {
  const hit = searched.get(term);
  if (hit && Date.now() - hit.at < 3600e3) return hit.results;
  const res = await fetch(`https://itunes.apple.com/search?media=podcast&limit=15&country=de&term=${encodeURIComponent(term)}`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`search ${res.status}`);
  const results = (await res.json()).results.filter((r) => r.feedUrl).map((r) => ({ title: r.collectionName, author: r.artistName, url: r.feedUrl, image: r.artworkUrl100 || null }));
  if (searched.size > 100) searched.clear();
  searched.set(term, { at: Date.now(), results });
  return results;
}

// the German podcast charts (Apple's public list: Spotify offers neither its charts nor the audio), kept for six hours
let top = { at: 0, results: [] };
async function charts() {
  if (Date.now() - top.at < 6 * 3600e3) return top.results;
  const json = async (url) => { const r = await fetch(url, { signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error(`charts ${r.status}`); return r.json(); };
  const ids = (await json('https://rss.marketingtools.apple.com/api/v2/de/podcasts/top/50/podcasts.json')).feed.results.map((r) => r.id);
  const found = new Map((await json(`https://itunes.apple.com/lookup?country=de&entity=podcast&id=${ids.join(',')}`)).results.map((r) => [String(r.collectionId), r]));
  const results = ids.map((id) => found.get(String(id))).filter((r) => r?.feedUrl)
    .map((r) => ({ title: r.collectionName, author: r.artistName, url: r.feedUrl, image: r.artworkUrl600 || r.artworkUrl100 || null }));
  top = { at: Date.now(), results };
  return results;
}

const EPISODE = `SELECT e.id, e.title, e.summary, e.duration, e.published, f.id AS feed_id, f.title AS feed, f.image,
  p.position, p.done FROM podcast_episodes e JOIN podcast_feeds f ON f.id=e.feed_id
  LEFT JOIN listen_progress p ON p.user_id=@u AND p.kind='podcast' AND p.ref=CAST(e.id AS TEXT)`;

export function podcastRoutes(api) {
  setInterval(() => refreshDue().catch((e) => console.warn('podcasts', e.message)), 5 * 60e3);

  api.get('/podcasts', async (req) => ({
    feeds: db.prepare(`SELECT f.id, f.title, f.author, f.image, f.error, (SELECT MAX(published) FROM podcast_episodes WHERE feed_id=f.id) AS latest
      FROM podcast_subs s JOIN podcast_feeds f ON f.id=s.feed_id WHERE s.user_id=? ORDER BY latest DESC`).all(req.user.id),
    latest: db.prepare(`${EPISODE} WHERE e.feed_id IN (SELECT feed_id FROM podcast_subs WHERE user_id=@u) ORDER BY e.published DESC LIMIT 25`).all({ u: req.user.id }),
  }));

  api.get('/podcasts/top', async (req) => {
    const mine = new Set(db.prepare('SELECT f.url FROM podcast_subs s JOIN podcast_feeds f ON f.id=s.feed_id WHERE s.user_id=?').pluck().all(req.user.id));
    const list = await charts().catch((e) => { console.warn('podcast charts', e.message); return top.results; });
    return { results: list.filter((r) => !mine.has(r.url)) };
  });

  api.get('/podcasts/search', async (req, reply) => {
    const q = String(req.query?.q || '').trim().slice(0, 100);
    if (q.length < 2) return { results: [] };
    try { return { results: await search(q.toLowerCase()) }; } catch { return reply.code(502).send({ error: 'Podcast-Suche antwortet gerade nicht' }); }
  });

  api.post('/podcasts/subscribe', async (req, reply) => {
    const url = String(req.body?.url || '').trim().slice(0, 1000);
    if (!/^https?:\/\//i.test(url)) return reply.code(400).send({ error: 'Gib eine Feed-Adresse an, die mit http beginnt' });
    let feed = db.prepare('SELECT * FROM podcast_feeds WHERE url=?').get(url);
    if (!feed) {
      const id = db.prepare('INSERT INTO podcast_feeds(url) VALUES(?)').run(url).lastInsertRowid;
      feed = db.prepare('SELECT * FROM podcast_feeds WHERE id=?').get(id);
    }
    if (!feed.title) {
      try { await refresh(feed); } catch (e) {
        db.prepare('DELETE FROM podcast_feeds WHERE id=? AND title IS NULL').run(feed.id);
        return reply.code(400).send({ error: `Feed nicht lesbar: ${String(e.message).slice(0, 120)}` });
      }
    }
    db.prepare('INSERT OR IGNORE INTO podcast_subs(user_id,feed_id) VALUES(?,?)').run(req.user.id, feed.id);
    return { id: feed.id };
  });

  api.delete('/podcasts/:id', async (req) => {
    db.prepare('DELETE FROM podcast_subs WHERE user_id=? AND feed_id=?').run(req.user.id, +req.params.id);
    db.prepare('DELETE FROM podcast_feeds WHERE id=? AND NOT EXISTS(SELECT 1 FROM podcast_subs WHERE feed_id=?)').run(+req.params.id, +req.params.id);
    return { ok: true };
  });

  api.get('/podcasts/:id/episodes', async (req) => {
    const offset = Math.max(0, +req.query.offset || 0);
    const rows = db.prepare(`${EPISODE} WHERE e.feed_id=@f ORDER BY e.published DESC LIMIT ${PAGE + 1} OFFSET @o`).all({ u: req.user.id, f: +req.params.id, o: offset });
    return { episodes: rows.slice(0, PAGE), more: rows.length > PAGE };
  });

  api.put('/listen/progress', async (req, reply) => {
    const { kind, ref, position, done } = req.body || {};
    if (kind !== 'podcast' || !/^[\w-]{1,80}$/.test(String(ref)) || !(position >= 0)) return reply.code(400).send({ error: 'bad request' });
    db.prepare(`INSERT INTO listen_progress(user_id,kind,ref,position,done,ts) VALUES(?,?,?,?,?,?)
      ON CONFLICT(user_id,kind,ref) DO UPDATE SET position=excluded.position, done=excluded.done, ts=excluded.ts`)
      .run(req.user.id, kind, String(ref), +position, done ? 1 : 0, Date.now());
    return { ok: true };
  });
}

// outside the signed-in API: an <audio> element cannot send headers, it carries the short-lived media key instead
export function podcastMedia(app) {
  // the show's picture from our own address, small: Discord cannot take every podcast host's link or a 3000 px file
  const ART = path.join(DATA_DIR, 'podcast-art');
  app.get('/api/podcast-art/:id', async (req, reply) => {
    if (!verifyScopedKey(req.query.k, 'p', req.params.id)) return reply.code(401).send();
    const feed = db.prepare('SELECT id, image FROM podcast_feeds WHERE id=?').get(+req.params.id);
    if (!feed?.image) return reply.code(404).send();
    const out = path.join(ART, `${feed.id}.jpg`);
    if (!fs.existsSync(out)) {
      try {
        const res = await safeFetch(feed.image, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) return reply.code(502).send();
        const data = Buffer.from(await res.arrayBuffer());
        if (data.length > 20 * 1048576) return reply.code(502).send();
        fs.mkdirSync(ART, { recursive: true });
        const src = `${out}.src`;
        fs.writeFileSync(src, data);
        await new Promise((ok, no) => execFile('ffmpeg', ['-v', 'error', '-y', '-protocol_whitelist', 'file', '-i', src, '-vf', 'scale=512:512:force_original_aspect_ratio=increase,crop=512:512', '-frames:v', '1', '-f', 'image2', `${out}.tmp`], { timeout: 20000 }, (e) => (e ? no(e) : ok())));
        fs.renameSync(`${out}.tmp`, out);
        fs.rmSync(src, { force: true });
      } catch (e) { console.warn('podcast art', e.message); return reply.code(502).send(); }
    }
    return reply.header('Content-Type', 'image/jpeg').header('Cache-Control', 'private, max-age=86400').send(fs.createReadStream(out));
  });
  app.get('/api/podcast-audio/:id', async (req, reply) => {
    if (!verifyMediaKey(req.query.k)) return reply.code(401).send({ error: 'unauthorized' });
    const e = db.prepare('SELECT url FROM podcast_episodes WHERE id=?').get(+req.params.id);
    if (!e) return reply.code(404).send({ error: 'not found' });
    return proxyMedia(req, reply, (headers, signal) => safeFetch(e.url, { headers, signal }));
  });
}
