// Tidal import through the OFFICIAL API v2 (OAuth Authorization Code + PKCE). You need a free Tidal developer app (client id).
// BETA: endpoints and scopes follow TIDAL's published OpenAPI spec but were not verified against a real account yet.
// It only READS your favourites and playlists (metadata); songs that are missing are requested through Lidarr like for every other import.
import crypto from 'node:crypto';
import { createJob } from './importflow.js';
import { pendingAuth, b64u } from './importers.js';

const API = 'https://openapi.tidal.com/v2';
export const TIDAL_SCOPES = 'user.read collection.read playlists.read';

export function tidalStart(userId, clientId, origin, scope = TIDAL_SCOPES) {
  const verifier = b64u(crypto.randomBytes(48));
  const state = b64u(crypto.randomBytes(18));
  const redirect = `${(process.env.PUBLIC_URL || origin).replace(/\/$/, '')}/api/import/tidal/callback`;
  pendingAuth.set(state, { userId, verifier, clientId, redirect, ts: Date.now(), provider: 'tidal' });
  const p = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirect, state, scope,
    code_challenge_method: 'S256', code_challenge: b64u(crypto.createHash('sha256').update(verifier).digest()),
  });
  return { url: `https://login.tidal.com/authorize?${p}`, redirect };
}

export async function tidalCallback(state, code) {
  const a = pendingAuth.get(state);
  if (!a || a.provider !== 'tidal' || !code) throw new Error('invalid or expired state');
  pendingAuth.delete(state);
  const res = await fetch('https://auth.tidal.com/v1/oauth2/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: a.redirect, client_id: a.clientId, code_verifier: a.verifier }),
  });
  if (!res.ok) throw new Error(`Tidal token: ${res.status}`);
  const { access_token } = await res.json();
  return createJob(a.userId, 'tidal', access_token, adapter);
}

const seconds = (d) => {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(d || '');
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : null;
};
const cc = () => process.env.TIDAL_COUNTRY || 'DE';

async function get(token, url) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(url.startsWith('http') ? url : `${API}${url}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.api+json' } });
    if (r.status === 429) { await new Promise((x) => setTimeout(x, (+r.headers.get('retry-after') || 2) * 1000 + 250)); continue; }
    if (!r.ok) {
      const body = (await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 220);
      throw Object.assign(new Error(`Tidal ${r.status} bei ${String(url).replace(API, '').split('?')[0]}: ${body || r.statusText}`), { status: r.status });
    }
    return r.json();
  }
  throw new Error('Tidal rate limit');
}

async function* pages(token, first) {
  let next = first;
  while (next) { const p = await get(token, next); yield p; next = p.links?.next || null; }
}

// JSON:API: tracks sit in "included"; artist and album names are separate included resources
function tracksOf(page) {
  const inc = new Map((page.included || []).map((x) => [`${x.type}:${x.id}`, x]));
  const out = [];
  for (const x of page.included || []) {
    if (x.type !== 'tracks') continue;
    const at = x.attributes || {};
    const ar = x.relationships?.artists?.data?.[0];
    const al = x.relationships?.albums?.data?.[0];
    const artist = ar && inc.get(`artists:${ar.id}`)?.attributes?.name;
    const album = al && inc.get(`albums:${al.id}`)?.attributes?.title;
    if (at.title && artist) out.push({ id: String(x.id), title: at.title, artist, album, isrc: at.isrc, duration: seconds(at.duration) });
  }
  return out;
}

const INC = 'include=items,items.artists,items.albums';

const adapter = {
  async overview(token) {
    // favourites: the first page tells us if the API reports a total
    const first = await get(token, `/userCollectionTracks/me/relationships/items?countryCode=${cc()}&${INC}`);
    const total = first.meta?.total ?? first.meta?.totalItems ?? null;
    const playlists = [];
    try {
      for await (const p of pages(token, `/userCollectionPlaylists/me/relationships/items?countryCode=${cc()}&include=items`)) {
        for (const x of p.included || []) {
          if (x.type === 'playlists') playlists.push({ id: String(x.id), name: x.attributes?.name || 'Tidal', count: x.attributes?.numberOfItems ?? x.attributes?.numberOfTracks ?? null });
        }
      }
    } catch (e) { return { liked: { count: total }, playlists: [], note: `Playlists konnten nicht gelesen werden: ${e.message}` }; }
    return { liked: { count: total }, playlists };
  },
  async liked(token, progress) {
    const out = [];
    const added = new Map(); // when each favourite was added, if the API tells us
    for await (const p of pages(token, `/userCollectionTracks/me/relationships/items?countryCode=${cc()}&${INC}`)) {
      for (const d of p.data || []) if (d.meta?.addedAt) added.set(String(d.id), d.meta.addedAt);
      out.push(...tracksOf(p));
      progress(out.length);
    }
    // Tidal shows favourites newest first: sort that way whenever the dates are known, otherwise keep the API order
    if (added.size) out.sort((a, b) => String(added.get(b.id) || '').localeCompare(String(added.get(a.id) || '')));
    return out;
  },
  async playlist(token, pl, progress) {
    const out = [];
    for await (const p of pages(token, `/playlists/${pl.id}/relationships/items?countryCode=${cc()}&${INC}`)) { out.push(...tracksOf(p)); progress(out.length); }
    return out;
  },
};
