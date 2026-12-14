import { create } from 'zustand';
import { api, podcastUrl, ensureMediaKey, streamUrl, videoUrl, coverUrl, getToken, setToken } from './api.js';
import { Engine } from './engine.js';
import { offlineBlobUrl, isOffline, refreshLease } from './offline.js';
import { STR, detectLang } from './i18n.js';
import { qualityOf } from './quality.js';
import { reportSpoken } from './hoerbuch.js';

// iOS (CarPlay / lock screen) plays most reliably without a Web Audio graph in the way
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const IS_PHONE = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

const SETTINGS_KEY = 'auralis.settings';
const QUEUE_KEY = 'auralis.queue';

export const DEFAULTS = {
  lang: detectLang(), theme: 'auto', lite: false, privateListening: false, cellularDl: false, offlineMode: false, mono: false, balance: 0, loudLevel: 'normal', startPage: 'home', accent: '#8b6cff', coverAccent: false, density: 'comfy', reduceMotion: false,
  crossfade: 0, normalize: true, eqEnabled: false, eqGains: Array(10).fill(0), rate: 1, autoRadio: true, lyricsView: 'auto',
  discordListen: false, quality: 'auto', resumeOnStart: true, effects: !IS_IOS, offlineLimitMB: 0, volume: 0.9, outputId: '', aiMode: 'mark', discord: false, jamAnon: false, discordShow: 'artist', shareListening: false, autostartApp: false,
};

const readJson = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const writeJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* quota / private mode */ } };

