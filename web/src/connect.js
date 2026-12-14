import { create } from 'zustand';
import { api, getToken } from './api.js';
import { deviceId } from './offline.js';
import { useApp, usePlayer, getEngine, useToast } from './store.js';
import { useJam } from './jamstore.js';

// Spotify-Connect-like control: every open Auralis shows up as a device; any of them can control or take over the playback.
export const useConnect = create(() => ({ devices: [], online: false, target: null }));

// the original (local) player actions; remote commands and handovers must use these, never the wrapped ones
let orig = null;
let snap = null; // this device's own queue while it mirrors a remote device

// one id per open tab/window: two tabs of the same browser share localStorage and would otherwise kick each other off the stream
let tab = null;
export const myDeviceId = () => {
  if (tab) return tab;
  try { tab = sessionStorage.getItem('auralis.tab'); } catch { /* private mode */ }
  if (!tab) {
    tab = `${deviceId().slice(0, 12)}-${[...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
    try { sessionStorage.setItem('auralis.tab', tab); } catch { /* ignore */ }
  }
  return tab;
};

// another window uses the same id: take a fresh one
function newTabId() {
  tab = null;
  try { sessionStorage.removeItem('auralis.tab'); } catch { /* ignore */ }
}

function deviceName() {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Gerät';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  if (/AuralisDesktop/.test(ua)) return `${os} · Desktop-App`;
  // the Android app is a WebView that calls itself Chrome
  if (window.Capacitor?.isNativePlatform?.()) return `${os} · Auralis-App`;
  const pwa = matchMedia('(display-mode: standalone)').matches ? ' (App)' : '';
  return `${os} · ${br}${pwa}`;
}
const isPhone = () => /Android|iPhone|iPad/.test(navigator.userAgent);

let started = false;
// told to the server with the next connect, so its log says why a stream ended (and whether the page was reloaded)
const page = Math.random().toString(36).slice(2, 6);
let why = 'start';
let stop = null;

function snapshot(force) {
  const p = usePlayer.getState();
  const c = p.queue[p.index];
  return {
    device: myDeviceId(), playing: p.playing, force,
    track: c ? { id: c.id, title: c.title, artist: c.artist, artist_id: c.artist_id, album_id: c.album_id, album: c.album, duration: c.duration, format: c.format, bitrate: c.bitrate, sample_rate: c.sample_rate, bit_depth: c.bit_depth, lossless: c.lossless, liked: !!c.liked } : null,
    pos: getEngine().position || 0, dur: p.dur || c?.duration || 0, volume: useApp.getState().settings.volume,
  };
}
let reconnect = null; // set by startConnect: drops the stream so the loop opens a new one
export const report = (force) => { if (started && !useConnect.getState().target && useConnect.getState().online) api('/connect/state', { method: 'POST', body: snapshot(force) }).catch((e) => { if (e?.status === 404) reconnect?.(); }); };

const sendRaw = (to, cmd, data = {}) => api('/connect/cmd', { method: 'POST', body: { to, cmd, data, from: myDeviceId() } });
export const sendCmd = (to, cmd, data = {}) => sendRaw(to, cmd, data).catch((e) => {
  if (e?.status === 404 && useConnect.getState().target === to) { say('Das Gerät antwortet nicht mehr. Zurück auf diesem Gerät.', 'That device does not answer. Back on this device.'); leaveRemote(); }
  throw e;
});

// the part of the queue that matters for a hand-over (a few songs back, many ahead): keeps the request small and fast on mobile data
function handoverQueue(queue, index) {
  const from = Math.max(0, index - 10), to = Math.min(queue.length, index + 90);
  return { queue: queue.slice(from, to), index: index - from };
}
// after a manual switch the device list still shows the old situation for a moment: do not "follow" it back
let lockUntil = 0;
let leftId = null;
const say = (de, en) => useToast.getState().show(useApp.getState().settings.lang === 'de' ? de : en);
const nameOf = (id) => useConnect.getState().devices.find((d) => d.id === id)?.name || '';

// give a queue/position to another device and stop here
export async function transferTo(to) {
  const p = usePlayer.getState();
  if (!p.queue.length) { useToast.getState().show('–'); return; }
  const w = handoverQueue(p.queue, p.index);
  const state = { ...w, pos: getEngine().position || 0, playing: p.playing };
  await api('/connect/transfer', { method: 'POST', body: { to, state } });
  if (p.playing) getEngine().pause();
}
// ask the playing device to hand over to this one
export const playHere = (from) => sendCmd(from, 'handoff', { to: myDeviceId() });

async function onCmd({ cmd, data }) {
  const p = orig;
  if (cmd === 'toggle') p.toggle();
  else if (cmd === 'play') p.toggle(true);
  else if (cmd === 'pause') p.toggle(false);
  else if (cmd === 'next') p.next();
  else if (cmd === 'prev') p.prev();
  else if (cmd === 'seek') p.seek(+data.pos || 0);
  else if (cmd === 'volume') useApp.getState().setSetting('volume', Math.min(1, Math.max(0, +data.volume || 0)));
  else if (cmd === 'handoff' && data.to) await transferTo(data.to).catch(() => {});
  else if (cmd === 'liked' && data.id) { // the other device liked the song that plays here
    usePlayer.setState({ queue: usePlayer.getState().queue.map((t) => (t.id === data.id ? { ...t, liked: !!data.liked } : t)) });
    window.dispatchEvent(new CustomEvent('auralis-liked', { detail: { id: data.id, liked: !!data.liked } }));
  }
  setTimeout(() => report(true), 150);
  setTimeout(() => report(true), 800);
}

async function onAdopt(s) {
  if (useConnect.getState().target) leaveRemote(false);
  try { const l = JSON.parse(localStorage.getItem('auralis.dbg') || '[]'); l.push({ t: new Date().toISOString().slice(11, 23), what: 'connect-adopt', len: s.queue.length }); localStorage.setItem('auralis.dbg', JSON.stringify(l.slice(-120))); } catch { /* ignore */ }
  usePlayer.setState({ queue: s.queue, index: s.index, orig: null });
  await usePlayer.getState().load(0, s.pos);
  if (!s.playing) getEngine().pause();
  setTimeout(() => report(true), 600);
}

const remoteId = () => useConnect.getState().target;

// make a remote device the one this device controls (its track shows in the normal player bar)
export function enterRemote(id) {
  if (!snap) { const p = usePlayer.getState(); snap = { queue: p.queue, index: p.index }; }
  useConnect.setState({ target: id });
  mirror();
}
export function leaveRemote(restore = true) {
  if (snap && restore) usePlayer.setState({ queue: snap.queue, index: snap.index, playing: false, pos: 0 });
  snap = null;
  useConnect.setState({ target: null });
}
// A heart tapped here for the song of another device: it stays as tapped until that device reports the same, and the
// other device is told. A heart tapped on the playing device itself is reported right away.
const tapped = new Map(); // track id -> liked
if (typeof window !== 'undefined') {
  window.addEventListener('auralis-liked', (e) => {
    const { id, liked } = e.detail;
    const target = remoteId();
    if (!target) { setTimeout(() => report(true), 100); return; }
    tapped.set(id, liked);
    if (!target.startsWith('echo:')) sendRaw(target, 'liked', { id, liked }).catch(() => {});
  });
}
const heart = (t) => {
  if (tapped.get(t.id) === !!t.liked) tapped.delete(t.id);
  return { ...t, liked: tapped.has(t.id) ? tapped.get(t.id) : !!t.liked };
};
// a command just sent to the remote device shows at once instead of after the device's next report
let hold = null;
let missing = 0;
const holdFor = (patch) => { hold = { until: Date.now() + 2500, patch }; };
function mirror() {
  const { target, devices } = useConnect.getState();
  if (!target) return;
  if (useJam.getState().code && !useJam.getState().host) return; // a jam guest follows the host, not another own device
  const d = devices.find((x) => x.id === target);
  if (!d) { // gone for a moment is not gone: give it time to reconnect before jumping back
    missing ||= Date.now();
    if (Date.now() - missing > 12000) { missing = 0; leaveRemote(); }
    return;
  }
  missing = 0;
  if (!d.track) return;
  // the server says how old the report was when it sent it: no clock of this device is compared with the server's
  const since = d.rx ? (Date.now() - d.rx + (d.age || 0)) / 1000 : (Date.now() - d.at) / 1000;
  const pos = d.playing ? Math.min(d.dur || 1e9, d.pos + since) : d.pos;
  const patch = hold && Date.now() < hold.until ? hold.patch : null;
  usePlayer.setState({ queue: [heart(d.track)], index: 0, playing: d.playing, pos, dur: d.dur || d.track.duration || 0, ...patch });
}
// choose where the music plays: here (null) or another device
export async function chooseDevice(id) {
  const cur = remoteId();
  lockUntil = Date.now() + 12000; leftId = cur;
  if (id === myDeviceId() || id === null) {
    if (!cur) return;
    const d = useConnect.getState().devices.find((x) => x.id === cur);
    say('Hole die Musik auf dieses Gerät …', 'Bringing the music to this device …');
    leaveRemote();
    if (d?.track || cur.startsWith('echo:')) await playHere(cur).catch(() => {}); // an Echo is always stopped, even when its track is not known
    return;
  }
  if (cur === id) return;
  say(`Wechsle zu ${nameOf(id)} …`, `Switching to ${nameOf(id)} …`);
  if (cur) { // the music is on another device: that one hands it over (and stops), not this one
    leaveRemote();
    await sendCmd(cur, 'handoff', { to: id }).catch(() => {});
    enterRemote(id);
    return;
  }
  if (usePlayer.getState().playing) await transferTo(id).catch(() => {});
  enterRemote(id);
}

function wrapPlayer() {
  if (orig) return;
  const s = usePlayer.getState();
  orig = { toggle: s.toggle, next: s.next, prev: s.prev, seek: s.seek, playTracks: s.playTracks };
  usePlayer.setState({
    toggle: (f) => {
      if (!remoteId()) return orig.toggle(f);
      const want = f === undefined ? !usePlayer.getState().playing : !!f;
      holdFor({ playing: want }); usePlayer.setState({ playing: want });
      return sendCmd(remoteId(), want ? 'play' : 'pause').catch(() => {});
    },
    next: (...a) => (remoteId() ? sendCmd(remoteId(), 'next').catch(() => {}) : orig.next(...a)),
    prev: () => (remoteId() ? sendCmd(remoteId(), 'prev').catch(() => {}) : orig.prev()),
    seek: (t) => {
      if (!remoteId()) { const r = orig.seek(t); setTimeout(() => report(true), 150); return r; }
      holdFor({ pos: t }); usePlayer.setState({ pos: t });
      return sendCmd(remoteId(), 'seek', { pos: t }).catch(() => {});
    },
    playTracks: async (all, start = 0) => {
      if (!remoteId()) return orig.playTracks(all, start);
      const hideAi = useApp.getState().settings.aiMode === 'hide';
      const tracks = all.filter((t) => !t.missing && !(hideAi && t.ai));
      const i = Math.max(0, tracks.findIndex((t) => t.id === all[start]?.id));
      if (!tracks.length) return;
      await api('/connect/transfer', { method: 'POST', body: { to: remoteId(), state: { ...handoverQueue(tracks, Math.min(i, tracks.length - 1)), pos: 0, playing: true } } }).catch(() => {});
    },
  });
}

export function startConnect() {
  if (started) return;
  started = true;
  wrapPlayer();
  let alive = true;
  let ctrl = null;
  let delay = 1500;
  let lost = null;
  const connect = async () => {
    if (!alive || !getToken()) { if (alive) setTimeout(connect, 5000); return; }
    ctrl = new AbortController();
    try {
      const res = await fetch(`/api/connect/stream?device=${myDeviceId()}&kind=${isPhone() ? 'phone' : 'desktop'}&name=${encodeURIComponent(deviceName())}&p=${page}&why=${encodeURIComponent(why)}`, { headers: { Authorization: `Bearer ${getToken()}` }, signal: ctrl.signal });
      if (!res.ok || !res.body) throw new Error(String(res.status));
      useConnect.setState({ online: true });
      delay = 1500;
      report(true);
      const reader = res.body.getReader();
      let lastRx = Date.now();
      const dog = setInterval(() => { if (Date.now() - lastRx > 25000) { why = 'silent'; ctrl.abort(); } }, 5000); // the server sends a keep-alive every 10 s and the device list every 8 s
      ctrl.signal.addEventListener('abort', () => clearInterval(dog), { once: true });
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) { why = 'ended'; clearInterval(dog); break; }
        lastRx = Date.now();
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const raw = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(raw)?.[1];
          const data = /^data: (.+)$/m.exec(raw)?.[1];
          if (!ev || !data) continue;
          let j; try { j = JSON.parse(data); } catch { continue; }
          if (ev === 'devices') {
            const rx = Date.now();
            j = j.map((x) => ({ ...x, rx }));
            useConnect.setState({ devices: j });
            // another device started playing and this one is idle: follow it, like Spotify does
            const st = useConnect.getState();
            const live = j.filter((x) => x.id !== myDeviceId() && x.playing && x.track).sort((a, b) => b.at - a.at)[0];
            const locked = Date.now() < lockUntil;
            if (!st.target && !useJam.getState().code && live && !usePlayer.getState().playing && !locked && !(live.id === leftId && Date.now() < lockUntil + 8000)) enterRemote(live.id);
            mirror();
          }
          else if (ev === 'replaced') newTabId();
          else if (ev === 'cmd') onCmd(j);
          else if (ev === 'adopt') onAdopt(j);
        }
      }
    } catch (e) { if (!ctrl.signal.aborted) why = `error ${e?.message || e}`.slice(0, 60); } // then retry below
    useConnect.setState({ online: false });
    // keep showing what was there while reconnecting; only a longer outage clears the list and ends the remote control
    clearTimeout(lost);
    lost = setTimeout(() => { if (useConnect.getState().online) return; useConnect.setState({ devices: [] }); if (useConnect.getState().target) leaveRemote(); }, 12000);
    if (alive) setTimeout(connect, delay = Math.min(delay * 2, 20000));
  };
  connect();
  const tick = setInterval(() => { if (usePlayer.getState().playing) report(false); }, 3000);
  const mir = setInterval(mirror, 1000);
  const unsub = usePlayer.subscribe((s, p) => { if (s.playing !== p.playing || s.queue[s.index]?.id !== p.queue[p.index]?.id) report(true); });
  const unsubApp = useApp.subscribe((s, p) => { if (s.settings.volume !== p.settings.volume) report(true); });
  reconnect = () => { why = 'state404'; try { ctrl?.abort(); } catch { /* none */ } };
  stop = () => { alive = false; started = false; ctrl?.abort(); clearInterval(tick); clearInterval(mir); leaveRemote(); unsub(); unsubApp(); useConnect.setState({ online: false, devices: [] }); };
  window.addEventListener('auralis:logout', () => stop?.(), { once: true });
}
