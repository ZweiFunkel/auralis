// Only active inside the Android app (Capacitor shell): lock-screen player and keeping the music alive in the background.
import { usePlayer } from './store.js';
import { coverUrl, api } from './api.js';
import { useApp } from './store.js';
import { useJam } from './jamstore.js';
import { create } from 'zustand';
import { startJam, leaveJam } from './jam.js';

// what the phone-side Discord status is doing right now (shown in the settings)
export const usePhoneDiscord = create(() => ({ native: false, where: 'phone', state: 'idle', msg: '' }));

// the Windows desktop app brings its own Discord status (see desktop/preload.js)
const desktopPlugin = () => (window.auralisDesktop?.discordSet ? window.auralisDesktop : null);

export const nativePlugin = () => {
  // the page is loaded from our server, so only the injected native bridge exists (no @capacitor/core, hence no registerPlugin): talk to it directly
  try {
    const C = window.Capacitor;
    if (!C?.isNativePlatform?.()) return null;
    if (typeof C.registerPlugin === 'function') return C.registerPlugin('Auralis');
    if (typeof C.nativePromise !== 'function') return null;
    return new Proxy({}, { get: (_, m) => (m === 'addListener' ? (ev, cb) => C.addListener('Auralis', ev, cb) : (o) => C.nativePromise('Auralis', String(m), o || {})) });
  } catch { return null; }
};

const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

// Android app only: is the APK on the server newer than the installed one? `manual` = the installed app is too old to install by itself
export async function appUpdate() {
  const plugin = nativePlugin();
  if (!plugin) return null;
  const { android } = await api('/companion/info');
  if (!android?.version) return null;
  let have = '';
  // apps before 1.1.6 do not know this call and may never answer it, hence the time limit
  try { have = (await Promise.race([plugin.appVersion(), new Promise((_, no) => setTimeout(no, 3000))])).version || ''; } catch { /* old app */ }
  return newer(android.version, have || '0') ? { version: android.version, manual: !have } : null;
}

export function startNative() {
  const plugin = nativePlugin();
  if (!plugin) {
    const d = desktopPlugin();
    if (d) { usePhoneDiscord.setState({ native: true, where: 'pc' }); startDiscordPhone(d); }
    return;
  }
  document.documentElement.classList.add('native-app');
  usePhoneDiscord.setState({ native: true });
  plugin.init?.().catch(() => {});
  let last = '';
  const push = () => {
    const s = usePlayer.getState();
    const t = s.queue[s.index];
    if (!t) { if (last) { last = ''; plugin.stopNowPlaying().catch(() => {}); } return; }
    const key = `${t.id}|${s.playing}`;
    if (key === last) return;
    last = key;
    plugin.setNowPlaying({
      title: t.title, artist: t.artist, playing: s.playing, duration: s.dur || 0, position: s.pos || 0,
      art: new URL(coverUrl(t.album_id), location.origin).href,
    }).catch(() => {});
  };
  usePlayer.subscribe(push);
  push();
  startDiscordPhone(plugin);
  plugin.addListener('media', ({ action }) => {
    const p = usePlayer.getState();
    if (action === 'play') { if (!p.playing) p.toggle(); }
    else if (action === 'pause') { if (p.playing) p.toggle(); }
    else if (action === 'next') p.next();
    else if (action === 'prev') p.prev();
    else if (action.startsWith('seek:')) p.seek(parseFloat(action.slice(5)));
  });
}

// Discord status straight from the phone (Discord app must be installed and signed in); shares the on/off switch with the PC helper
function startDiscordPhone(plugin) {
  let info = null, lastKey = '', timer = null, shown = false, autoJam = false, autoJamBusy = false;
  const send = async () => {
    const { settings } = useApp.getState();
    const s = usePlayer.getState();
    const t = s.queue[s.index];
    if (!settings.discord || !t || !s.playing) {
      if (shown) { shown = false; lastKey = ''; plugin.discordClear?.().catch(() => {}); }
      return;
    }
    if (!info || info.album !== t.album_id) {
      try { info = { ...(await api('/discord/phone?album=' + (t.album_id || 0))), album: t.album_id }; } catch { return; }
    }
    if (!info.appId) { usePhoneDiscord.setState({ state: 'error', msg: 'In Auralis (Admin) ist keine Discord-Application-ID hinterlegt.' }); return; }
    // "listen along": a Jam is started by itself while music plays, so the Discord status carries the "Mitspielen" button (like Spotify's listen along)
    if (settings.discordListen && !useJam.getState().code && !autoJamBusy) {
      autoJamBusy = true;
      try { await startJam(); autoJam = true; } catch { /* no jam: the status simply has no button */ } finally { autoJamBusy = false; }
    }
    const jam = useJam.getState();
    const start = Math.round(Date.now() / 1000 - (s.pos || 0));
    const key = [t.id, jam.code, jam.members.length, settings.discordShow, Math.round(start / 3)].join('|');
    if (key === lastKey) return;
    lastKey = key; shown = true;
    plugin.discordSet({
      appIdText: info.appId, title: t.title, artist: t.artist || '', album: t.album || '', cover: info.cover || '',
      start, end: s.dur ? start + Math.round(s.dur) : 0, display: { app: 0, artist: 1, title: 2 }[settings.discordShow] ?? 1,
      jam: jam.code || '', jamSize: jam.members.length,
    }).then(() => setTimeout(async () => {
      try { const r = await plugin.discordAvailable(); usePhoneDiscord.setState(r.status === 'ok' ? { state: 'ok', msg: '' } : { state: 'error', msg: r.status || r.initError || 'keine Antwort von Discord' }); if (r.app === false && usePhoneDiscord.getState().where === 'phone') usePhoneDiscord.setState({ state: 'error', msg: 'Die Discord-App ist auf dem Handy nicht installiert oder nicht angemeldet.' }); } catch { /* ignore */ }
    }, 2500)).catch((e) => usePhoneDiscord.setState({ state: 'error', msg: String(e?.message || e) }));
  };
  const kick = () => { clearTimeout(timer); timer = setTimeout(send, 600); };
  usePlayer.subscribe((s, p) => { if (s.playing !== p.playing || s.index !== p.index || s.queue[s.index]?.id !== p.queue[p.index]?.id) kick(); });
  useApp.subscribe((s, p) => { if (p.settings.discordListen && !s.settings.discordListen && autoJam) { autoJam = false; leaveJam().catch(() => {}); }
    if (s.settings.discord !== p.settings.discord || s.settings.discordListen !== p.settings.discordListen || s.settings.discordShow !== p.settings.discordShow) { lastKey = ''; kick(); } });
  useJam.subscribe((j) => { if (!j.code) autoJam = false; kick(); });
  kick();
}