// ---------------- app / auth / settings ----------------
export const useApp = create((set, get) => ({
  // the old default limit of 2 GB is dropped: 0 = no limit of our own (the browser's own storage limit still applies)
  settings: (() => { const st = { ...DEFAULTS, ...readJson(SETTINGS_KEY, {}) }; if (st.offlineLimitMB === 2048) st.offlineLimitMB = 0;
    // "colour from the cover" never worked until now: whoever had it switched on never saw it, so it starts off and the chosen colour stays
    if (!st.coverAccentOk) { st.coverAccent = false; st.coverAccentOk = true; writeJson(SETTINGS_KEY, st); }
    return st; })(),
  user: null,
  ready: false,
  needsSetup: false,
  online: navigator.onLine,

  setSetting: (k, v) => {
    const settings = { ...get().settings, [k]: v };
    writeJson(SETTINGS_KEY, settings);
    set({ settings });
    applyEngineSettings();
  },

  boot: async () => {
    // server slow or unreachable: after 5 s let the signed-in user in (offline library, downloads), the real start goes on in the background
    if (getToken() && !get().ready) {
      setTimeout(() => {
        if (get().ready || !getToken()) return;
        let cached = null; try { cached = JSON.parse(localStorage.getItem('auralis.user') || 'null'); } catch { /* none */ }
        set({ user: cached || { name: 'offline', role: 'user' }, ready: true });
      }, 5000);
    }
    try {
      if (getToken()) {
        const user = await api('/me');
        try { localStorage.setItem('auralis.user', JSON.stringify(user)); } catch { /* private mode */ }
        if (user.aiMode && user.aiMode !== get().settings.aiMode) get().setSetting('aiMode', user.aiMode);
        await ensureMediaKey();
        refreshLease();
        set({ user, ready: true });
        return;
      }
      const { needsSetup } = await api('/auth/status');
      set({ needsSetup, ready: true });
    } catch (e) {
      // offline with a stored session: let the user in, offline library still works
      if (getToken() && !navigator.onLine) set({ user: { name: 'offline', role: 'user' }, ready: true });
      else if (getToken() && e?.status !== 401) { setTimeout(() => get().boot(), 2500); } // stays in the (offline) app if the 5 s fallback already let the user in // server restarting (update): wait and reconnect, stay signed in
      else set({ ready: true });
    }
  },

  auth: async (mode, name, password) => {
    const r = await api(mode === 'setup' ? '/auth/setup' : '/auth/login', { method: 'POST', body: { name, password, device: navigator.userAgent.slice(0, 60) } });
    setToken(r.token);
    await ensureMediaKey();
    refreshLease();
    set({ user: r.user, needsSetup: false });
  },

  // adopt a session that Quick Connect handed out
  adopt: async (token, user) => {
    setToken(token);
    await ensureMediaKey();
    refreshLease();
    set({ user, needsSetup: false });
  },

  logout: async () => {
    try { await api('/now-playing', { method: 'POST', body: { clear: true } }); } catch { /* ignore */ }
    try { await api('/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
    setToken(null);
    window.dispatchEvent(new Event('auralis:logout')); // ends Connect and Jam streams
    getEngine().stop();
    usePlayer.setState({ queue: [], index: -1, playing: false, pos: 0, dur: 0 });
    set({ user: null });
  },
}));

// pick the text for the current language (for the few strings that are not in the i18n tables)
export const L = (de, en) => (useApp.getState().settings.lang === 'en' ? en : de);
export const useT = () => {
  const lang = useApp((s) => s.settings.lang);
  return (key, ...args) => {
    const v = STR[lang]?.[key] ?? STR.en[key] ?? key;
    return typeof v === 'function' ? v(...args) : v;
  };
};

// ---------------- toast ----------------
export const useToast = create((set) => ({
  msg: null,
  show: (msg) => { set({ msg }); clearTimeout(useToast._t); useToast._t = setTimeout(() => set({ msg: null }), 2600); },
}));

// short trace of what changes the queue (kept in localStorage, last 120 lines) to find out why the player goes on in the wrong order
function dbg(what, extra = {}) {
  try {
    const p = usePlayer.getState();
    const log = JSON.parse(localStorage.getItem('auralis.dbg') || '[]');
    log.push({ t: new Date().toISOString().slice(11, 23), what, shuffle: p.shuffle, i: p.index, len: p.queue.length, cur: p.queue[p.index]?.id, nxt: p.queue[p.index + 1]?.id, ...extra });
    localStorage.setItem('auralis.dbg', JSON.stringify(log.slice(-120)));
  } catch { /* storage full or blocked */ }
}

// ---------------- engine singleton ----------------
let engine;
let loadSeq = 0;
export function getEngine() {
  if (!engine) {
    const s = useApp.getState().settings;
    // phones (Android app, Chrome, Safari) play the element directly: through the Web Audio graph the sound dies in the gap between two songs when the screen is off
    engine = new Engine({ effects: s.effects && !IS_PHONE });
    engine.on.time = onTime;
    engine.on.ended = () => {
      const { dur } = usePlayer.getState();
      dbg('ended', { pos: Math.round(engine.position), dur: Math.round(dur) });
      if (dur > 8 && engine.position < dur - 4) onError(); // cut off mid-song: reconnect instead of skipping
      else usePlayer.getState().next(true);
    };
    engine.on.state = (playing) => {
      usePlayer.setState({ playing });
      if (!playing) remember(onAir, engine.position); // pausing keeps the exact spot
    };
    engine.on.error = onError;
    watchStall();
    applyEngineSettings();
  }
  return engine;
}

// The stream can hang without any error (mobile network switch, tunnel, phone woken from sleep): the player says "playing" but the position
// stands still. Then the song is started again at the same place, and a song that has hung 25 s at the very end is skipped.
function watchStall() {
  let last = -1, still = 0;
  setInterval(() => {
    const st = usePlayer.getState();
    const el = engine?.el;
    if (st.playing) ensureMediaKey().catch(() => {}); // refresh the stream key in good time, not at the song change
    if (!engine || !el || !st.playing || el.paused || !el.getAttribute('src') || recovering) { still = 0; last = -1; return; }
    const t = el.currentTime;
    if (Math.abs(t - last) < 0.05) still++; else { still = 0; last = t; }
    if (still >= 3) { still = 0; if (st.dur > 8 && t > st.dur - 2) st.next(true); else onError(); }
  }, 4000);
}

function applyEngineSettings() {
  if (!engine) return;
  const s = useApp.getState().settings;
  // phones play the element directly (see getEngine). Mono, balance, loudness and the equalizer need the audio graph, so it is built
  // the moment one of them is used; on iPhone it stays off (the sound would stop with the screen off)
  const wantsFx = s.mono || Math.abs(s.balance || 0) > 0.01 || (s.loudLevel && s.loudLevel !== 'normal') || s.eqEnabled;
  if (!engine.ctx && s.effects && IS_PHONE && !IS_IOS && wantsFx) { engine.initGraph(); engine.resume?.(); }
  engine.setVolume(s.volume);
  engine.setRate(onAir?.podcast ? podRate() : s.rate);
  engine.setEq(s.eqEnabled, s.eqGains);
  engine.setStereo({ mono: s.mono, balance: s.balance, level: s.loudLevel });
  if (s.outputId !== engine._sink) { engine._sink = s.outputId; engine.setSink(s.outputId); }
}

// ---------------- player ----------------
export const useListened = create(() => ({ n: 0 })); // counts saved podcast positions, so open lists refresh
export const podRate = () => +localStorage.getItem('auralis.spoken.rate') || 1;
export function cyclePodRate() {
  const n = podRate() >= 2 ? 1 : podRate() + 0.25;
  localStorage.setItem('auralis.spoken.rate', n);
  engine?.setRate(n);
  return n;
}
const asTrack = (e) => ({
  id: -e.id, podcast: e.id, title: e.title, artist: e.feed, album: e.feed, album_id: e.image || null, artist_id: null,
  duration: e.duration || 0, position: e.done ? 0 : e.position || 0, done: !!e.done, summary: String(e.summary || '').slice(0, 600),
});

// where one was: audiobooks report to their album, podcast episodes to themselves
function remember(track, position) {
  if (!track) return;
  if (!track.podcast) { reportSpoken(track, position); return; }
  if (!(position > 1)) return;
  const d = usePlayer.getState().dur || track.duration;
  const done = d > 0 && d - position < (d > 300 ? 60 : 5);
  track.position = done ? 0 : position;
  track.done = done;
  api('/listen/progress', { method: 'PUT', body: { kind: 'podcast', ref: String(track.podcast), position: done ? 0 : position, done } })
    .then(() => useListened.setState((s) => ({ n: s.n + 1 }))).catch(() => {});
}

let logged = false;
let fadeFired = null;
let retried = false;
let blobs = [];
let lastPosSync = 0;
let lastSave = 0;
let lastSpoken = 0;
let onAir = null; // the song the audio element really holds (the queue already points to the next one while it loads)

function onTime(t, d) {
  const st = usePlayer.getState();
  if (Date.now() - lastSave > 5000) { lastSave = Date.now(); persistQueue(); }
  usePlayer.setState({ pos: t, dur: isFinite(d) ? d : st.dur });
  const cur = st.queue[st.index];
  if (!cur) return;
  if (Date.now() - lastSpoken > 10000 && t > 1) { lastSpoken = Date.now(); remember(onAir, t); }
  if (!logged && !cur.podcast && t >= Math.min(30, (d || 60) / 2)) { logged = true; if (!useApp.getState().settings.privateListening) api(`/plays/${cur.id}`, { method: 'POST' }).catch(() => {}); }
  const { crossfade, effects } = useApp.getState().settings;
  if (crossfade > 0 && effects && !IS_PHONE && d > crossfade * 2 && d - t <= crossfade && !cur.podcast && !st.sleepEnd && fadeFired !== cur.id + ':' + st.index && st.repeat !== 'one') {
    fadeFired = cur.id + ':' + st.index;
    st.next(false, crossfade);
  }
  if ('mediaSession' in navigator && Date.now() - lastPosSync > 1000 && isFinite(d) && d > 0) {
    lastPosSync = Date.now();
    try { navigator.mediaSession.setPositionState({ duration: d, position: Math.min(t, d), playbackRate: engine.rate }); } catch { /* unsupported */ }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let recovering = false;
async function onError() {
  if (recovering) return;
  const st = usePlayer.getState();
  const cur = st.queue[st.index];
  if (!cur) return;
  recovering = true;
  const pos = engine.position;
  const wasPlaying = true;
  for (let i = 0; i < 40 && wasPlaying; i++) {
    if (usePlayer.getState().queue[usePlayer.getState().index]?.id !== cur.id) { recovering = false; return; } // the user moved on to another song meanwhile
    try { await api('/me'); await ensureMediaKey(); await startTrack(cur, 0, pos); recovering = false; return; } catch (e) {
      if (e.status === 401) break; // signed out: do not loop
      await sleep(3000);
    }
  }
  recovering = false;
  useToast.getState().show(`${cur.title}: ${useT.fallback('failed')}`);
  st.next(true);
}
useT.fallback = (k) => STR[useApp.getState().settings.lang]?.[k] || k;

// music videos: with "Video" switched on the sound comes from the video file itself (a live clip never matches the studio recording), so picture and sound are always in sync
const videoSeen = new Map();
export async function videoInfo(trackId) {
  if (videoSeen.has(trackId)) return videoSeen.get(trackId);
  const r = await api(`/tracks/${trackId}/video`);
  videoSeen.set(trackId, r || null);
  return r || null;
}
export const useVideoSrc = create(() => ({ id: null })); // id of the video the player is playing right now
// switch between studio sound and video sound without losing the place
export async function reloadHere() {
  const p = usePlayer.getState();
  if (!p.queue[p.index]) return;
  const pos = getEngine().position || 0, was = p.playing;
  await p.load(0, pos);
  if (!was) getEngine().pause();
}

// loudness values of the next songs (the server measures missing ones right away); stored on the queue entries themselves
function fetchGains() {
  const { queue, index } = usePlayer.getState();
  const next = queue.slice(index + 1, index + 9).filter((t) => !t.podcast);
  if (!next.length || !navigator.onLine) return;
  const ask = () => api('/loudness', { method: 'POST', body: { ids: next.map((t) => t.id) } })
    .then(({ gains }) => { for (const t of next) if (gains[t.id] !== undefined) t.rg_gain = gains[t.id]; }).catch(() => {});
  ask();
  setTimeout(ask, 45000);
}

// the next song fetched ahead of time (Jam listeners): when the host switches, it starts from memory instead of from the network
let ahead = null; // { id, url }
let aheadBusy = null;
export async function prefetchTrack(track) {
  if (!track?.id || track.podcast || ahead?.id === track.id || aheadBusy === track.id || !navigator.onLine || useApp.getState().settings.offlineMode) return;
  if (navigator.connection?.type === 'cellular') return; // do not spend mobile data on a song that may be skipped
  aheadBusy = track.id;
  try {
    if (await isOffline(track.id)) return;
    await ensureMediaKey();
    const res = await fetch(streamUrl(track.id, useApp.getState().settings.quality));
    if (!res.ok) return;
    const blob = await res.blob();
    if (aheadBusy !== track.id) return;
    if (ahead) URL.revokeObjectURL(ahead.url);
    ahead = { id: track.id, url: URL.createObjectURL(blob) };
  } catch { /* then it is streamed as usual */ } finally { if (aheadBusy === track.id) aheadBusy = null; }
}

async function startTrack(track, fade = 0, startAt = 0, seq = null) {
  const { settings } = useApp.getState();
  const eng = getEngine();
  let url = null;
  let vid = null;
  useVideoSrc.setState({ id: null });
  // a downloaded song plays from the phone, without asking the server anything (also on a bad connection)
  if (await isOffline(track.id)) {
    url = await offlineBlobUrl(track.id);
    if (url) { blobs.push(url); if (blobs.length > 3) URL.revokeObjectURL(blobs.shift()); }
  }
  if (!url && ahead?.id === track.id) { url = ahead.url; ahead = null; blobs.push(url); if (blobs.length > 3) URL.revokeObjectURL(blobs.shift()); }
  if (track.podcast) {
    if (!navigator.onLine || settings.offlineMode) throw new Error('offline');
    await ensureMediaKey();
    url = podcastUrl(track.podcast);
    if (!startAt && !track.done && track.position > 30) startAt = track.position; // carry on where one was
  }
  if (!url && settings.videoOn && navigator.onLine) vid = await videoInfo(track.id).catch(() => null);
  if (vid) { await ensureMediaKey(); url = videoUrl(vid.id); useVideoSrc.setState({ id: vid.id }); }
  if (!url) {
    if (!navigator.onLine || settings.offlineMode) throw new Error('offline'); // offline mode: only what is downloaded
    if (seq !== null && seq !== loadSeq) return;
    await ensureMediaKey();
    // older iPhones cannot play Opus: the server converts it for them
    const opus = /opus/i.test(track.format || '') && !document.createElement('audio').canPlayType('audio/ogg; codecs="opus"');
    url = streamUrl(track.id, opus ? 'high' : settings.quality);
  }
  if (seq !== null && seq !== loadSeq) { if (url && url.startsWith('blob:')) URL.revokeObjectURL(url); return; } // a newer song was started while this one was loading
  logged = false;
  // a song that is not measured yet gets a typical value, so it does not blast out between the adjusted ones
  await eng.play(url, { rg: settings.normalize && !vid && !track.podcast ? (track.rg_gain ?? -8) + ({ quiet: -4, loud: 4 }[settings.loudLevel] || 0) : 0, fade });
  if (settings.normalize) fetchGains();
  if (startAt > 0) eng.seek(startAt);
  onAir = track;
  eng.setRate(track.podcast ? podRate() : settings.rate);
  setMediaSession(track);
}

// Lock screen, Bluetooth, Android Auto and CarPlay's Now Playing screen all read this
function setMediaSession(t) {
  try { document.title = `${t.title} · ${t.artist} – Auralis`; } catch { /* no document */ }
  if (!('mediaSession' in navigator)) return;
  const src = new URL(coverUrl(t.album_id), location.origin).href;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: t.title, artist: t.artist, album: t.album,
    artwork: ['96x96', '192x192', '256x256', '512x512'].map((sizes) => ({ src, sizes })),
  });
}

// ---- share "now playing" with the server (Discord bridge subscribes to it). Only when the user switched it on. ----
let shareTimer;
export function shareNow(force = false) {
  const { settings } = useApp.getState();
  if (!settings.discord && !settings.shareListening && !force) return;
  clearTimeout(shareTimer);
  shareTimer = setTimeout(() => {
    const { queue, index, playing, pos, dur } = usePlayer.getState();
    const t = queue[index];
    const body = (settings.discord || settings.shareListening) && t
      ? { discord: settings.discord, share: !!settings.shareListening, trackId: t.podcast ? null : t.id, podcast: t.podcast || null, playing, title: t.title, artist: t.artist, album: t.album, albumId: t.podcast ? null : t.album_id, duration: dur || t.duration, position: pos,
          quality: qualityOf(t, settings.quality)?.tier || '', display: settings.discordShow }
      : { clear: true };
    api('/now-playing', { method: 'POST', body }).catch(() => {});
  }, 400);
}

function initMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const p = () => usePlayer.getState();
  const h = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch { /* unsupported action */ } };
  h('play', () => p().toggle(true));
  h('pause', () => p().toggle(false));
  h('previoustrack', () => p().prev());
  h('nexttrack', () => p().next());
  h('seekto', (d) => p().seek(d.seekTime));
  h('seekbackward', (d) => p().seek(engine.position - (d.seekOffset || 10)));
  h('seekforward', (d) => p().seek(engine.position + (d.seekOffset || 10)));
  // without this the OS media overlay (Windows hover/volume popup, Chrome media hub) cannot show pause vs. play
  const state = () => { try { navigator.mediaSession.playbackState = p().queue[p().index] ? (p().playing ? 'playing' : 'paused') : 'none'; } catch { /* unsupported */ } };
  usePlayer.subscribe(state);
  state();
}

