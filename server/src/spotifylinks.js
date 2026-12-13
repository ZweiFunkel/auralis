// Import without Spotify's developer API: the user copies the song links from their own Spotify app (select songs, Ctrl+C) and pastes them here.
// Title and artist come from Spotify's public embed pages, which need no login, no app and no Premium.
import crypto from 'node:crypto';
import { db } from './db.js';
import { importCollection } from './wanted.js';

db.exec('CREATE TABLE IF NOT EXISTS spotify_meta(id TEXT PRIMARY KEY, title TEXT NOT NULL, artist TEXT NOT NULL, ts INTEGER NOT NULL)');
const getMeta = db.prepare('SELECT title, artist FROM spotify_meta WHERE id=?');
const putMeta = db.prepare('INSERT OR REPLACE INTO spotify_meta(id,title,artist,ts) VALUES(?,?,?,?)');

const ID = '([A-Za-z0-9]{22})';
const TRACK_RE = new RegExp(`(?:spotify:track:|open\\.spotify\\.com/(?:intl-[a-z-]+/)?track/)${ID}`, 'g');
const LIST_RE = new RegExp(`(?:spotify:(playlist|album):|open\\.spotify\\.com/(?:intl-[a-z-]+/)?(playlist|album)/)${ID}`, 'g');

const UA = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36' };
async function entity(kind, id) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`https://open.spotify.com/embed/${kind}/${id}`, { headers: UA, signal: AbortSignal.timeout(15000) });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(String(r.status));
      const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(await r.text());
      return m ? JSON.parse(m[1])?.props?.pageProps?.state?.data?.entity || null : null;
    } catch { await new Promise((ok) => setTimeout(ok, 800 * (i + 1))); }
  }
  return null;
}

export function extractLinks(text) {
  const tracks = [...new Set([...String(text).matchAll(TRACK_RE)].map((m) => m[1]))];
  const lists = [...new Map([...String(text).matchAll(LIST_RE)].map((m) => [m[3], m[1] || m[2]])).entries()].map(([id, kind]) => ({ id, kind }));
  return { tracks, lists };
}

const jobs = new Map(); // id -> { userId, state, done, total, stats, error, ts }

// A plain list copied from Amazon Music (or anywhere): rows of title/artist(/album/duration), as one line each or as one value per line.
// order: 'title-artist' | 'artist-title' for lines like "A - B"; tabs and the multi-line row layout are detected on their own.
const DUR = /^\d{1,2}:\d{2}(?::\d{2})?$/;
const JUNK = /^(e|explicit|explizit|hd|ultra hd|\d+|\u2026|\u2022|\u00b7|\.\.\.|play|more|mehr|download|heruntergeladen|titel|k\u00fcnstler|album|dauer|title|artist|duration)$/i;
export function parseList(text, order = 'title-artist') {
  const lines = String(text).replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const out = [];
  const push = (title, artist) => { title = String(title || '').trim(); artist = String(artist || '').trim(); if (title && artist && !JUNK.test(title) && !JUNK.test(artist)) out.push({ title, artist }); };
  const durations = lines.filter((l) => DUR.test(l)).length;
  if (durations >= Math.max(3, lines.length / 8)) { // one value per line, every row ends with its duration
    let row = [];
    for (const l of lines) {
      if (DUR.test(l)) { const f = row.filter((x) => !JUNK.test(x)); push(f[0], f[1]); row = []; } else row.push(l);
    }
    return out;
  }
  for (const l of lines) {
    if (l.includes('\t')) { const c = l.split('\t').map((x) => x.trim()).filter((x) => x && !DUR.test(x) && !JUNK.test(x)); push(...(order === 'artist-title' ? [c[1], c[0]] : [c[0], c[1]])); continue; }
    const m = /^(.+?)\s+[-\u2013\u2014]\s+(.+)$/.exec(l.replace(/^\d+[.)]\s+/, ''));
    if (m) push(...(order === 'artist-title' ? [m[2], m[1]] : [m[1], m[2]]));
  }
  return out;
}

