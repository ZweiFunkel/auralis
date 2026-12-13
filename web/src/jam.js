// Jam: listen together. The host's queue/position is pushed to the server (SSE), guests mirror it; guests can suggest songs.
// (Restored from the deployed bundle after an accidental overwrite: behaviour is the same as before.)
import { api, getToken } from './api.js';
import { usePlayer, getEngine, useToast, useApp, prefetchTrack } from './store.js';
import { useJam } from './jamstore.js';
import { useConnect, leaveRemote } from './connect.js';

export { useJam };

let streamCtl = null, unsubHost = null, hostTimer = null, pushTimer = null, lastSentTrack = null;
let guestBusy = false, guestPending = null, lastSeek = 0, lastPlayingApplied = null, lastHost = null;
const toast = (m) => useToast.getState().show(m);

async function readStream(code, onEvent, signal) {
  const r = await fetch(`/api/jam/${code}/stream${useApp.getState().settings.jamAnon ? '?anon=1' : ''}`, { headers: { Authorization: `Bearer ${getToken()}` }, signal });
  if (!r.ok || !r.body) throw new Error(r.status === 404 ? 'Diesen Jam gibt es nicht (mehr)' : String(r.status));
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '', seen = Date.now();
  const watch = setInterval(() => { if (Date.now() - seen > 50000) try { reader.cancel(); } catch { /* ignore */ } }, 10000);
  signal.addEventListener('abort', () => clearInterval(watch), { once: true });
  for (;;) {
    const { value, done } = await reader.read();
    if (done) { clearInterval(watch); return; }
    seen = Date.now();
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = /^event: (.+)$/m.exec(block)?.[1], data = /^data: (.+)$/m.exec(block)?.[1];
      if (ev && data) try { onEvent(ev, JSON.parse(data)); } catch { /* ignore */ }
    }
  }
}

// ---- host: push queue + position ----
function pushState() {
  const j = useJam.getState();
  if (!j.code || !j.host) return;
  const p = usePlayer.getState();
  const from = Math.max(0, p.index - 5), to = Math.min(p.queue.length, p.index + 40);
  const curId = p.queue[p.index]?.id;
  const changed = lastSentTrack !== null && lastSentTrack !== curId;
  lastSentTrack = curId ?? null;
  api(`/jam/${j.code}/state`, { method: 'POST', body: { seq: Date.now(), queue: p.queue.slice(from, to), index: p.index - from, playing: p.playing, pos: changed ? 0 : getEngine().position || 0 } }).catch(() => {});
}
const pushSoon = () => { clearTimeout(pushTimer); pushTimer = setTimeout(pushState, 80); };

// ---- guest: mirror the host ----
// after a song change: catch up ONCE, and only when the song is really running. Seeking while it is still loading made it load again and again,
// which is what made switching songs in a Jam so slow
async function catchUp(id, pos, since, playing) {
  const mine = () => usePlayer.getState().queue[usePlayer.getState().index]?.id === id;
  if (!mine()) return;
  if (!playing) { getEngine().pause(); return; }
  const from = getEngine().position || 0;
  for (let i = 0; i < 20 && mine() && (getEngine().position || 0) <= from + 0.2; i++) await new Promise((r) => setTimeout(r, 250));
  if (!mine()) return;
  const want = pos + (Date.now() - since) / 1000;
  if (want - (getEngine().position || 0) > 2.5) { usePlayer.getState().seek(want); lastSeek = Date.now(); }
}
function onHostState(s) { guestPending = s; if (!guestBusy) drain(); }
async function drain() {
  guestBusy = true;
  try { while (guestPending) { const s = guestPending; guestPending = null; await applyState(s).catch(() => {}); } } finally { guestBusy = false; }
}
async function applyState(s) {
  const t = s.queue[s.index];
  if (!t) return;
  const upNext = s.queue[s.index + 1];
  if (upNext) setTimeout(() => prefetchTrack(upNext), 2500); // after the current song had its head start
  const pos = s.pos + (s.playing ? (s.age || 0) / 1000 : 0);
  if (useConnect.getState().target) leaveRemote(false);
  const p = usePlayer.getState();
  const cur = p.queue[p.index];
  if (!cur || cur.id !== t.id) {
    usePlayer.setState({ queue: s.queue, index: s.index, orig: null });
    lastPlayingApplied = s.playing; lastSeek = Date.now(); lastHost = null;
    // not awaited: a newer state from the host (skip, skip) must not wait behind this load; a fresh song starts right at the beginning
    const since = Date.now();
    usePlayer.getState().load(0, pos > 3 ? pos : 0).then(() => catchUp(t.id, pos, since, s.playing)).catch(() => {});
    return;
  }
  const mine = getEngine().position || 0, now = Date.now(), prev = lastHost;
  lastHost = { pos, t: now, playing: s.playing, id: t.id };
  let jumped = false;
  if (prev && prev.id === t.id && prev.playing && s.playing && !s.age) { const d = pos - (prev.pos + (now - prev.t) / 1000); jumped = d > 2.5 || d < -5; }
  if (lastPlayingApplied === s.playing) {
    if (s.playing && p.playing && Date.now() - lastSeek > 2500 && (jumped || Math.abs(pos - mine) > 10)) { usePlayer.getState().seek(pos); lastSeek = Date.now(); }
  } else {
    lastPlayingApplied = s.playing;
    await usePlayer.getState().toggle(s.playing);
    if (s.playing && Math.abs(pos - mine) > 3) usePlayer.getState().seek(pos);
    lastSeek = Date.now();
  }
}

