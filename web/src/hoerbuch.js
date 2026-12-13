// Remembering where you were in an audiobook or audio play (an album). The music player reports what it plays; what could not
// be sent (bad connection) is kept on the device and sent with the next report.
import { api } from './api.js';

const KEY = 'auralis.spoken.pending';
const music = new Set(); // albums the server said are music: no need to report them again
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
const write = (v) => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* storage full */ } };

async function send(trackId, position, albumId) {
  const r = await api('/spoken/progress', { method: 'PUT', body: { trackId, position } });
  if (r.spoken === false) music.add(albumId);
}

export function reportSpoken(track, position) {
  if (!track?.album_id || music.has(track.album_id) || !(position > 1)) return;
  const pending = read();
  send(track.id, position, track.album_id).then(() => {
    const now = read();
    delete now[track.album_id];
    write(now);
    for (const [albumId, p] of Object.entries(now)) send(p.trackId, p.position, +albumId).then(() => { const rest = read(); delete rest[albumId]; write(rest); }).catch(() => {});
  }).catch(() => write({ ...pending, [track.album_id]: { trackId: track.id, position } }));
}

export const isMusic = (albumId) => music.has(albumId);
export const forgetAlbum = (albumId) => music.delete(albumId); // after it was marked by hand
