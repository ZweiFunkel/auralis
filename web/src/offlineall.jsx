import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { useApp, useToast } from './store.js';
import { downloadTrack, listOffline, removeOffline } from './offline.js';

const SYNC_KEY = 'auralis.sync';
const readSync = () => { try { return JSON.parse(localStorage.getItem(SYNC_KEY) || '{}'); } catch { return {}; } };
const writeSync = (o) => { try { localStorage.setItem(SYNC_KEY, JSON.stringify(o)); } catch { /* private mode */ } };

const usable = (tracks) => (tracks || []).filter((t) => t && !t.missing && t.id);
const limitBytes = () => useApp.getState().settings.offlineLimitMB * 1024 ** 2;

// downloads every track that is not on this device yet; stops quietly when the storage limit is reached
async function fetchMissing(tracks, onStep, cancelled) {
  const have = new Set((await listOffline()).map((m) => m.id));
  const todo = usable(tracks).filter((t) => !have.has(t.id));
  let done = 0;
  for (const t of todo) {
    if (cancelled()) return { done, total: todo.length, stopped: 'cancel' };
    try { await downloadTrack(t, limitBytes()); } catch (e) {
      if (e.message === 'storage limit') return { done, total: todo.length, stopped: 'limit' };
      if (!navigator.onLine) return { done, total: todo.length, stopped: 'offline' };
      // a single broken file must not stop the rest
    }
    done++;
    onStep?.(done, todo.length);
  }
  return { done, total: todo.length, stopped: null };
}

// "Download all" for an album / playlist / liked songs, with an optional "keep up to date"
export function DownloadAll({ tracks, syncKey }) {
  const lang = useApp((s) => s.settings.lang);
  const L = (de, en) => (lang === 'de' ? de : en);
  const toast = useToast((s) => s.show);
  const [have, setHave] = useState(new Set());
  const [prog, setProg] = useState(null); // { done, total }
  const [sync, setSync] = useState(!!readSync()[syncKey]);
  const cancel = useRef(false);
  const list = usable(tracks);
  const refresh = () => listOffline().then((l) => setHave(new Set(l.map((m) => m.id))));
  useEffect(() => { refresh(); }, [tracks]);

  // quiet: the automatic check on opening a kept list says nothing
  const run = async (quiet) => {
    cancel.current = false;
    setProg({ done: 0, total: list.filter((t) => !have.has(t.id)).length });
    const r = await fetchMissing(list, (done, total) => setProg({ done, total }), () => cancel.current);
    setProg(null);
    await refresh();
    if (quiet === true) return;
    if (r.stopped === 'limit') toast(limitBytes() ? L('Speicherlimit erreicht – in den Einstellungen erhöhen', 'Storage limit reached – raise it in settings') : L('Der Speicher dieses Geräts/Browsers ist voll', 'This device/browser storage is full'));
    else if (r.stopped === 'offline') toast(L('Keine Verbindung', 'No connection'));
    else if (r.stopped !== 'cancel' && r.total > 0) toast(L('Heruntergeladen', 'Downloaded'));
  };
  const toggleSync = () => {
    const s = readSync();
    if (s[syncKey]) delete s[syncKey]; else s[syncKey] = 1;
    writeSync(s); setSync(!!s[syncKey]);
    if (s[syncKey]) run();
  };
  // a synced list downloads what is new whenever it is opened
  useEffect(() => { if (sync && list.length && !prog) run(true); }, [sync, list.length]);

  if (!list.length) return null;
  const missing = list.filter((t) => !have.has(t.id)).length;
  if (prog) {
    return (
      <>
        <span className="chip on">{L('Lädt', 'Downloading')} {prog.done}/{prog.total}</span>
        <button className="chip" onClick={() => { cancel.current = true; }}>{L('Abbrechen', 'Cancel')}</button>
      </>
    );
  }
  return (
    <>
      {missing > 0
        ? <button className="chip" onClick={run}>{L(`Alle herunterladen (${missing})`, `Download all (${missing})`)}</button>
        : <button className="chip on" onClick={async () => { if (confirm(L('Downloads dieser Liste von diesem Gerät entfernen?', 'Remove this list\'s downloads from this device?'))) { for (const t of list) await removeOffline(t.id); if (sync) toggleSync(); refresh(); } }}>{L('Heruntergeladen ✓ – entfernen', 'Downloaded ✓ – remove')}</button>}
      <button className={`chip ${sync ? 'on' : ''}`} aria-pressed={sync} onClick={toggleSync}>{L('Aktuell halten', 'Keep up to date')}</button>
    </>
  );
}

// after sign-in: lists marked "keep up to date" fetch what is new
export async function runSync() {
  if (!navigator.onLine) return;
  const s = readSync();
  for (const key of Object.keys(s)) {
    try {
      const [kind, id] = key.split(':');
      const tracks = kind === 'liked' ? await api('/likes') : kind === 'pl' ? (await api(`/playlists/${id}`)).tracks : kind === 'al' ? (await api(`/albums/${id}`)).tracks : [];
      const r = await fetchMissing(tracks, null, () => false);
      if (r.stopped === 'limit' || r.stopped === 'offline') break;
    } catch { /* playlist deleted or network: skip */ }
  }
}
