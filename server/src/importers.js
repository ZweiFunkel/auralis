import crypto from 'node:crypto';
import { importCollection } from './wanted.js';
import { createJob } from './importflow.js';

// ---------------- CSV / JSON file parsing ----------------
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  const s = text.replace(/^﻿/, '');
  const delim = (s.split('\n')[0].match(/;/g) || []).length > (s.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

const COLS = {
  title: ['track name', 'trackname', 'track', 'title', 'song', 'song name', 'name'],
  artist: ['artist name(s)', 'artist name', 'artist names', 'artistname', 'artists', 'artist', 'album artist name(s)'],
  album: ['album name', 'albumname', 'album'],
  isrc: ['isrc'],
  duration: ['duration (ms)', 'duration_ms', 'duration ms', 'duration'],
};

function tracksFromCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (names) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } return -1; };
  const c = Object.fromEntries(Object.entries(COLS).map(([k, v]) => [k, col(v)]));
  if (c.title < 0 || c.artist < 0) throw new Error('CSV needs title and artist columns');
  return rows.slice(1).map((r) => {
    let d = c.duration >= 0 ? parseFloat(r[c.duration]) : NaN;
    if (d > 10000) d /= 1000; // ms -> s
    return {
      title: r[c.title], artist: (r[c.artist] || '').split(';')[0], album: c.album >= 0 ? r[c.album] : null,
      isrc: c.isrc >= 0 ? r[c.isrc] : null, duration: isFinite(d) ? d : null,
    };
  }).filter((t) => t.title && t.artist);
}

// Spotify "download your data" JSON: YourLibrary.json {tracks:[{artist,album,track}]}, Playlist1.json {playlists:[{name,items:[{track:{trackName,artistName,albumName}}]}]}
function fromSpotifyExport(j) {
  const out = { likes: [], playlists: [] };
  for (const t of j.tracks || []) out.likes.push({ title: t.track, artist: t.artist, album: t.album });
  for (const p of j.playlists || []) {
    out.playlists.push({
      name: p.name,
      tracks: (p.items || []).map((i) => i.track).filter(Boolean).map((t) => ({ title: t.trackName, artist: t.artistName, album: t.albumName })),
    });
  }
  return out;
}

// kind: 'liked' | 'playlist'
export function importFile(userId, { source, kind, name, text }) {
  const src = ['spotify', 'tidal'].includes(source) ? source : 'file';
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const j = JSON.parse(trimmed);
    const data = fromSpotifyExport(Array.isArray(j) ? { tracks: j } : j);
    return importCollection(userId, data, src);
  }
  const tracks = tracksFromCsv(text);
  if (!tracks.length) throw new Error('no tracks found');
  const data = kind === 'liked' ? { likes: tracks } : { playlists: [{ name: name || 'Import', tracks }] };
  return importCollection(userId, data, src);
}

// ---------------- Spotify OAuth (PKCE) ----------------
export const pendingAuth = new Map(); // state -> { userId, verifier, clientId, redirect, ts }
export { jobs } from './importflow.js';
export const b64u = (b) => b.toString('base64url');

export function spotifyStart(userId, clientId, origin) {
  const verifier = b64u(crypto.randomBytes(48));
  const state = b64u(crypto.randomBytes(18));
  const redirect = `${(process.env.PUBLIC_URL || origin).replace(/\/$/, '')}/api/import/spotify/callback`;
  for (const [k, v] of pendingAuth) if (Date.now() - v.ts > 10 * 60e3) pendingAuth.delete(k);
  pendingAuth.set(state, { userId, verifier, clientId, redirect, ts: Date.now() });
  const p = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirect, state,
    scope: 'user-library-read playlist-read-private playlist-read-collaborative',
    code_challenge_method: 'S256', code_challenge: b64u(crypto.createHash('sha256').update(verifier).digest()),
  });
  return { url: `https://accounts.spotify.com/authorize?${p}`, redirect };
}

export async function spotifyCallback(state, code) {
  const a = pendingAuth.get(state);
  if (!a || a.provider === 'tidal' || !code) throw new Error('invalid or expired state');
  pendingAuth.delete(state);
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: a.redirect, client_id: a.clientId, code_verifier: a.verifier }),
  });
  if (!res.ok) throw new Error(`Spotify token: ${res.status}`);
  const { access_token } = await res.json();
  return createJob(a.userId, 'spotify', access_token, adapter);
}

async function sp(token, url) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(url.startsWith('http') ? url : `https://api.spotify.com/v1${url}`, { headers: { Authorization: `Bearer ${token}` } });
    if (r.status === 429) { await new Promise((x) => setTimeout(x, (+r.headers.get('retry-after') || 2) * 1000 + 250)); continue; }
    if (r.status === 403) throw Object.assign(new Error('Spotify verweigert den Zugriff (403): Spotify erlaubt Entwickler-Apps seit 2026 nur noch, wenn der App-Besitzer Premium hat und du im Spotify-Dashboard als Nutzer eingetragen bist. Nutze stattdessen den Datei-Import unten (Exportify: exportify.net, dort Playlists oder Liked Songs als CSV exportieren).'), { status: 403 });
    if (!r.ok) throw Object.assign(new Error(`Spotify ${r.status} bei ${String(url).replace('https://api.spotify.com/v1', '').split('?')[0]}`), { status: r.status });
    return r.json();
  }
  throw new Error('Spotify rate limit');
}

async function* pages(token, first) {
  let next = first;
  while (next) { const p = await sp(token, next); yield p; next = p.next; }
}

const mapTrack = (t) => t && !t.is_local && t.name && t.artists?.length
  ? { title: t.name, artist: t.artists[0].name, album: t.album?.name, isrc: t.external_ids?.isrc, duration: t.duration_ms / 1000 } : null;

const adapter = {
  async overview(token) {
    const liked = await sp(token, '/me/tracks?limit=1');
    const playlists = [];
    for await (const p of pages(token, '/me/playlists?limit=50')) {
      for (const pl of p.items) if (pl) playlists.push({ id: pl.id, name: pl.name, count: pl.tracks?.total ?? pl.items?.total ?? null, owner: pl.owner?.display_name || null, image: pl.images?.[0]?.url || null });
    }
    return { liked: { count: liked.total ?? null }, playlists };
  },
  async liked(token, progress) {
    const out = [];
    for await (const p of pages(token, '/me/tracks?limit=50')) { out.push(...p.items.map((i) => mapTrack(i.track)).filter(Boolean)); progress(out.length); }
    return out;
  },
  async playlist(token, pl, progress) {
    // newer API versions renamed /tracks to /items: try the new one first and fall back
    let first = `/playlists/${pl.id}/items?limit=100`;
    try { await sp(token, first); } catch (e) { if (e.status === 404 || e.status === 400) first = `/playlists/${pl.id}/tracks?limit=100`; else throw e; }
    const out = [];
    for await (const p of pages(token, first)) { out.push(...p.items.map((it) => mapTrack(it.track || it.item)).filter(Boolean)); progress(out.length); }
    return out;
  },
};
