import { useSwipe } from './gestures.js';
import { useBackClose } from './back.js';
import { Suspense, lazy, useEffect, useState } from 'react';
import { CarMode, CarWatcher } from './carmode.jsx';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useApp, useT, useToast, initPlayer, usePlayer, L } from './store.js';
import { Album, Artist, Genre, Genres, Home, Library, Login, Notifications, OfflineHome, Playlist, Search } from './pages.jsx';
import { api } from './api.js';
import { Avatar, ArtistPic, Cover, CreditsHost, PlaylistCover } from './components.jsx';
import { TopBar } from './topbar.jsx';
import { ShareHost } from './share.jsx';
import { runSync } from './offlineall.jsx';
import { startConnect } from './connect.js';
import { appUpdate, nativePlugin } from './native.js';
import { News, latestNewsId, newsSeen } from './news.jsx';
import { ResetPage, MustChange } from './account.jsx';
// big pages load only when opened
const MyStatsPage = lazy(() => import('./activity.jsx').then((m) => ({ default: m.MyStatsPage })));
const UserProfile = lazy(() => import('./activity.jsx').then((m) => ({ default: m.UserProfile })));
const People = lazy(() => import('./activity.jsx').then((m) => ({ default: m.PeoplePage })));
import { Palette, ShortcutHelp } from './palette.jsx';
import { ProfileModal } from './profile.jsx';
const Feedback = lazy(() => import('./feedback.jsx').then((m) => ({ default: m.Feedback })));
const History = lazy(() => import('./history.jsx').then((m) => ({ default: m.History })));
const Recap = lazy(() => import('./recap.jsx').then((m) => ({ default: m.Recap })));
const ImportPage = lazy(() => import('./importpage.jsx').then((m) => ({ default: m.ImportPage })));
const AutoPlaylist = lazy(() => import('./tools.jsx').then((m) => ({ default: m.AutoPlaylist })));
const StudioPage = lazy(() => import('./studio.jsx'));
const PodcastsPage = lazy(() => import('./podcasts.jsx'));
const JamJoin = lazy(() => import('./jamui.jsx').then((m) => ({ default: m.JamJoin })));
const Settings = lazy(() => import('./settings.jsx').then((m) => ({ default: m.Settings })));
import { NowPanel, NowPlaying, OutputPanel, PlayerBar, QueuePanel, useCoverColor, useUI } from './player.jsx';

// the average cover colour is often grey-brown: keep its hue, but make it a proper accent colour
function vivid(rgb) {
  const m = /rgb\((\d+), (\d+), (\d+)\)/.exec(rgb);
  if (!m) return null;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => +x / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return `hsl(${Math.round(((h * 60) + 360) % 360)}, 70%, 60%)`;
}
import { Icon, Loading, Skeleton } from './components.jsx';

let booted = false;

// opens the page picked in Settings once per browser session, otherwise the home page
function StartRoute() {
  const sp = useApp((s) => s.settings.startPage);
  const done = sessionStorage.getItem('auralis.startDone');
  useEffect(() => { sessionStorage.setItem('auralis.startDone', '1'); }, []);
  if (!done && sp && sp !== 'home') return <Navigate to={sp} replace />;
  return <Home />;
}

