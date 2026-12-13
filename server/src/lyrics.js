// Lyrics, local first: .lrc / .txt next to the file, then lyrics embedded in the file's tags, then LRCLIB as a last resort.
// Results are cached; an unreachable LRCLIB is reported as "unavailable" and never cached.
import fs from 'node:fs';
import { parseFile } from 'music-metadata';
import { db } from './db.js';

const UA = 'Auralis/0.1 (self-hosted music server)';
const clean = (s) => String(s)
  .replace(/\s*[([][^)\]]*\b(?:feat|ft|with)\b[^)\]]*[)\]]/gi, '')
  .replace(/\s*[([](?:explicit|clean|remaster(?:ed)?(?: \d{4})?|mono|stereo)[)\]]/gi, '')
  .replace(/\s[-–]\s(?:\d{4}\s)?(?:remaster(?:ed)?|mono|stereo|deluxe|radio edit|single version).*$/i, '')
  .trim();

const lrcTime = (ms) => {
  const t = Math.max(0, ms) / 1000;
  return `[${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}]`;
};

function fromSidecar(trackPath) {
  for (const ext of ['.lrc', '.txt']) {
    const f = trackPath.replace(/\.[^./\\]+$/, ext);
    try {
      if (fs.existsSync(f) && fs.statSync(f).size < 300 * 1024) {
        const text = fs.readFileSync(f, 'utf8');
        return /^\s*\[\d+:\d+/m.test(text) ? { synced: text, plain: null } : { synced: null, plain: text };
      }
    } catch { /* unreadable: ignore */ }
  }
  return null;
}

async function fromTags(trackPath) {
  try {
    const m = await parseFile(trackPath, { duration: false, skipCovers: true });
    const l = m.common.lyrics?.[0];
    if (!l) return null;
    if (typeof l === 'string') return { synced: null, plain: l };
    if (l.syncText?.length) return { synced: l.syncText.map((x) => `${lrcTime(x.timestamp ?? 0)}${x.text}`).join('\n'), plain: null };
    return l.text ? { synced: null, plain: l.text } : null;
  } catch { return null; }
}

async function fromLrclib(t) {
  const call = async (p) => fetch(`https://lrclib.net/api${p}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
  const title = clean(t.title);
  try {
    const get = new URLSearchParams({ artist_name: t.artist, track_name: title, album_name: t.album, duration: String(Math.round(t.duration || 0)) });
    let r = await call(`/get?${get}`);
    if (r.status >= 500) return 'unavailable';
    if (r.ok) { const j = await r.json(); if (j.syncedLyrics || j.plainLyrics) return { synced: j.syncedLyrics || null, plain: j.plainLyrics || null }; }
    // exact lookup missed: search by name and accept the closest duration
    r = await call(`/search?${new URLSearchParams({ track_name: title, artist_name: t.artist })}`);
    if (r.status >= 500) return 'unavailable';
    if (!r.ok) return null;
    const hits = (await r.json()).filter((x) => x.syncedLyrics || x.plainLyrics);
    const near = hits.filter((x) => !t.duration || Math.abs((x.duration || 0) - t.duration) <= 6).sort((a, b) => (b.syncedLyrics ? 1 : 0) - (a.syncedLyrics ? 1 : 0) || Math.abs(a.duration - t.duration) - Math.abs(b.duration - t.duration));
    const h = near[0];
    return h ? { synced: h.syncedLyrics || null, plain: h.plainLyrics || null } : null;
  } catch { return 'unavailable'; }
}

async function fromOvh(t) {
  try {
    const artist = String(t.artist).split(/[;,/]|\bfeat\b/i)[0].trim();
    const r = await fetch(`https://api.lyrics.ovh/v1/${encodeURIComponent(artist)}/${encodeURIComponent(clean(t.title))}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const text = String((await r.json()).lyrics || '').replace(/\r/g, '').trim();
    return text.length > 20 ? { synced: null, plain: text } : null;
  } catch { return null; }
}

export async function getLyrics(trackId, force = false) {
  const hit = db.prepare('SELECT synced, plain, fetched FROM lyrics WHERE track_id=?').get(trackId);
  if (hit && (hit.synced || hit.plain)) return { synced: hit.synced, plain: hit.plain };
  if (!force && hit && Date.now() - hit.fetched < 3 * 86400e3) return { synced: null, plain: null };
  const t = db.prepare('SELECT t.title, t.duration, t.path, ar.name AS artist, al.title AS album FROM tracks t JOIN artists ar ON ar.id=t.artist_id JOIN albums al ON al.id=t.album_id WHERE t.id=?').get(trackId);
  if (!t) return { synced: null, plain: null };

  let found = fromSidecar(t.path) || (await fromTags(t.path));
  let unavailable = false;
  if (!found && !/instrumental/i.test(t.title)) {
    const r = await fromLrclib(t);
    if (r === 'unavailable') unavailable = true; else found = r;
    // LRCLIB down or without a hit: try a second service (plain text, no timing)
    if (!found) { found = await fromOvh(t); if (found) unavailable = false; }
  }
  if (!unavailable) {
    db.prepare('INSERT INTO lyrics(track_id,synced,plain,fetched) VALUES(?,?,?,?) ON CONFLICT(track_id) DO UPDATE SET synced=excluded.synced, plain=excluded.plain, fetched=excluded.fetched')
      .run(trackId, found?.synced || null, found?.plain || null, Date.now());
  }
  return { synced: found?.synced || null, plain: found?.plain || null, unavailable };
}
