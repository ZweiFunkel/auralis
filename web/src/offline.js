// Encrypted offline storage.
// - AES-GCM key is generated per device as a NON-EXTRACTABLE CryptoKey and lives in IndexedDB; raw key bytes are never readable by JS.
// - Tracks are stored only as ciphertext. They are decrypted into memory just for playback.
// - A server-issued lease (default 30 days) must be valid; expired or revoked leases make the cache unplayable / wipe it.
// This is deterrence, not true DRM: it stops casual saving / file copying, not a determined person with a recorder.
import { createStore, get, set, del, keys, getMany } from 'idb-keyval';
import { api, getToken } from './api.js';

const store = createStore('auralis-offline', 'kv');
const DEVICE_KEY = 'auralis.device';

export function deviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch { return 'ephemeral-' + Math.random().toString(16).slice(2).padEnd(24, '0'); }
}

let keyPromise = null; // one creation at a time: two first downloads must not each make a key and lose one of them
function cryptoKey() {
  if (!keyPromise) keyPromise = (async () => {
    let k = await get('key', store);
    if (!k) {
      k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await set('key', k, store);
    }
    return k;
  })().catch((e) => { keyPromise = null; throw e; });
  return keyPromise;
}

const trackKey = (id) => `trk:${id}`;

// ---- where the encrypted songs live: the browser's own storage (default) or a folder the user picked ----
// Only the ciphertext goes into the folder (file "<id>.aur": iv + mime + AES-GCM data). The key never leaves this device's browser storage
// (non-extractable), so copied files are useless anywhere else. Moving to another place moves every song; nothing is left behind.
export const folderSupported = () => typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
let folderCache; // undefined = not read yet
async function folderHandle() { if (folderCache === undefined) folderCache = (await get('folder', store)) || null; return folderCache; }
async function granted(h, ask = false) {
  if (!h) return false;
  try {
    const o = { mode: 'readwrite' };
    let p = await h.queryPermission(o);
    if (p !== 'granted' && ask) p = await h.requestPermission(o);
    return p === 'granted';
  } catch { return false; }
}
async function audioDir(h, create = false) { return h.getDirectoryHandle('Auralis', { create }); }
const enc = new TextEncoder(), dec = new TextDecoder();
function packFile(rec) {
  const mime = enc.encode(rec.mime || 'audio/mpeg');
  const data = new Uint8Array(rec.data);
  const out = new Uint8Array(3 + 12 + 1 + mime.length + data.length);
  out.set([0x41, 0x55, 1], 0); out.set(rec.iv, 3); out[15] = mime.length; out.set(mime, 16); out.set(data, 16 + mime.length);
  return out;
}
function unpackFile(buf) {
  const b = new Uint8Array(buf);
  if (b[0] !== 0x41 || b[1] !== 0x55) return null;
  const ml = b[15];
  return { iv: b.slice(3, 15), mime: dec.decode(b.slice(16, 16 + ml)), data: b.slice(16 + ml).buffer };
}
async function fileWrite(h, id, rec) {
  const f = await (await audioDir(h, true)).getFileHandle(`${id}.aur`, { create: true });
  const w = await f.createWritable();
  try { await w.write(packFile(rec)); await w.close(); } catch (e) { try { await w.abort(); } catch { /* closed */ } throw e; }
}
async function fileRead(h, id) {
  try { return unpackFile(await (await (await (await audioDir(h)).getFileHandle(`${id}.aur`)).getFile()).arrayBuffer()); } catch { return null; }
}
async function fileDel(h, id) { try { await (await audioDir(h)).removeEntry(`${id}.aur`); } catch { /* not there */ } }

// the song record from wherever it is: browser storage, the current folder, or the previous folder of an unfinished move
async function readAudio(id) {
  const r = await get(trackKey(id), store);
  if (r) return r;
  for (const k of ['folder', 'folder_prev']) {
    const h = k === 'folder' ? await folderHandle() : await get('folder_prev', store);
    if (h && (await granted(h))) { const f = await fileRead(h, id); if (f) return f; }
  }
  return null;
}
async function writeAudio(id, rec) {
  const h = await folderHandle();
  if (h) {
    if (!(await granted(h))) throw new Error('storage folder locked');
    await fileWrite(h, id, rec);
    await del(trackKey(id), store);
  } else await set(trackKey(id), rec, store);
}
async function deleteAudio(id) {
  await del(trackKey(id), store);
  for (const k of ['folder', 'folder_prev']) {
    const h = k === 'folder' ? await folderHandle() : await get('folder_prev', store);
    if (h && (await granted(h))) await fileDel(h, id);
  }
}

// { supported, name, state: 'none' (browser storage) | 'ok' | 'locked' (folder needs permission again after a restart), moving }
export async function folderInfo() {
  const h = await folderHandle();
  const prev = await get('folder_prev', store);
  return { supported: folderSupported(), name: h?.name || null, state: !h ? 'none' : (await granted(h)) ? 'ok' : 'locked', moving: !!prev };
}
export async function unlockFolder() { const h = await folderHandle(); return granted(h, true); }