export default function App() {
  const { ready, user, boot, settings, online } = useApp();
  const t = useT();
  const loc = useLocation();
  const [installPrompt, setInstallPrompt] = useState(null);
  const panelOpen = useUI((x) => x.panelOpen);
  const hasTrack = usePlayer((x) => x.queue.length > 0);

  useEffect(() => {
    if (booted) return;
    booted = true;
    initPlayer();
    boot();
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); setInstallPrompt(e); });
    window.addEventListener('auralis:logout', () => useApp.setState({ user: null }));
  }, [boot]);

  useEffect(() => {
    const r = document.documentElement;
    const mqDark = matchMedia('(prefers-color-scheme: dark)');
    const mqMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => {
      r.dataset.theme = settings.theme === 'auto' ? (mqDark.matches ? 'dark' : 'light') : settings.theme;
      r.dataset.motion = settings.reduceMotion || mqMotion.matches ? 'reduce' : 'full';
    };
    apply();
    r.dataset.density = settings.density;
    r.dataset.lite = settings.lite ? 'on' : 'off';
    r.lang = settings.lang;
    mqDark.addEventListener('change', apply); mqMotion.addEventListener('change', apply);
    return () => { mqDark.removeEventListener('change', apply); mqMotion.removeEventListener('change', apply); };
  }, [settings.theme, settings.density, settings.reduceMotion, settings.lite, settings.lang]);

  const curAlbum = usePlayer((x) => x.queue[x.index]?.album_id);
  const coverColor = useCoverColor(curAlbum);
  useEffect(() => {
    const c = settings.coverAccent && curAlbum ? vivid(coverColor) : null;
    document.documentElement.style.setProperty('--accent', c || settings.accent);
  }, [settings.coverAccent, settings.accent, coverColor, curAlbum]);

  useEffect(() => { document.querySelector('.main')?.scrollTo(0, 0); }, [loc.pathname]);

  // bell badge: new releases from followed artists, low disk space (admins)
  const unread = useApp((s) => s.unread || 0);
  const connection = useApp((s) => s.connection || 'ok');
  const downKind = useApp((s) => s.downKind);
  const offlineManual = useApp((s) => !!s.settings.offlineMode);
  const offlineView = offlineManual || !online;
  const offlinePrompt = useApp((s) => !!s.offlinePrompt);
  const enterOffline = () => { useApp.setState({ offlinePrompt: false, offlineAuto: true }); useApp.getState().setSetting('offlineMode', true); };
  const updated = useApp((s) => !!s.updated);
  // a new version is ready: reload by itself as soon as nothing is playing (never interrupt music)
  useEffect(() => {
    if (!updated) return;
    const id = setInterval(() => { if (!usePlayer.getState().playing) location.reload(); }, 4000);
    return () => clearInterval(id);
  }, [updated]);
  const newsUnseen = useApp((s) => s.newsUnseen ?? newsSeen() !== latestNewsId);
  useEffect(() => {
    if (!user) return;
    startConnect();
    const syncTimer = setTimeout(() => runSync().catch(() => {}), 20000);
    let live = true;
    const load = () => api('/notifications').then((d) => live && useApp.setState({ unread: d.unread })).catch(() => {});
    load();
    const id = setInterval(load, 20000);
    const back = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', back);
    return () => { live = false; clearInterval(id); clearTimeout(syncTimer); document.removeEventListener('visibilitychange', back); };
  }, [user]);

  if (!ready) return <Loading />;
  if (!user) return loc.pathname === '/reset' ? <ResetPage /> : <Login />;

  return (
    <div className={`shell ${panelOpen && hasTrack ? 'with-panel' : ''} ${offlineView ? 'offline-ui' : ''}`}>
      <nav className="side" aria-label="main">
        <div className="brand"><img src="/icon.svg" width="30" height="30" alt="" /><span>Auralis</span></div>
        <SideNav unread={unread} newsUnseen={newsUnseen} />
        <SideLibrary />
        {installPrompt && <button className="navlink install" onClick={() => installPrompt.prompt()}><Icon n="down" size={22} /><span>{t('install')}</span></button>}
      </nav>
      <Palette />
      <ShortcutHelp />
      <ProfileModal />
      <MobileTabs libraryOn={loc.pathname.startsWith('/library')} />
      <AccountSheet newsUnseen={newsUnseen} unread={unread} installPrompt={installPrompt} />
      <main className="main">
        {offlinePrompt && !offlineManual && online && connection === 'down' && (
          <div className="off-ask" role="alertdialog" aria-labelledby="offask-t">
            <b id="offask-t">{settings.lang === 'en' ? 'There seem to be problems right now' : 'Es scheint gerade Probleme zu geben'}</b>
            <p>{settings.lang === 'en' ? 'The server is not answering. Switch to offline mode until it works again? You can play your downloads meanwhile and it ends by itself.' : 'Der Server antwortet nicht. Bis alles wieder läuft in den Offline-Modus wechseln? Du hörst solange deine Downloads, und er endet von selbst.'}</p>
            <div className="off-ask-btns">
              <button className="chip on" onClick={enterOffline}>{settings.lang === 'en' ? 'Offline mode' : 'Offline-Modus'}</button>
              <button className="chip" onClick={() => useApp.setState({ offlinePrompt: false })}>{settings.lang === 'en' ? 'Keep trying' : 'Weiter versuchen'}</button>
            </div>
          </div>
        )}
        {!offlineView && <TopBar />}
        {offlineView && <div className="banner">{t('onlyOffline')}</div>}
        {online && !offlineManual && connection === 'down' && (
          <div className="banner update" role="status">
            {downKind === 'update' ? t('updating') : t('serverDown')}
            <button className="chip" onClick={enterOffline}>{downKind === 'update' ? (settings.lang === 'en' ? 'Play my downloads' : 'Downloads hören') : (settings.lang === 'en' ? 'Offline mode' : 'Offline-Modus')}</button>
            <span className="bar" aria-hidden="true" />
          </div>
        )}
        <AppUpdate />
        {updated && connection !== 'down' && (
          <div className="banner update" role="status">{t('updatedReady')} <button className="chip" onClick={() => location.reload()}>{t('reload')}</button></div>
        )}
        <Suspense fallback={<Skeleton kind="rows" n={6} />}>
        {offlineView && !loc.pathname.startsWith('/settings') ? <OfflineHome /> : (
        <Routes>
          <Route path="/" element={<StartRoute />} />
          <Route path="/search" element={<Search />} />
          <Route path="/genre/:name" element={<Genre />} />
          <Route path="/genres" element={<Genres />} />
          <Route path="/library" element={<Navigate to="/library/liked" replace />} />
          <Route path="/library/:tab" element={<Library />} />
          <Route path="/album/:id" element={<Album />} />
          <Route path="/artist/:id" element={<Artist />} />
          <Route path="/playlist/:id" element={<Playlist />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/activity" element={<Navigate to="/settings?t=activity" replace />} />
          <Route path="/me" element={<MyStatsPage />} />
          <Route path="/user/:id" element={<UserProfile />} />
          <Route path="/people" element={<People />} />
          <Route path="/recap" element={<Recap />} />
          <Route path="/feedback" element={<Feedback />} />
          <Route path="/history" element={<History />} />
          <Route path="/news" element={<News />} />
          <Route path="/import" element={<ImportPage />} />
          <Route path="/jam/:code" element={<JamJoin />} />
          <Route path="/auto-playlist" element={<AutoPlaylist />} />
          <Route path="/studio" element={<StudioPage />} />
          <Route path="/podcasts" element={<PodcastsPage />} />
          <Route path="/settings" element={<Settings installPrompt={installPrompt} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        )}
        </Suspense>
      </main>
      <NowPanel />
      <QueuePanel />
      <OutputPanel />
      <ShareHost />
      <CreditsHost />
      <PlayerBar />
      <NowPlaying />
      <CarMode />
      <CarWatcher />
      {user.mustChange && <MustChange />}
      <Toast />
    </div>
  );
}

// desktop menu: five things up front, everything else under "Mehr"
// Android app: a newer APK is on the server. One tap loads it, Android then asks to install it
function AppUpdate() {
  const t = useT();
  const [up, setUp] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    const look = () => { if (document.visibilityState === 'visible') appUpdate().then((u) => setUp(u && localStorage.getItem('auralis.apkSkip') !== u.version ? u : null)).catch(() => {}); };
    look();
    const id = setInterval(look, 30 * 60e3);
    document.addEventListener('visibilitychange', look);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', look); };
  }, []);
  if (!up) return null;
  const install = async () => {
    // an app from before this feature: open the download in the phone's browser (another scheme leaves the app)
    if (up.manual) { location.href = `http://${location.host}/api/android/download`; return; }
    setBusy(true); setMsg('');
    try { await nativePlugin().installUpdate(); } catch (e) { setMsg(String(e?.message || e).includes('permission') ? t('apkAllow') : t('apkFailed')); }
    setBusy(false);
  };
  return (
    <div className="banner update" role="status">
      {msg || (up.manual ? t('apkManual', up.version) : t('apkNew', up.version))}{' '}
      <button className="chip" disabled={busy} onClick={install}>{busy ? t('apkLoading') : t('apkInstall')}</button>
      <button className="chip" onClick={() => { localStorage.setItem('auralis.apkSkip', up.version); setUp(null); }}>{t('apkLater')}</button>
    </div>
  );
}