const shuffleArr = (a) => { const r = [...a]; for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };

const saved = readJson(QUEUE_KEY, { queue: [], index: -1 });
let restoredOnce = false;

export const usePlayer = create((set, get) => ({
  queue: saved.queue, index: saved.index, playing: false, pos: 0, dur: 0,
  shuffle: false, orig: null, repeat: 'off', sleepAt: null, radioLoading: false, dj: false, djAnnounced: false,

  current: () => get().queue[get().index] || null,

  // audiobook / audio play: carry on at the remembered part and second (never shuffled)
  resumeAlbum: async (tracks, trackId, at = 0) => {
    const index = Math.max(0, tracks.findIndex((t) => t.id === trackId));
    set({ queue: tracks, index, shuffle: false, orig: null, dj: false, djAnnounced: false });
    await get().load(0, at);
  },

  // podcast episodes play like songs; the rest of the list follows
  playEpisodes: async (episodes, at = 0) => {
    set({ queue: episodes.map(asTrack), index: at, shuffle: false, orig: null, dj: false, djAnnounced: false });
    await get().load(0);
  },

  // DJ: starts a set that fits the recent listening and keeps going (also when autoplay is off)
  startDj: async () => {
    const toast = useToast.getState().show;
    try {
      const r = await api('/dj?n=25');
      if (!r.tracks?.length) { toast('Hör erst ein paar Songs, dann weiß der DJ, was dir gefällt'); return; }
      set({ dj: true, djAnnounced: true });
      toast(`DJ${r.why?.length ? ': ' + r.why.join(', ') : ''}`);
      await get().playTracks(r.tracks, 0);
      set({ dj: true });
    } catch (e) { toast(e.message); }
  },

  playTracks: async (all, start = 0) => {
    dbg('playTracks', { n: all.length, start });
    // greyed-out placeholders (not in library yet) are skipped
    const hideAi = useApp.getState().settings.aiMode === 'hide';
    const tracks = all.filter((t) => !t.missing && !(hideAi && t.ai));
    const startId = all[start]?.id;
    start = Math.max(0, tracks.findIndex((t) => t.id === startId));
    if (!tracks.length) return;
    let queue = tracks;
    let index = start;
    if (get().shuffle) { const first = tracks[start]; queue = [first, ...shuffleArr(tracks.filter((_, i) => i !== start))]; index = 0; set({ orig: tracks }); }
    set({ queue, index, dj: false, djAnnounced: false });
    await get().load(0);
  },

  load: async (fade = 0, startAt = 0) => {
    const t = get().queue[get().index];
    if (!t) return;
    if (onAir) remember(onAir, getEngine().position); // leaving: keep the exact spot
    onAir = null;
    retried = false; fadeFired = null;
    set({ pos: 0, dur: t.duration || 0 });
    const me = ++loadSeq;
    for (let tryNo = 0; ; tryNo++) {
      try { await startTrack(t, fade, startAt, me); break; } catch (e) {
        if (me !== loadSeq) return; // a newer song was started meanwhile
        if (e.name === 'NotAllowedError') { set({ playing: false }); useToast.getState().show(useT.fallback('tapToResume')); break; }
        if (e.message === 'offline') { useToast.getState().show(useT.fallback('onlyOffline')); get().next(true); break; }
        if (e.name === 'AbortError') break;
        // server did not answer (bad connection): try again a few times instead of leaving the player silent
        if (tryNo >= 4) { useToast.getState().show(`${t.title}: ${useT.fallback('failed')}`); get().next(true); break; }
        await sleep(2000 * (tryNo + 1));
        if (me !== loadSeq) return;
      }
    }
    persistQueue();
  },

  toggle: async (force) => {
    const eng = getEngine();
    const want = force ?? eng.paused;
    if (want) {
      if (!eng.el.getAttribute('src')) { const at = restoredOnce ? 0 : (saved.pos > 3 ? saved.pos : 0); restoredOnce = true; await get().load(0, at); } else await eng.resume();
    } else eng.pause();
  },

  seek: (t) => { getEngine().seek(Math.max(0, t)); set({ pos: t }); shareNow(); },

  next: async (fromEnd = false, fade = 0) => {
    const { queue, index, repeat } = get();
    dbg('next', { fromEnd, fade, repeat });
    if (fromEnd && get().sleepEnd) { getEngine().pause(); set({ sleepEnd: false, playing: false }); useToast.getState().show(useApp.getState().settings.lang === 'de' ? 'Einschlaf-Timer: Wiedergabe gestoppt' : 'Sleep timer: playback stopped'); return; }
    if (repeat === 'one' && fromEnd) { getEngine().seek(0); await getEngine().resume(); logged = false; return; }
    if (index + 1 < queue.length) { set({ index: index + 1 }); return get().load(fade); }
    if (repeat === 'all' && queue.length) { set({ index: 0 }); return get().load(fade); }
    if ((useApp.getState().settings.autoRadio || get().dj) && queue[index] && !queue[index].podcast && navigator.onLine) {
      set({ radioLoading: true });
      try {
        // autoplay / DJ: songs that fit what was listened to lately; the plain "similar to this song" list is the fallback
        const seen = new Set(queue.map((q) => q.id));
        let more = [];
        try {
          const r = await api(`/dj?n=25&seed=${queue.slice(Math.max(0, index - 4), index + 1).map((q) => q.id).join(',')}&exclude=${queue.slice(-200).map((q) => q.id).join(',')}`);
          more = (r.tracks || []).filter((t) => !seen.has(t.id));
          if (more.length && !get().djAnnounced) { set({ djAnnounced: true }); useToast.getState().show(`${get().dj ? 'DJ' : 'Autoplay'}${r.why?.length ? ': ' + r.why.join(', ') : ''}`); }
        } catch { /* fallback below */ }
        if (!more.length) more = (await api(`/tracks/${queue[index].id}/similar`)).filter((t) => !seen.has(t.id));
        if (more.length) { set({ queue: [...queue, ...more], index: index + 1, radioLoading: false }); return get().load(fade); }
      } catch { /* fall through */ }
      set({ radioLoading: false });
    }
    if (fromEnd) { getEngine().pause(); set({ playing: false, pos: 0 }); }
  },

  prev: async () => {
    const { index } = get();
    if (getEngine().position > 3 || index <= 0) { get().seek(0); return; }
    set({ index: index - 1 });
    await get().load(0);
  },

  jump: async (i) => { set({ index: i }); await get().load(0); },

  playNext: (track) => {
    const { queue, index } = get();
    const q = [...queue]; q.splice(index + 1, 0, track);
    set({ queue: q });
    persistQueue();
  },
  addToQueue: (tracks) => { set({ queue: [...get().queue, ...[].concat(tracks)] }); persistQueue(); },
  removeFromQueue: (i) => {
    const { queue, index } = get();
    if (i === index) return;
    set({ queue: queue.filter((_, k) => k !== i), index: i < index ? index - 1 : index });
    persistQueue();
  },
  clearQueue: () => {
    const { queue, index } = get();
    set({ queue: queue[index] ? [queue[index]] : [], index: queue[index] ? 0 : -1 });
    persistQueue();
  },

  toggleShuffle: () => {
    const { shuffle, queue, index, orig } = get();
    dbg('toggleShuffle');
    if (!shuffle) {
      const cur = queue[index];
      const rest = shuffleArr(queue.filter((_, i) => i !== index));
      set({ shuffle: true, orig: queue, queue: cur ? [cur, ...rest] : rest, index: cur ? 0 : -1 });
    } else {
      const cur = queue[index];
      const ids = new Set(queue.map((t) => t.id));
      const restored = [...(orig || []).filter((t) => ids.has(t.id)), ...queue.filter((t) => !(orig || []).some((o) => o.id === t.id))];
      set({ shuffle: false, orig: null, queue: restored, index: Math.max(0, restored.findIndex((t) => t.id === cur?.id)) });
    }
    persistQueue();
  },

  cycleRepeat: () => set({ repeat: { off: 'all', all: 'one', one: 'off' }[get().repeat] }),

  setVolume: (v) => { useApp.getState().setSetting('volume', v); },

  setLiked: (id, liked) => {
    const patch = (t) => (t.id === id ? { ...t, liked } : t);
    set({ queue: get().queue.map(patch) });
    api(`/likes/${id}`, { method: liked ? 'PUT' : 'DELETE' }).catch(() => {});
    try { window.dispatchEvent(new CustomEvent('auralis-liked', { detail: { id, liked } })); } catch { /* no window */ }
  },

  setSleep: (minutes) => {
    clearTimeout(usePlayer._sleep);
    if (minutes === 'end') { set({ sleepAt: null, sleepEnd: true }); return; } // stop when the current song is over
    if (!minutes) { set({ sleepAt: null, sleepEnd: false }); return; }
    set({ sleepAt: Date.now() + minutes * 60e3, sleepEnd: false });
    usePlayer._sleep = setTimeout(() => { getEngine().pause(); set({ sleepAt: null }); }, minutes * 60e3);
  },
}));
// the Windows desktop app (taskbar buttons, tray) steers the player through this
if (typeof window !== 'undefined') window.auralisPlayer = usePlayer;