function openStream(code, host) {
  streamCtl = new AbortController();
  const signal = streamCtl.signal;
  const onEvent = (ev, data) => {
    if (ev === 'members') {
      const old = useJam.getState().members;
      if (old.length) {
        for (const m of data) if (!old.some((o) => o.id === m.id)) toast(`${m.name} ist dem Jam beigetreten`);
        for (const o of old) if (!data.some((m) => m.id === o.id)) toast(`${o.name} hat den Jam verlassen`);
      }
      useJam.setState({ members: data });
    } else if (ev === 'state' && !host) onHostState(data);
    else if (ev === 'suggest' && host) { usePlayer.getState().addToQueue(data.track); toast(`${data.by} hat „${data.track.title}“ zum Jam hinzugefügt`); pushSoon(); }
    else if (ev === 'end') { toast(host ? 'Jam beendet' : 'Der Jam ist zu Ende'); reset(); }
  };
  (async () => {
    for (let n = 0; !signal.aborted; n++) {
      try { await readStream(code, onEvent, signal); } catch (e) {
        if (signal.aborted) return;
        if (/nicht \(mehr\)/.test(e.message)) { toast(e.message); reset(); return; }
      }
      if (signal.aborted) return;
      await new Promise((r) => setTimeout(r, Math.min(1500 * (n + 1), 10000)));
    }
  })();
}

function reset() {
  streamCtl?.abort(); streamCtl = null;
  unsubHost?.(); unsubHost = null;
  clearInterval(hostTimer); hostTimer = null;
  clearTimeout(pushTimer);
  lastSentTrack = null; lastPlayingApplied = null; guestPending = null; lastHost = null;
  unwrap();
  useJam.setState({ code: null, host: false, hostName: '', members: [] });
  try { localStorage.removeItem('auralis.jam'); } catch { /* ignore */ }
}
const remember = () => { const j = useJam.getState(); try { localStorage.setItem('auralis.jam', JSON.stringify({ code: j.code, host: j.host })); } catch { /* ignore */ } };

export async function startJam() {
  if (useJam.getState().code) await leaveJam();
  const r = await api('/jam/start', { method: 'POST', body: {} });
  beHost(r);
  return r.code;
}
function beHost(r) {
  useJam.setState({ code: r.code, host: true, hostName: r.hostName, members: r.members });
  remember(); openStream(r.code, true); pushState();
  unsubHost = usePlayer.subscribe((s, p) => { if (s.playing !== p.playing || s.index !== p.index || s.queue !== p.queue) pushSoon(); });
  hostTimer = setInterval(() => { if (usePlayer.getState().playing) pushState(); }, 3000);
}

// a guest must not skip or start something else without leaving: "next" is the host's call, own playback leaves the jam
let origNext = null, origOthers = null;
const isGuest = () => { const j = useJam.getState(); return !!j.code && !j.host; };
function wrap() {
  if (origNext) return;
  const st = usePlayer.getState();
  origNext = st.next; origOthers = { playTracks: st.playTracks, jump: st.jump };
  const leaveThen = (name) => async (...a) => { if (isGuest()) { await leaveJam(); toast('Jam verlassen – du spielst jetzt eigene Musik'); } return origOthers[name](...a); };
  usePlayer.setState({ next: (fromEnd, ...r) => (isGuest() && fromEnd ? Promise.resolve() : origNext(fromEnd, ...r)), playTracks: leaveThen('playTracks'), jump: leaveThen('jump') });
}
function unwrap() { if (origNext) { usePlayer.setState({ next: origNext, ...origOthers }); origNext = null; origOthers = null; } }

export async function joinJam(code) {
  code = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!code) throw new Error('Code fehlt');
  if (useJam.getState().code) await leaveJam();
  const r = await api(`/jam/${code}`);
  useJam.setState({ code: r.code, host: false, hostName: r.hostName, members: r.members });
  lastPlayingApplied = null; wrap(); remember(); openStream(r.code, false);
}
export async function leaveJam() {
  const code = useJam.getState().code;
  reset();
  if (code) await api(`/jam/${code}/leave`, { method: 'POST', body: {} }).catch(() => {});
}
export const suggestToJam = (track) => {
  const j = useJam.getState();
  if (!j.code) return;
  if (j.host) usePlayer.getState().addToQueue(track);
  else return api(`/jam/${j.code}/suggest`, { method: 'POST', body: { track } });
};
window.addEventListener('auralis:logout', () => { if (useJam.getState().code) leaveJam(); });

// after a reload the jam is picked up again
async function resume() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('auralis.jam') || 'null'); } catch { /* ignore */ }
  if (saved?.code && !useJam.getState().code && getToken()) {
    try {
      const r = await api(`/jam/${saved.code}`);
      if (saved.host) beHost(r);
      else { useJam.setState({ code: r.code, host: false, hostName: r.hostName, members: r.members }); wrap(); openStream(r.code, false); }
    } catch { try { localStorage.removeItem('auralis.jam'); } catch { /* ignore */ } }
  }
}
setTimeout(resume, 3000);