function SideNav({ unread, newsUnseen }) {
  const t = useT();
  const loc = useLocation();
  const rest = [['/import', 'down', t('importNav')], ['/studio', 'sparkle', 'Künstler'], ['/genres', 'wave', 'Genres'], ['/news', 'sparkle', t('whatsNew')], ['/settings', 'settings', t('settings')]];
  const [more, setMore] = useState(() => localStorage.getItem('auralis.menu.more') === '1');
  const inRest = rest.some(([to]) => loc.pathname.startsWith(to));
  const toggle = () => { setMore(!more); localStorage.setItem('auralis.menu.more', more ? '0' : '1'); };
  const link = (to, icon, label, extra) => (
    <NavLink key={to} title={label} to={to} end={to === '/'} className={({ isActive }) => `navlink ${isActive && !(to === '/library/albums' && loc.pathname === '/library/liked') || (to === '/library/albums' && loc.pathname.startsWith('/library') && loc.pathname !== '/library/liked') ? 'on' : ''}`}>
      <span className="bell-ico"><Icon n={icon} size={22} />{extra}</span><span>{label}</span>
    </NavLink>
  );
  return (
    <div className="side-nav">
      {link('/', 'home', t('home'))}
      {link('/library/liked', 'heart', t('liked'))}
      {link('/library/albums', 'library', t('library'))}
      {link('/podcasts', 'wave', 'Podcasts')}
      {link('/notifications', 'bell', t('navNotifications'), unread > 0 && <b className="dot">{unread > 9 ? '9+' : unread}</b>)}
      <button className={`navlink ${inRest && !more ? 'on' : ''}`} onClick={toggle} aria-expanded={more}>
        <span className="bell-ico"><Icon n="more" size={22} />{!more && newsUnseen && <b className="dot new">!</b>}</span><span>{more ? 'Weniger' : 'Mehr'}</span>
      </button>
      {more && rest.map(([to, icon, label]) => link(to, icon, label, to === '/news' && newsUnseen && <b className="dot new">!</b>))}
    </div>
  );
}