function persistQueue() {
  const { queue, index, playing } = usePlayer.getState();
  writeJson(QUEUE_KEY, { queue: queue.slice(0, 300), index: Math.min(index, 299), pos: engine ? engine.position : 0, playing });
}

// the queue is remembered on the device: after a start it gets the library's current data (covers, albums, names)
async function refreshQueue() {
  const ids = usePlayer.getState().queue.map((t) => t.id).filter(Number.isInteger).slice(0, 500);
  if (!ids.length || !navigator.onLine) return;
  const fresh = new Map((await api('/tracks/lookup', { method: 'POST', body: { ids } })).map((t) => [t.id, t]));
  if (!fresh.size) return;
  usePlayer.setState((s) => ({ queue: s.queue.map((t) => (fresh.has(t.id) ? { ...t, ...fresh.get(t.id) } : t)) }));
  persistQueue();
}

export function initPlayer() {
  refreshQueue().catch(() => {});
  getEngine();
  // after a restart: continue exactly where it was, but only if it was playing (paused or stopped stays paused)
  if (useApp.getState().settings.resumeOnStart && saved.queue.length && saved.playing) setTimeout(() => usePlayer.getState().toggle(true).catch(() => {}), 1200);
  window.addEventListener('pagehide', persistQueue);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') persistQueue(); });
  startConnectionMonitor();
  initMediaSession();
  usePlayer.subscribe((s, p) => {
    if (s.playing !== p.playing) persistQueue();
    if (s.playing !== p.playing || s.index !== p.index || s.queue[s.index]?.id !== p.queue[p.index]?.id) shareNow();
  });
  useApp.subscribe((s, p) => { if (s.settings.discord !== p.settings.discord || s.settings.shareListening !== p.settings.shareListening) shareNow(true) });
  window.addEventListener('online', () => useApp.setState({ online: true }));
  window.addEventListener('offline', () => useApp.setState({ online: false }));
  document.addEventListener('keydown', (e) => {
    if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    const p = usePlayer.getState();
    if (e.code === 'Space') { e.preventDefault(); p.toggle(); }
    else if (e.code === 'ArrowRight' && e.shiftKey) p.next();
    else if (e.code === 'ArrowLeft' && e.shiftKey) p.prev();
    else if (e.code === 'ArrowRight') p.seek(engine.position + 5);
    else if (e.code === 'ArrowLeft') p.seek(engine.position - 5);
  });
}