export function startLinkImport(userId, { text, kind, name, format, order }) {
  if (format === 'list') {
    const list = parseList(text, order);
    if (!list.length) throw new Error('keine Songs in der Liste erkannt (Titel und Künstler je Zeile, z. B. "Titel - Künstler")');
    if (list.length > 20000) throw new Error('zu viele Zeilen auf einmal (max. 20000)');
    const id = crypto.randomBytes(9).toString('base64url');
    const job = { userId, state: 'running', done: 0, total: list.length, stats: null, error: null, ts: Date.now() };
    jobs.set(id, job);
    try {
      job.stats = { ...importCollection(userId, kind === 'liked' ? { likes: list } : { playlists: [{ name: name || 'Amazon Music', tracks: list }] }, 'file'), unresolved: 0, capped: false };
      job.done = job.total; job.state = 'done';
    } catch (e) { job.state = 'error'; job.error = e.message; }
    return id;
  }
  const { tracks, lists } = extractLinks(text);
  if (!tracks.length && !lists.length) throw new Error('keine Spotify-Links gefunden');
  if (tracks.length > 20000) throw new Error('zu viele Links auf einmal (max. 20000)');
  for (const [k, j] of jobs) if (Date.now() - j.ts > 3600e3) jobs.delete(k);
  const id = crypto.randomBytes(9).toString('base64url');
  const job = { userId, state: 'running', done: 0, total: tracks.length + lists.length, stats: null, error: null, ts: Date.now() };
  jobs.set(id, job);
  (async () => {
    const found = [];
    let miss = 0;
    const queue = [...tracks];
    const pos = new Map(tracks.map((x, i) => [x, i]));
    const worker = async () => {
      for (let id2; (id2 = queue.shift());) {
        let m = getMeta.get(id2);
        if (!m) {
          const e = await entity('track', id2);
          const artist = (e?.artists || []).map((a) => a.name).filter(Boolean).join(', ');
          if (e?.name && artist) { m = { title: e.name, artist }; putMeta.run(id2, m.title, m.artist, Date.now()); }
        }
        if (m) found.push({ order: pos.get(id2), title: m.title, artist: m.artist }); else miss++;
        job.done++;
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    found.sort((a, b) => a.order - b.order);
    const data = { likes: [], playlists: [] };
    if (found.length) {
      const list = found.map(({ title, artist }) => ({ title, artist }));
      if (kind === 'liked') data.likes = list; else data.playlists.push({ name: name || 'Spotify', tracks: list });
    }
    let capped = false;
    for (const l of lists) {
      const e = await entity(l.kind, l.id);
      const items = (e?.trackList || []).map((t) => ({ title: t.title, artist: t.subtitle })).filter((t) => t.title && t.artist);
      if (items.length) { data.playlists.push({ name: e.name || 'Spotify', tracks: items }); if (items.length >= 100) capped = true; } else miss++;
      job.done++;
    }
    if (!data.likes.length && !data.playlists.length) throw new Error('Spotify hat keine Songdaten geliefert');
    job.stats = { ...importCollection(userId, data, 'spotify'), unresolved: miss, capped };
    job.state = 'done';
  })().catch((e) => { job.state = 'error'; job.error = e.message; });
  return id;
}

// one link (track, playlist or album) -> what it is, without importing anything. Tracks: { kind:'track', title, artist, album }, lists: { kind:'playlist'|'album', name, tracks:[{title,artist}] }
export async function previewLink(text) {
  const { tracks, lists } = extractLinks(text);
  if (tracks.length) {
    const id = tracks[0];
    const e = await entity('track', id);
    const artist = (e?.artists || []).map((a) => a.name).filter(Boolean).join(', ');
    if (!e?.name || !artist) throw new Error('Spotify hat zu diesem Link keine Songdaten geliefert');
    putMeta.run(id, e.name, artist, Date.now());
    const sample = /mp3-preview\/([a-f0-9]{30,64})/.exec(e.audioPreview?.url || '')?.[1] || null;
    return { kind: 'track', sample, title: e.name, artist, album: e.albumOfTrack?.name || e.album?.name || null, cover: e.visualIdentity?.image?.at?.(-1)?.url || null };
  }
  if (lists.length) {
    const l = lists[0];
    const e = await entity(l.kind, l.id);
    const items = (e?.trackList || []).map((t) => ({ title: t.title, artist: t.subtitle, sample: /mp3-preview\/([a-f0-9]{30,64})/.exec(t.audioPreview?.url || '')?.[1] || null })).filter((t) => t.title && t.artist);
    if (!items.length) throw new Error('Spotify hat zu diesem Link keine Songs geliefert');
    return { kind: l.kind, name: e.name || 'Spotify', tracks: items, capped: items.length >= 100 };
  }
  throw new Error('kein Spotify-Link erkannt');
}

export const linkJob =(id, userId) => { const j = jobs.get(id); return j && j.userId === userId ? { state: j.state, done: j.done, total: j.total, stats: j.stats, error: j.error } : null; };