// phone: Spotify-style bottom tabs (the desktop sidebar is hidden there)
function MobileTabs({ libraryOn }) {
  const swipeMake = useSwipe({ down: () => setMake(false) });
  const t = useT();
  const nav = useNavigate();
  const [make, setMake] = useState(false);
  useBackClose(make, () => setMake(false));
  const items = [['/', 'home', 'home', true], ['/search', 'search', 'search'], ['/library/playlists', 'library', 'library']];
  const go = (to) => { setMake(false); nav(to); };
  const Row = ({ to, icon, title, sub }) => <button className="sheet-item make" onClick={() => go(to)}><Icon n={icon} size={24} /><span className="make-text"><b>{title}</b><span className="muted">{sub}</span></span></button>;
  return (
    <>
    {make && (<>
      <div className="menu-backdrop" onClick={() => setMake(false)} />
      <div className="menu make-sheet" role="dialog" aria-label={L('Erstellen', 'Create')} {...swipeMake}>
        <Row to="/library/playlists?new=1" icon="plus" title="Playlist" sub={L('Erstelle eine Playlist mit Songs', 'Create a playlist with songs')} />
        <Row to="/auto-playlist" icon="queue" title="Auto-Playlist" sub={L('Auralis füllt sie mit passenden Songs', 'Auralis fills it with fitting songs')} />
        <Row to="/podcasts" icon="wave" title={L('Podcasts & Hörbücher', 'Podcasts & audiobooks')} sub={L('RSS-Feeds, Hörbücher und Hörspiele', 'RSS feeds, audiobooks and audio plays')} />
        <Row to="/studio" icon="sparkle" title={L('Für Künstler', 'For artists')} sub={L('Eigene Musik veröffentlichen', 'Publish your own music')} />
        <Row to="/import" icon="down" title={L('Import & Bild', 'Import & image')} sub={L('Spotify-Link, Liste oder Foto einer Songliste', 'Spotify link, list or photo of a song list')} />
      </div>
    </>)}
    <nav className="mtabs" aria-label="tabs">
      {items.map(([to, icon, key, end]) => (
        <NavLink key={to} to={to} end={!!end} className={({ isActive }) => `mtab ${(key === 'library' ? libraryOn : isActive) ? 'on' : ''}`}>
          <Icon n={icon} size={24} /><span>{t(key)}</span>
        </NavLink>
      ))}
      <button className={`mtab ${make ? 'on' : ''}`} onClick={() => setMake(!make)}><Icon n="plus" size={24} /><span>{L('Erstellen', 'Create')}</span></button>
    </nav>
    </>
  );
}