// ---------------- connection / update monitor ----------------
// /api/health is public and cheap. While it fails the server is restarting (usually a deploy): show a banner and keep polling fast.
export function startConnectionMonitor() {
  let build = null;
  let down = false;
  let failSince = 0;
  let asked = false; // the question was shown for this outage
  let restart = false; // the last failure was a gateway answer (502/503/504): the proxy is there, the app behind it is restarting, usually an update
  const tick = async () => {
    let next = 8000;
    try {
      // a slow answer is not a dead server: wait up to 12 s per check
      const r = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(12000) });
      if (!r.ok) { const e = new Error(String(r.status)); e.status = r.status; throw e; }
      const j = await r.json();
      failSince = 0;
      if (down) {
        asked = false;
        down = false;
        useApp.setState({ connection: 'ok', downKind: null, offlinePrompt: false });
        // offline mode that was entered because the server was gone ends by itself when it is back
        if (useApp.getState().offlineAuto) {
          useApp.setState({ offlineAuto: false });
          useApp.getState().setSetting('offlineMode', false);
          const en = useApp.getState().settings.lang === 'en';
          useToast.getState().show(en ? 'Server is back: you are online again' : 'Server wieder da: du bist wieder online');
        }
      }
      if (build && j.build !== build) useApp.setState({ updated: true });
      build = build || j.build;
    } catch (e) {
      failSince = failSince || Date.now();
      // an update is over within a minute or so; "gateway timeout" means the Pi does not answer at all, that is not an update
      restart = [502, 503].includes(e?.status) && Date.now() - failSince < 90000;
      // an update says so after 10 s; plain silence needs over a minute before it is worth a banner (a busy Pi can stall that long)
      if (navigator.onLine && Date.now() - failSince > (restart ? 10000 : 45000)) {
        down = true;
        const kind = restart ? 'update' : 'offline';
        if (useApp.getState().downKind !== kind) {
          // plain silence (no update): once per outage ask whether to switch to the offline mode until it is fixed
          useApp.setState({ connection: 'down', downKind: kind, ...(kind === 'offline' && !asked ? { offlinePrompt: true } : {}) });
          if (kind === 'offline') asked = true;
        }
      }
      next = 2000;
    }
    setTimeout(tick, next);
  };
  tick();
}
