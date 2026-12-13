// Import wizard for streaming services: sign in -> overview of what you have -> you pick what to take along -> import with per-item status.
// A provider "adapter" supplies: overview(token), liked(token, onProgress), playlist(token, playlist, onProgress). Tokens only live in memory.
import crypto from 'node:crypto';
import { importCollection } from './wanted.js';
import { processWanted } from './lidarr.js';
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR } from './db.js';

export const jobs = new Map();

export function createJob(userId, provider, token, adapter) {
  for (const [k, j] of jobs) if (Date.now() - j.ts > 6 * 3600e3) jobs.delete(k); // forget old ones (and their tokens)
  const id = crypto.randomBytes(9).toString('base64url');
  const job = { id, ts: Date.now(), userId, provider, adapter, token, status: 'loading', overview: null, items: [], stats: null, error: null };
  jobs.set(id, job);
  adapter.overview(token)
    .then((o) => { job.overview = o; job.status = 'ready'; })
    .catch((e) => fail(job, e));
  return id;
}

function fail(job, e) {
  job.status = 'error';
  job.error = e.message;
  job.token = null;
  console.error(JSON.stringify({ t: new Date().toISOString(), event: 'import_failed', provider: job.provider, msg: e.message }));
}

// what the browser may see: never the token
export const viewOf = (j) => ({
  id: j.id, provider: j.provider, status: j.status, overview: j.overview, stats: j.stats, error: j.error,
  items: j.items.map(({ key, name, kind, status, total, done, matched, missing, note }) => ({ key, name, kind, status, total, done, matched, missing, note })),
});

export function startJob(job, selection) {
  if (job.status !== 'ready') throw new Error('not ready');
  const lists = (job.overview.playlists || []).filter((p) => (selection.playlists || []).includes(p.id));
  job.items = [
    ...(selection.liked ? [{ key: 'liked', name: 'liked', kind: 'liked', status: 'wait', total: job.overview.liked?.count ?? null }] : []),
    ...lists.map((p) => ({ key: p.id, name: p.name, kind: 'playlist', status: 'wait', total: p.count ?? null })),
  ];
  if (!job.items.length) throw new Error('nothing selected');
  job.status = 'importing';
  run(job, lists).catch((e) => fail(job, e));
}

async function run(job, lists) {
  const startedAt = Date.now() + job.items.length * 1000; // first item = newest
  let itemIdx = 0;
  const totals = { items: job.items.length, tracks: 0, matched: 0, missing: 0, failed: 0 };
  for (const it of job.items) {
    it.status = 'run';
    try {
      const progress = (n) => { it.done = n; };
      let data;
      if (it.kind === 'liked') data = { likes: await job.adapter.liked(job.token, progress) };
      else {
        const pl = lists.find((p) => p.id === it.key);
        data = { playlists: [{ name: pl.name, tracks: await job.adapter.playlist(job.token, pl, progress) }] };
      }
      const st = importCollection(job.userId, data, job.provider, { at: startedAt - (itemIdx++) * 1000 });
      if (it.kind === 'playlist' && st.playlistIds?.[0]) savePlaylistImage(st.playlistIds[0], lists.find((p) => p.id === it.key)?.image).catch(() => {});
      Object.assign(it, { status: 'done', total: st.tracks, matched: st.matched, missing: st.missing });
      totals.tracks += st.tracks; totals.matched += st.matched; totals.missing += st.missing;
    } catch (e) {
      Object.assign(it, { status: 'error', note: String(e.message).slice(0, 220) });
      totals.failed++;
      console.error(JSON.stringify({ t: new Date().toISOString(), event: 'import_item_failed', provider: job.provider, item: it.key, msg: e.message }));
    }
  }
  job.stats = totals;
  job.status = 'done';
  job.token = null;
  processWanted().catch(() => {}); // ask Lidarr for what is missing
}

const IMAGE_HOSTS = ['scdn.co', 'spotifycdn.com', 'spotify.com', 'tidal.com'];
async function savePlaylistImage(playlistId, url) {
  if (!url) return;
  const u = new URL(url);
  if (u.protocol !== 'https:' || !IMAGE_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith('.' + h))) return; // only the providers' own image servers
  const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
  if (!r.ok || !(r.headers.get('content-type') || '').startsWith('image/')) return;
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 500 || buf.length > 3 * 1024 * 1024) return;
  const dir = path.join(DATA_DIR, 'playlists');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${playlistId}.img`);
  fs.writeFileSync(file, buf);
  db.prepare('UPDATE playlists SET image=? WHERE id=?').run(file, playlistId);
}