// phone: tap the avatar (top left) for everything that is not a tab, like Spotify
function AccountSheet({ newsUnseen, unread, installPrompt }) {
  const swipeDrawer = useSwipe({ left: () => close() });
  const t = useT();
  const open = useApp((s) => !!s.sheet);
  const user = useApp((s) => s.user);
  const loc = useLocation();
  const close = () => useApp.setState({ sheet: false });
  useBackClose(open, close);
  useEffect(() => { close(); }, [loc.pathname]);
  if (!open) return null;
  const Item = ({ to, icon, label, badge }) => (
    <Link to={to} className="sheet-item" onClick={close}>
      <span className="bell-ico"><Icon n={icon} size={22} />{badge ? <b className="dot">{badge}</b> : null}</span><span>{label}</span>
    </Link>
  );
  return (
    <div className="sheet-back" onClick={close}>
      <div className="sheet" role="dialog" aria-label={t('profile')} onClick={(e) => e.stopPropagation()} {...swipeDrawer}>
        <Link to="/me" className="sheet-user" onClick={close}>
          <span className="avatar"><Avatar user={user} size={48} /></span>
          <span><b>{user?.name || user?.username || t('profile')}</b><small>{t('profile')}</small></span>
        </Link>
        <Item to="/library/liked" icon="heart" label={t('liked')} />
        <Item to="/notifications" icon="bell" label={t('notifications')} badge={unread > 0 ? (unread > 9 ? '9+' : unread) : 0} />
        <Item to="/news" icon="sparkle" label={t('whatsNew')} badge={newsUnseen ? '!' : 0} />
        <Item to="/settings" icon="settings" label={t('settings')} />
        <button className="sheet-item" onClick={() => { useApp.setState({ offlineAuto: false }); useApp.getState().setSetting('offlineMode', true); close(); }}><Icon n="down" size={22} /><span>{useApp.getState().settings.lang === 'en' ? 'Offline mode' : 'Offline-Modus'}</span></button>
        {installPrompt && <button className="sheet-item" onClick={() => { installPrompt.prompt(); close(); }}><Icon n="down" size={22} /><span>{t('install')}</span></button>}
      </div>
    </div>
  );
}