// newHandle = a directory handle, or null for "back into the browser storage". Every song is copied, checked, and only then removed from where it was.
export async function moveStorage(newHandle, onProgress = () => {}) {
  const old = await folderHandle();
  if (newHandle && old && (await old.isSameEntry(newHandle))) return { moved: 0, failed: 0 };
  if (newHandle && !(await granted(newHandle, true))) throw new Error('permission denied');
  if (old && !(await granted(old, true))) throw new Error('permission denied');
  const prevOld = await get('folder_prev', store);
  if (!prevOld && old) await set('folder_prev', old, store); // unfinished moves can be read from here
  if (newHandle) { await audioDir(newHandle, true); await set('folder', newHandle, store); } else await del('folder', store);
  folderCache = newHandle || null;
  const metas = await listOffline();
  let moved = 0, failed = 0;
  const src = [old, prevOld].filter(Boolean);
  for (const m of metas) {
    onProgress(moved + failed, metas.length);
    try {
      let rec = await get(trackKey(m.id), store);
      let from = 'idb';
      if (!rec) for (const h of src) { rec = await fileRead(h, m.id); if (rec) { from = h; break; } }
      if (!rec) { if (newHandle && (await fileRead(newHandle, m.id))) { moved++; continue; } failed++; continue; }
      if (newHandle) {
        await fileWrite(newHandle, m.id, rec);
        const back = await fileRead(newHandle, m.id);
        if (!back || back.data.byteLength !== rec.data.byteLength) throw new Error('verify');
        if (from === 'idb') await del(trackKey(m.id), store); else if (!(await from.isSameEntry(newHandle))) await fileDel(from, m.id); // never delete the copy that was just written
      } else {
        await set(trackKey(m.id), rec, store);
        if (from !== 'idb') await fileDel(from, m.id);
      }
      moved++;
    } catch { failed++; }
  }
  onProgress(metas.length, metas.length);
  if (!failed) await del('folder_prev', store); // everything is in the new place
  return { moved, failed };
}

export async function lease() { return (await get('lease', store)) || null; }
const leaseValid = async () => { const l = await lease(); return !!l && l.exp > Date.now(); };

export async function refreshLease() {
  try {
    const l = await api('/offline/license', { method: 'POST', body: { deviceId: deviceId(), name: navigator.userAgent.slice(0, 80) } });
    await set('lease', l, store);
    return l;
  } catch (e) {
    if (e.data?.revoked) await wipeOffline();
    return null;
  }
}

export async function wipeOffline() {
  for (const k of await keys(store)) if (String(k).startsWith('trk:') || String(k).startsWith('meta:')) await del(k, store);
  for (const k of ['folder', 'folder_prev']) {
    const h = await get(k, store);
    if (h && (await granted(h))) { try { const d = await audioDir(h); for await (const [name] of d.entries()) if (name.endsWith('.aur')) await d.removeEntry(name); } catch { /* no folder yet */ } }
  }
  await del('lease', store);
}

export async function isOffline(id) { return !!(await get(`meta:${id}`, store)); }

export async function listOffline() {
  const ks = (await keys(store)).filter((k) => String(k).startsWith('meta:'));
  return (await getMany(ks, store)).filter(Boolean).sort((a, b) => b.savedAt - a.savedAt);
}

export async function offlineUsage() {
  const list = await listOffline();
  return list.reduce((s, m) => s + (m.bytes || 0), 0);
}

export async function downloadTrack(track, limitBytes) {
  if (!getToken()) throw new Error('not signed in');
  try {
    const st = JSON.parse(localStorage.getItem('auralis.settings') || '{}');
    if (!st.cellularDl && navigator.connection?.type === 'cellular') throw Object.assign(new Error(st.lang === 'en' ? 'Downloads over mobile data are off (Settings, Storage)' : 'Downloads über mobile Daten sind aus (Einstellungen, Speicher)'), { cellular: true });
  } catch (e) { if (e.cellular) throw e; }
  if (!(await leaseValid())) await refreshLease();
  if (!(await leaseValid())) throw new Error('no offline license');
  if (limitBytes && (await offlineUsage()) + (track.size || 0) > limitBytes) throw new Error('storage limit');
  const res = await api(`/offline/${track.id}`, { raw: true, headers: { 'X-Device-Id': deviceId() } });
  if (!res.ok) throw new Error('download failed');
  const mime = res.headers.get('X-Audio-Mime') || 'audio/mpeg';
  const plain = await res.arrayBuffer();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cryptoKey(), plain);
  try {
    await writeAudio(track.id, { iv, data, mime });
    await set(`meta:${track.id}`, { ...track, bytes: data.byteLength, savedAt: Date.now() }, store);
  } catch (e) { // the browser's own quota is full
    if (e?.name === 'QuotaExceededError') throw new Error('storage limit');
    throw e;
  }
  navigator.storage?.persist?.();
}

export async function removeOffline(id) {
  await deleteAudio(id);
  await del(`meta:${id}`, store);
}

// returns a short-lived blob URL; caller must revoke it when the track is done
export async function offlineBlobUrl(id) {
  if (!(await leaseValid())) return null;
  const rec = await readAudio(id);
  if (!rec) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, await cryptoKey(), rec.data);
    return URL.createObjectURL(new Blob([plain], { type: rec.mime }));
  } catch { return null; }
}
