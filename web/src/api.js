const TOKEN_KEY = 'auralis.token';
let mediaKeyCache = { key: null, exp: 0 };

export const getToken = () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } };
export const setToken = (t) => {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* private mode */ }
  mediaKeyCache = { key: null, exp: 0 };
};

export async function api(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
  const h = { ...headers };
  const token = getToken();
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined && !(body instanceof FormData)) h['Content-Type'] = 'application/json';
  const res = await fetch(`/api${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  if (raw) return res;
  if (res.status === 401 && token) { setToken(null); window.dispatchEvent(new Event('auralis:logout')); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status, data });
  return data;
}

// media key: short-lived, session-bound. <audio>/<img>/Cast devices cannot send auth headers.
export async function ensureMediaKey(force = false) {
  if (!force && mediaKeyCache.key && mediaKeyCache.exp > Date.now() + 10 * 60e3) return mediaKeyCache.key;
  try {
    // a slow or hanging server must not stall the song change: after 6 s the key we still have is used
    const { key } = await Promise.race([api('/media-key'), new Promise((_, no) => setTimeout(() => no(new Error('media key timeout')), 6000))]);
    mediaKeyCache = { key, exp: +key.split('.')[1] };
    return key;
  } catch (e) {
    if (mediaKeyCache.key && mediaKeyCache.exp > Date.now() + 30e3) return mediaKeyCache.key;
    throw e;
  }
}

export const mediaKeyNow = () => mediaKeyCache.key;

// "auto": full quality on Wi-Fi / cable, less on mobile data or when the browser asks to save data
export function resolveQuality(q) {
  if (q !== 'auto') return q || 'original';
  const c = typeof navigator !== 'undefined' ? navigator.connection : null;
  if (!c) return 'original';
  if (c.saveData || ['slow-2g', '2g'].includes(c.effectiveType)) return 'low';
  if (c.effectiveType === '3g') return 'mid';
  if (c.type === 'cellular') return 'high';
  return 'original';
}

export function streamUrl(id, quality = 'original') {
  quality = resolveQuality(quality);
  const q = quality && quality !== 'original' ? `&q=${quality}` : '';
  return `${location.origin}/api/stream/${id}?k=${encodeURIComponent(mediaKeyCache.key || '')}${q}`;
}

export const videoUrl = (id) => `/api/video/${id}?k=${encodeURIComponent(mediaKeyCache.key || '')}`;
export const artistImageUrl = (id, size) => {
  const s = typeof size === 'number' ? (size <= 96 ? 192 : size <= 200 ? 400 : 0) : size === '100%' ? 400 : 0;
  return `/api/artist-image/${id}?k=${encodeURIComponent(mediaKeyCache.key || '')}${s ? `&s=${s}` : ''}`;
};
export const playlistImageUrl = (id) => `/api/playlist-image/${id}?k=${encodeURIComponent(mediaKeyCache.key || '')}`;
export const avatarUrl = (id, v) => `/api/avatar/${id}?v=${v || 0}&k=${encodeURIComponent(mediaKeyCache.key || '')}`;
// centre-crop to a square JPEG (profile / playlist pictures)
export async function squareJpeg(file, side = 512) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(bmp.width, bmp.height);
  const c = document.createElement('canvas');
  c.width = c.height = side;
  c.getContext('2d').drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, side, side);
  return c.toDataURL('image/jpeg', 0.85);
}
// size (px, or '100%' for grid cards): small covers come as small files (192 / 400 px), big ones in full
export const podcastUrl = (episodeId) => `${location.origin}/api/podcast-audio/${episodeId}?k=${encodeURIComponent(mediaKeyCache.key || '')}`;

export const coverUrl = (albumId, size) => {
  if (typeof albumId === 'string' && albumId.startsWith('http')) return albumId; // podcasts bring their own picture
  const s = typeof size === 'number' ? (size <= 96 ? 192 : size <= 200 ? 400 : 0) : size === '100%' ? 400 : 0;
  return `/api/cover/${albumId}?k=${encodeURIComponent(mediaKeyCache.key || '')}${s ? `&s=${s}` : ''}`;
};

export const fmtTime = (s) => {
  if (!isFinite(s) || s < 0) return '0:00';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

export const fmtBytes = (b) => {
  if (b < 1024 ** 2) return `${Math.round(b / 1024)} KB`;
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  return `${(b / 1024 ** 3).toFixed(2)} GB`;
};

// path -> last answer: pages open instantly and refresh in the background, also after the app was closed
const KEPT = 'auralis.pages';
const who = () => (getToken() || '').slice(-16); // what one account saw is not shown to another
const pages = new Map((() => { try { const k = JSON.parse(localStorage.getItem(KEPT)); return k.who === who() ? k.pages : []; } catch { return []; } })());
let keeping = null;
export function remember(path, data) {
  pages.delete(path); pages.set(path, data); // newest last
  clearTimeout(keeping);
  keeping = setTimeout(() => {
    let size = 0;
    const out = [];
    for (const e of [...pages].reverse()) { const n = JSON.stringify(e).length; if (n > 150e3 || size + n > 1e6) continue; size += n; out.unshift(e); }
    try { localStorage.setItem(KEPT, JSON.stringify({ who: who(), pages: out })); } catch { /* storage full: then only in memory */ }
  }, 2000);
}
// signing out forgets them
window.addEventListener('auralis:logout', () => { clearTimeout(keeping); pages.clear(); try { localStorage.removeItem(KEPT); } catch { /* nothing kept */ } });
export const last = (path) => pages.get(path) ?? null;
export const forget = (path) => pages.delete(path);