// desktop sidebar: the library as a list, like Spotify's "Bibliothek" (playlists / albums / artists, filter, newest first)
function SideLibrary() {
  const t = useT();
  const loc = useLocation();
  const [kind, setKind] = useState(() => { try { return localStorage.getItem('auralis_sidelib') || 'playlists'; } catch { return 'playlists'; } });
  const [q, setQ] = useState('');
  const [data, setData] = useState({ playlists: [], albums: [], artists: [] });
  const [saves, setSaves] = useState(0); // an album was saved or removed
  useEffect(() => { const f = () => setSaves((n) => n + 1); window.addEventListener('auralis:saved', f); return () => window.removeEventListener('auralis:saved', f); }, []);
  useEffect(() => {
    let live = true;
    // saved albums; as long as there are none, the newest of the library
    const albumList = () => api('/albums/saved').then((s) => (s.length ? s : api('/albums?limit=500&sort=recent')));
    Promise.all([api('/playlists').catch(() => []), albumList().catch(() => []), api('/artists').catch(() => [])])
      .then(([playlists, albums, artists]) => live && setData({ playlists, albums, artists }));
    return () => { live = false; };
  }, [loc.pathname, saves]);
  const pick = (k) => { setKind(k); try { localStorage.setItem('auralis_sidelib', k); } catch { /* private mode */ } };
  const k = q.trim().toLowerCase();
  const has = (...s) => !k || s.join(' ').toLowerCase().includes(k);
  const items = kind === 'playlists'
    ? data.playlists.filter((p) => has(p.name)).map((p) => ({ key: 'p' + p.id, to: `/playlist/${p.id}`, title: p.name, sub: `${t('playlistOne')} · ${p.have < p.count ? `${p.have}/${p.count}` : p.count}`, pic: <PlaylistCover pl={p} size={44} /> }))
    : kind === 'albums'
      ? data.albums.filter((a) => has(a.title, a.artist)).map((a) => ({ key: 'a' + a.id, to: `/album/${a.id}`, title: a.title, sub: `${t('album')} · ${a.artist}`, pic: <Cover albumId={a.has_cover ? a.id : null} size={44} /> }))
      : data.artists.filter((a) => has(a.name)).map((a) => ({ key: 'r' + a.id, to: `/artist/${a.id}`, title: a.name, sub: t('artist'), pic: <ArtistPic id={a.id} hasImage={a.has_image} size={44} /> }));
  return (
    <div className="side-lib">
      <div className="side-lib-head"><b>{t('yourLibrary')}</b></div>
      <div className="side-lib-chips">
        {[['playlists', t('playlists')], ['albums', t('albums')], ['artists', t('artists')]].map(([id, label]) => <button key={id} className={`chip ${kind === id ? 'on' : ''}`} onClick={() => pick(id)}>{label}</button>)}
      </div>
      <input type="search" className="side-lib-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchInLibrary')} aria-label={t('searchInLibrary')} />
      <div className="side-lib-list">
        <Link to="/library/liked" className="side-lib-row"><span className="liked-pic"><Icon n="heart" size={20} /></span><span className="row-text"><span className="ellip">{t('liked')}</span><span className="muted ellip">{t('playlistOne')}</span></span></Link>
        {items.map((it) => (
          <Link key={it.key} to={it.to} className={`side-lib-row ${loc.pathname === it.to ? 'on' : ''}`}>{it.pic}<span className="row-text"><span className="ellip">{it.title}</span><span className="muted ellip">{it.sub}</span></span></Link>
        ))}
      </div>
    </div>
  );
}

function Toast() {
  const msg = useToast((s) => s.msg);
  return msg ? <div className="toast" role="status">{msg}</div> : null;
}
