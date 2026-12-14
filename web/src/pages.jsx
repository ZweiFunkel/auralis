import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, coverUrl, fmtTime, getToken } from './api.js';
import { useApp, usePlayer, useT, useToast, L } from './store.js';
import { useListTools, AlbumCard, SuggestCard, ArtistPic, Cover, FollowBtn, Icon, Loading, PlayHero, PlaylistCover, ReleaseInfo, Shelf, Skeleton, TrackRow, useChunk, usePageTint } from './components.jsx';
import { folderInfo, listOffline, removeOffline, unlockFolder } from './offline.js';
import { Discover, Downloads } from './discover.jsx';
import { ForgotLink } from './account.jsx';
import { ShareBtn } from './share.jsx';
import { DownloadAll } from './offlineall.jsx';
import { forgetAlbum } from './hoerbuch.js';
import { joinJam } from './jam.js';

// path -> last answer: pages open instantly and refresh in the background, also after the app was closed
const KEPT = 'auralis.pages';
const who = () => (getToken() || '').slice(-16); // what one account saw is not shown to another
const fetchCache = new Map((() => { try { const k = JSON.parse(localStorage.getItem(KEPT)); return k.who === who() ? k.pages : []; } catch { return []; } })());
let keeping = null;
function remember(path, data) {
  fetchCache.delete(path); fetchCache.set(path, data); // newest last
  clearTimeout(keeping);
  keeping = setTimeout(() => {
    let size = 0;
    const out = [];
    for (const e of [...fetchCache].reverse()) { const n = JSON.stringify(e).length; if (n > 150e3 || size + n > 1e6) continue; size += n; out.unshift(e); }
    try { localStorage.setItem(KEPT, JSON.stringify({ who: who(), pages: out })); } catch { /* storage full: then only in memory */ }
  }, 2000);
}
// signing out forgets them
window.addEventListener('auralis:logout', () => { clearTimeout(keeping); fetchCache.clear(); try { localStorage.removeItem(KEPT); } catch { /* nothing kept */ } });
// ask again every `ms` while the page is on screen (and right away when it comes back), 0 = never
function useLive(ms, load) {
  const fn = useRef(load);
  fn.current = load;
  useEffect(() => {
    if (!ms) return undefined;
    const again = () => { if (document.visibilityState === 'visible') fn.current(); };
    const id = setInterval(again, ms);
    document.addEventListener('visibilitychange', again);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', again); };
  }, [ms]);
}

// `live(data)` says how often the list should refresh by itself (ms)
function useFetch(path, deps = [], live = null) {
  const [data, setData] = useState(() => fetchCache.get(path) ?? null);
  const [err, setErr] = useState(null);
  const last = useRef(path);
  useEffect(() => {
    let live = true;
    if (last.current !== path) { setData(fetchCache.get(path) ?? null); last.current = path; }
    setErr(null);
    api(path).then((d) => { remember(path, d); if (live) setData(d); }).catch((e) => live && setErr(e));
    return () => { live = false; };
  }, [path, ...deps]);
  useLive(live ? live(data) : 0, () => api(path).then((d) => { remember(path, d); if (last.current === path) setData(d); }).catch(() => {}));
  return [data, err];
}

export function Login() {
  const t = useT();
  const { needsSetup, auth } = useApp();
  const [name, setName] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr('');
    try { await auth(needsSetup ? 'setup' : 'login', name, pw); } catch (x) { setErr(x.data?.error || t('wrong')); }
    setBusy(false);
  };
  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <img src="/icon.svg" width="64" height="64" alt="" />
        <h1>{needsSetup ? t('setupTitle') : 'Auralis'}</h1>
        {needsSetup && <p className="muted">{t('setupSub')}</p>}
        <input autoFocus placeholder={t('username')} value={name} onChange={(e) => setName(e.target.value)} autoComplete="username" />
        <input type="password" placeholder={needsSetup ? t('passwordMin') : t('password')} value={pw} onChange={(e) => setPw(e.target.value)}
          autoComplete={needsSetup ? 'new-password' : 'current-password'} />
        {err && <div className="err">{err}</div>}
        <button className="btn primary" disabled={busy || !name || !pw}>{needsSetup ? t('createAccount') : t('login')}</button>
        {!needsSetup && <QuickLogin />}
        {!needsSetup && <ForgotLink />}
      <a className="login-apk" href="/api/android/download" download="Auralis.apk">{/Android/i.test(navigator.userAgent) ? 'Auralis-App für Android herunterladen' : 'Android-App (APK)'}</a>
      </form>
    </div>
  );
}

// shows a code; approve it in Settings > Quick Connect on a device that is already signed in
function QuickLogin() {
  const t = useT();
  const adopt = useApp((s) => s.adopt);
  const [q, setQ] = useState(null);
  useEffect(() => {
    if (!q) return;
    let live = true;
    const id = setInterval(async () => {
      try {
        const s = await api(`/auth/quick/status?secret=${encodeURIComponent(q.secret)}`);
        if (!live) return;
        if (s.status === 'authorized') { clearInterval(id); adopt(s.token, s.user); }
        else if (s.status === 'expired') { clearInterval(id); setQ(null); }
      } catch { /* retry */ }
    }, 2000);
    return () => { live = false; clearInterval(id); };
  }, [q?.secret]);
  if (q) return <div className="quick-code" role="status"><span className="muted">{t('quickShow')}</span><b>{q.code.slice(0, 3)} {q.code.slice(3)}</b><button type="button" className="chip" onClick={() => setQ(null)}>{t('cancel')}</button></div>;
  return <button type="button" className="btn" onClick={async () => setQ(await api('/auth/quick/start', { method: 'POST', body: { device: navigator.userAgent.slice(0, 60) } }))}>{t('quickConnect')}</button>;
}

function DjCard() {
  const lang = useApp((x) => x.settings.lang);
  const dj = usePlayer((x) => x.dj);
  const playing = usePlayer((x) => x.playing);
  const loading = usePlayer((x) => x.radioLoading);
  const de = lang === 'de';
  return (
    <div className={`dj-card ${dj ? 'live' : ''}`}>
      <div className="dj-ico">{dj && playing ? <span className="eqb"><i /><i /><i /><i /></span> : <Icon n="wave" size={30} />}</div>
      <div className="dj-text">
        <b>DJ</b>
        <span>{dj ? (loading ? (de ? 'Sucht den nächsten Song …' : 'Finding the next song …') : (de ? 'Läuft endlos weiter, passend zu dem, was du zuletzt gehört hast.' : 'Keeps going, matching what you listened to lately.')) : (de ? 'Dein persönlicher DJ: spielt endlos Songs, die zu deinem Hören der letzten Tage passen.' : 'Your personal DJ: plays songs that fit your recent listening, endlessly.')}</span>
      </div>
      {dj ? <button className="btn" onClick={() => usePlayer.setState({ dj: false })}>{de ? 'Beenden' : 'Stop'}</button>
        : <button className="btn primary" onClick={() => usePlayer.getState().startDj()}><Icon n="play" size={16} /> {de ? 'DJ starten' : 'Start DJ'}</button>}
    </div>
  );
}

// new releases of followed artists (found through Deezer, handed to the library service): what is already here and what is being fetched
// who of the others is listening right now; a tap plays along. Sharing your own is a setting, off until switched on.
function FriendsLive() {
  const [rows, setRows] = useState([]);
  useEffect(() => {
    let live = true;
    const load = () => { if (!document.hidden) api('/friends/live').then((r) => live && setRows(Array.isArray(r) ? r : [])).catch(() => {}); };
    load();
    const id = setInterval(load, 15000);
    return () => { live = false; clearInterval(id); };
  }, []);
  const join = async (f) => {
    try {
      if (f.jam) { await joinJam(f.jam); useToast.getState().show(L(`Du hörst mit ${f.name}`, `Listening with ${f.name}`)); return; }
      if (f.podcast) { await usePlayer.getState().playEpisodes([{ id: f.podcast, title: f.title, feed: f.artist, image: f.image, duration: f.duration, position: f.position }]); return; }
      const [t] = await api('/tracks/lookup', { method: 'POST', body: { ids: [f.trackId] } });
      if (!t) return;
      await usePlayer.getState().playTracks([t], 0);
      setTimeout(() => usePlayer.getState().seek(f.position), 600);
    } catch (e) { useToast.getState().show(e.message); }
  };
  if (!rows.length) return null;
  return (
    <>
      <h2 className="friends-title">{L('Hören gerade', 'Listening now')}</h2>
      {(
        <div className="resume-tiles">
          {rows.map((f) => (
            <button key={f.id} className="resume-tile" onClick={() => join(f)} disabled={!f.trackId && !f.podcast}>
              <Cover albumId={f.image || f.albumId} size={56} />
              <span><b>{f.name}</b><small>{f.title} · {f.artist}</small><small>{f.jam ? L('Antippen: zusammen hören', 'Tap: listen together') : L('Antippen: mithören', 'Tap: play along')}</small></span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}

// audio plays and podcast episodes that were broken off: one tap and it goes on
function ResumeTiles() {
  const [items, setItems] = useState([]);
  useEffect(() => { api('/resume').then((r) => setItems(r.items || [])).catch(() => {}); }, []);
  if (!items.length) return null;
  const go = async (x) => {
    try {
      if (x.kind === 'podcast') { usePlayer.getState().playEpisodes([{ ...x, feed: x.sub }]); return; }
      const [album, s] = await Promise.all([api(`/albums/${x.id}`), api(`/albums/${x.id}/spoken`)]);
      if (s.resume) usePlayer.getState().resumeAlbum(album.tracks, s.resume.trackId, s.resume.position);
      else usePlayer.getState().playTracks(album.tracks, 0);
    } catch (e) { useToast.getState().show(e.message); }
  };
  return (
    <div className="resume-tiles">
      {items.map((x) => (
        <button key={`${x.kind}${x.id}`} className="resume-tile" onClick={() => go(x)}>
          {x.kind === 'album' ? <Cover albumId={x.has_cover ? x.id : null} size={56} /> : x.image ? <img src={x.image} alt="" referrerPolicy="no-referrer" /> : <Cover albumId={null} size={56} />}
          <span>
            <b>{x.title}</b>
            <small>{L('Weiterhören', 'Continue')} · {x.sub}</small>
            {x.duration > 0 && x.kind === 'podcast' && <i><u style={{ width: `${Math.min(100, (x.position / x.duration) * 100)}%` }} /></i>}
          </span>
        </button>
      ))}
    </div>
  );
}

function NewFromFollows() {
  const lang = useApp((x) => x.settings.lang);
  const [rows, setRows] = useState(null);
  useEffect(() => { let live = true; api('/discover/upcoming').then((r) => live && setRows(Array.isArray(r) ? r : [])).catch(() => live && setRows([])); return () => { live = false; }; }, []);
  // only what is really there: a release that is still being fetched shows up once it has arrived
  const there = (rows || []).filter((r) => r.albumId || (r.total > 0 && r.have >= r.total));
  if (!there.length) return null;
  const en = lang === 'en';
  return (
    <Shelf title={en ? 'New from your artists' : 'Neu von deinen Künstlern'}>
        {there.slice(0, 12).map((r) => {
          const here = r.total > 0 ? r.have >= r.total : !!r.albumId;
          return (
            <Link key={r.id} to={r.albumId ? `/album/${r.albumId}` : `/search?q=${encodeURIComponent(`${r.artist} ${r.title}`)}`} className="newrel-item">
              {r.cover ? <img className="newrel-pic" src={r.cover} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <Cover albumId={r.albumId} size="100%" className="newrel-pic" />}
              <b>{r.title}</b>
              <span className="muted">{r.artist} · {new Date(r.date).toLocaleDateString(lang, { day: 'numeric', month: 'short' })}</span>
              <span className={`newrel-st ${here ? 'ok' : ''}`}>{here ? (en ? 'in your library' : 'in der Bibliothek') : r.have > 0 ? `${r.have}/${r.total}` : (en ? 'being fetched' : 'wird besorgt')}</span>
            </Link>
          );
        })}
    </Shelf>
  );
}

// greetings by time of day; one is picked per visit. {n} = the name. 5-10 morning, 11-17 day, 18-21 evening, 22-4 night
const GREET = {
  de: {
    morning: ['Guten Morgen, {n}', 'Moin {n}', 'Kaffee schon da, {n}?', 'Frisch aus den Federn, {n}?', 'Morgen {n}, was läuft heute?', 'Guten Morgen {n}. Zeit für Musik.'],
    day: ['Guten Tag, {n}', 'Hey {n}', 'Na {n}, was hören wir?', 'Schön dich zu sehen, {n}', 'Hallo {n}, Lautstärke hoch?', 'Mittagsmusik, {n}?'],
    evening: ['Guten Abend, {n}', 'Feierabend, {n}?', 'Na {n}, Abendprogramm?', 'Hey {n}, Zeit zum Abschalten', 'Abend {n}, was darf es sein?', 'Licht aus, Musik an, {n}'],
    night: ['Noch wach, {n}?', 'Nachtschicht, {n}?', 'Es ist spät, {n}. Leise Musik?', 'Die Nacht gehört dir, {n}', 'Kein Schlaf, {n}?', 'Nachteule {n} unterwegs'],
  },
  en: {
    morning: ['Good morning, {n}', 'Morning {n}', 'Coffee ready, {n}?', 'Rise and shine, {n}', 'Morning {n}, what is on today?'],
    day: ['Good afternoon, {n}', 'Hey {n}', 'What are we playing, {n}?', 'Nice to see you, {n}', 'Lunch music, {n}?'],
    evening: ['Good evening, {n}', 'Done for the day, {n}?', 'Hey {n}, time to unwind', 'Lights down, music up, {n}', 'Evening {n}, what will it be?'],
    night: ['Still up, {n}?', 'Night shift, {n}?', 'It is late, {n}. Something quiet?', 'The night is yours, {n}', 'Night owl {n} on the move'],
  },
};
const greetSlot = (h) => (h >= 22 || h < 5 ? 'night' : h < 11 ? 'morning' : h < 18 ? 'day' : 'evening');

export function Home() {
  const t = useT();
  const [d, err] = useFetch('/home');
  const user = useApp((s) => s.user);
  const [filter, setFilter] = useState('all');
  const h = new Date().getHours();
  const lang0 = useApp((x) => x.settings.lang);
  const [pick] = useState(() => Math.random());
  const list = (GREET[lang0 === 'en' ? 'en' : 'de'])[greetSlot(h)];
  const greet = list[Math.floor(pick * list.length)].replace('{n}', user?.name || '');
  if (err) return <div className="page"><h1>{greet}</h1><p className="muted">{err.message}</p></div>;
  if (!d) return <div className="page"><Skeleton kind="shelf" /><br /><Skeleton kind="shelf" /><br /><Skeleton kind="shelf" /></div>;
  const { playTracks } = usePlayer.getState();
  return (
    <div className="page">
      <h1 className="greet">{greet}</h1>
      <AndroidBanner />
      {(() => { const n = new Date(); const y = n.getFullYear(); return n >= new Date(y, 10, 30) && n < new Date(y + 1, 1, 1)
        ? <Link to="/recap" className="recap-banner home-recap"><b>{n.getFullYear()} · Dein Jahresrückblick</b><span>Ansehen →</span></Link> : null; })()}
      <div className="home-chips">
        {[['all', t('filterAll')], ['mixes', t('madeForYou')], ['artists', t('artists')], ['new', t('newest')]].map(([k, label]) => <button key={k} className={`chip ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k)}>{label}</button>)}
      </div>
      <DjCard />
      {filter === 'all' && <FriendsLive />}
      {filter === 'all' && <ResumeTiles />}
      {(filter === 'all' || filter === 'new') && <NewFromFollows />}
      {d.recentlyPlayed.length > 0 && (
        <div className="resume">
          <Link to={`/album/${d.recentlyPlayed[0].id}`} className="resume-cover"><Cover albumId={d.recentlyPlayed[0].has_cover ? d.recentlyPlayed[0].id : null} size="100%" className="resume-img" /></Link>
          <div className="resume-text">
            <span className="eyebrow">{t('resumeListening') || 'Weiterhören'}</span>
            <Link to={`/album/${d.recentlyPlayed[0].id}`} className="resume-title">{d.recentlyPlayed[0].title}</Link>
            <span className="muted">{d.recentlyPlayed[0].artist}</span>
            <button className="btn primary" onClick={async () => { try { const a = await api(`/albums/${d.recentlyPlayed[0].id}`); if (a.tracks?.length) playTracks(a.tracks, 0); } catch { /* ignore */ } }}><Icon n="play" size={18} /> {t('play')}</button>
          </div>
        </div>
      )}
      {d.recentlyPlayed.length > 0 && (
        <div className="quick">
          {d.recentlyPlayed.slice(0, 6).map((a) => (
            <Link key={a.id} to={`/album/${a.id}`} className="quick-item">
              <Cover albumId={a.has_cover ? a.id : null} size={56} /><span>{a.title}</span>
            </Link>
          ))}
        </div>
      )}
      {(filter === 'all' || filter === 'mixes') && d.mixes.length > 0 && (
        <Shelf title={t('madeForYou')}>
          {d.mixes.map((m, i) => (
            <button key={m.id} className="card mix" style={{ '--h': (i * 70 + 250) % 360 }} onClick={() => playTracks(m.tracks, 0)}>
              <div className="mix-art"><Icon n="wave" size={42} /><span>{t('mixOf', m.name)}</span></div>
              <div className="card-sub">{m.tracks.slice(0, 3).map((x) => x.artist).filter((v, k, a) => a.indexOf(v) === k).join(', ')}</div>
            </button>
          ))}
          {d.discover.length > 0 && (
            <button className="card mix" style={{ '--h': 170 }} onClick={() => playTracks(d.discover, 0)}>
              <div className="mix-art"><Icon n="search" size={42} /><span>{t('discover')}</span></div>
              <div className="card-sub">{t('discoverSub')}</div>
            </button>
          )}
        </Shelf>
      )}
      {(filter === 'all' || filter === 'artists') && d.radios?.length > 0 && (
        <Shelf title={t('radios')} sub={t('radiosSub')}>
          {d.radios.map((r, i) => (
            <button key={r.id} className="card radio-card" style={{ '--h': (i * 47 + 20) % 360 }} onClick={async () => { const l = await api(`/artists/${r.id}/radio`); if (l.length) playTracks(l, 0); }}>
              <div className="radio-art"><span className="radio-tag">RADIO</span><ArtistPic id={r.id} hasImage={r.has_image} size={96} /><b className="ellip">{r.name}</b></div>
              <div className="card-sub">{t('radioWith', r.name)}</div>
            </button>
          ))}
        </Shelf>
      )}
      {(filter === 'all') && d.rotation.length > 0 && (
        <Shelf title={t('rotation')}>
          {d.rotation.slice(0, 12).map((x, i) => (
            <button key={x.id} className="card" onClick={() => playTracks(d.rotation, i)}>
              <Cover albumId={x.album_id} size="100%" className="card-cover" />
              <div className="card-title">{x.title}</div><div className="card-sub">{x.artist}</div>
            </button>
          ))}
        </Shelf>
      )}
      {(filter === 'all' || filter === 'artists') && d.suggestArtists?.length > 0 && (
        <Shelf title={t('artistsForYou')} sub={t('artistsForYouSub')}>
          {d.suggestArtists.map((a) => <SuggestCard key={a.name} a={a} why={`${t('because')} ${a.because}`} />)}
        </Shelf>
      )}
      {d.moreFrom?.length > 0 && <Shelf title={t('moreFromFavs')} sub={t('moreFromFavsSub')}>{d.moreFrom.map((a) => <AlbumCard key={a.id} album={a} />)}</Shelf>}
      {d.fromFollowed?.length > 0 && <Shelf title={t('fromFollowed')} sub={t('fromFollowedSub')}>{d.fromFollowed.map((a) => <AlbumCard key={a.id} album={a} />)}</Shelf>}
      {filter === 'all' && d.recentlyPlayed.length > 0 && <Shelf title={t('recentlyPlayed')}>{d.recentlyPlayed.map((a) => <AlbumCard key={a.id} album={a} />)}</Shelf>}
      {(filter === 'all' || filter === 'new') && <Shelf title={t('newest')}>{d.newest.map((a) => <AlbumCard key={a.id} album={a} />)}</Shelf>}
      {!d.newest.length && <p className="muted">{t('empty')}</p>}
    </div>
  );
}

// a stable colour per genre, like the tiles in Spotify's "Browse all"
const hue = (s) => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
export function GenreTiles() {
  const [list] = useFetch('/genres');
  if (!list) return <Skeleton kind="rows" n={6} />;
  if (!list.length) return null;
  return (
    <section>
      <h2>Nach Genre</h2>
      <div className="genre-grid">
        {list.map((g) => (
          <Link key={g.name} to={`/genre/${encodeURIComponent(g.name)}`} className="genre-tile" style={{ '--h': hue(g.name) }}>
            <b>{g.name}</b><small>{g.tracks} Songs</small>
            {g.covers[0] && <img className="genre-art" src={coverUrl(g.covers[0])} alt="" loading="lazy" decoding="async" />}
          </Link>
        ))}
      </div>
    </section>
  );
}

export function Genres() {
  return <div className="page"><h1>Genres</h1><GenreTiles /></div>;
}

export function Genre() {
  const { name } = useParams();
  const t = useT();
  const [g, err] = useFetch(`/genres/${encodeURIComponent(name)}`);
  if (err) return <div className="page"><p className="muted">{err.message}</p></div>;
  if (!g) return <div className="page"><Skeleton kind="rows" n={10} /></div>;
  return (
    <div className="page">
      <div className="genre-head" style={{ '--h': hue(g.name) }}>
        <span className="eyebrow">Genre</span>
        <h1>{g.name}</h1>
        <div className="muted">{g.total} Songs</div>
      </div>
      <PlayHero tracks={g.tracks} />
      {g.artists.length > 0 && (
        <Shelf title={t('artists')}>
          {g.artists.map((a) => <Link key={a.id} to={`/artist/${a.id}`} className="card artist"><div className="artist-bubble">{a.name[0]}</div><div className="card-title">{a.name}</div></Link>)}
        </Shelf>
      )}
      {g.albums.length > 0 && <Shelf title={t('albums')}>{g.albums.map((a) => <AlbumCard key={a.id} album={a} />)}</Shelf>}
      <section><h2>{t('songs')}</h2><TrackList tracks={g.tracks} /></section>
    </div>
  );
}

const RECENT_KEY = 'auralis.recentSearches';
const readRecent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]').filter((x) => typeof x === 'string').slice(0, 8); } catch { return []; } };
const saveRecent = (l) => { try { localStorage.setItem(RECENT_KEY, JSON.stringify(l)); } catch { /* private mode */ } return l; };
const pushRecent = (q) => saveRecent([q, ...readRecent().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8));
const dropRecent = (q) => saveRecent(readRecent().filter((x) => x !== q));
const clearRecent = () => saveRecent([]);

export function Search() {
  const t = useT();
  const [params] = useSearchParams();
  const q = params.get('q') || '';
  const [r, setR] = useState(null);
  useEffect(() => {
    if (!q.trim()) { setR(null); return; }
    const id = setTimeout(() => api(`/search?q=${encodeURIComponent(q)}`).then(setR).catch(() => {}), 150);
    return () => clearTimeout(id);
  }, [q]);
  const none = r && !r.tracks.length && !r.albums.length && !r.artists.length && !r.playlists?.length;
  const [recent, setRecent] = useState(readRecent);
  // a search counts as "searched" once the typing stopped and it found something
  useEffect(() => {
    if (!q.trim() || !r || none) return undefined;
    const id = setTimeout(() => setRecent(pushRecent(q.trim())), 1500);
    return () => clearTimeout(id);
  }, [q, r, none]);
  const lang = useApp((x) => x.settings.lang);
  return (
    <div className="page">
      {!q.trim() && <p className="muted">{t('searchPh')}</p>}
      {!q.trim() && recent.length > 0 && (
        <section className="recent-searches">
          <div className="shelf-head"><h2>{lang === 'de' ? 'Zuletzt gesucht' : 'Recent searches'}</h2><button className="chip" onClick={() => setRecent(clearRecent())}>{lang === 'de' ? 'Löschen' : 'Clear'}</button></div>
          <div className="chips">
            {recent.map((x) => (
              <span key={x} className="rs-chip">
                <Link to={`/search?q=${encodeURIComponent(x)}`}>{x}</Link>
                <button aria-label="remove" onClick={() => setRecent(dropRecent(x))}>×</button>
              </span>
            ))}
          </div>
        </section>
      )}
      {!q.trim() && <GenreTiles />}
      {q.trim() && <h1>{t('resultsFor')} „{q}“</h1>}
      {none && <p className="muted">{t('notInLibrary')}</p>}
      {r?.artists.length > 0 && (
        <Shelf title={t('artists')}>
          {r.artists.map((a) => <Link key={a.id} to={`/artist/${a.id}`} className="card artist">{a.has_image ? <ArtistPic id={a.id} size={120} className="artist-photo" /> : <div className="artist-bubble">{a.name[0]}</div>}<div className="card-title">{a.name}</div></Link>)}
        </Shelf>
      )}
      {r?.playlists?.length > 0 && (
        <Shelf title={t('playlists')}>
          {r.playlists.map((x) => <Link key={x.id} to={`/playlist/${x.id}`} className="card"><PlaylistCover pl={x} size="100%" className="card-cover" /><div className="card-title">{x.name}</div><div className="card-sub">{x.mine ? `${x.count} ${t('tracks')}` : x.owner}</div></Link>)}
        </Shelf>
      )}
      {r?.albums.length > 0 && <Shelf title={t('albums')}>{r.albums.map((a) => <AlbumCard key={a.id} album={a} />)}</Shelf>}
      {r?.tracks.length > 0 && (
        <section><h2>{t('songs')}</h2>{groupEpisodes(r.tracks).map((g) => g.ep
          ? <Link key={g.key} to={`/album/${g.first.album_id}`} className="row" style={{ textDecoration: 'none' }}><span className="row-num" /><span className="row-main"><Cover albumId={g.first.album_id} size={40} /><span className="row-text"><span className="row-title">Folge {g.num}: {g.name}</span><span className="row-sub">{g.first.artist} · Teile {g.parts.map((p) => p.n).sort((p, q) => p - q).join(', ')} (Album öffnen)</span></span></span></Link>
          : <TrackRow key={g.x.id} track={g.x} i={g.i} list={r.tracks} />)}</section>
      )}
      {q.trim() && <h1 className="req-head">{t('requestNew')}</h1>}
      {q.trim() && <Discover q={q} />}
    </div>
  );
}

export function Library() {
  const t = useT();
  const { tab = 'liked' } = useParams();
  const tabs = ['playlists', 'albums', 'artists', 'liked', 'offline', 'downloads'];
  return (
    <div className="page">
      <h1>{t('library')}</h1>
      <div className="tabs">{tabs.map((k) => <NavLink key={k} to={`/library/${k}`} className={tab === k ? 'tab on' : 'tab'}>{t(k)}</NavLink>)}</div>
      {tab === 'albums' && <AlbumsTab />}
      {tab === 'artists' && <ArtistsTab />}
      {tab === 'playlists' && <PlaylistsTab />}
      {tab === 'liked' && <LikedTab />}
      {tab === 'offline' && <OfflineTab />}
      {tab === 'downloads' && <Downloads />}
    </div>
  );
}

// put an album into your own library (or take it out again)
function SaveAlbum({ album }) {
  const lang = useApp((x) => x.settings.lang);
  const [on, setOn] = useState(!!album.saved);
  useEffect(() => setOn(!!album.saved), [album.saved]);
  const toggle = async () => {
    const next = !on;
    setOn(next);
    try {
      await api(`/albums/${album.id}/save`, { method: next ? 'PUT' : 'DELETE' });
      fetchCache.delete(`/albums/${album.id}`);
      fetchCache.delete('/albums/saved');
      window.dispatchEvent(new Event('auralis:saved'));
    } catch (e) { setOn(!next); useToast.getState().show(e.message); }
  };
  const label = on ? (lang === 'en' ? 'Saved' : 'Gespeichert') : (lang === 'en' ? 'Save' : 'Speichern');
  return <button className={`pill ${on ? 'on' : ''}`} onClick={toggle} aria-pressed={on}><Icon n={on ? 'check' : 'plus'} size={18} /> {label}</button>;
}

function AlbumsTab() {
  const [sort, setSort] = useState('artist');
  const lang = useApp((x) => x.settings.lang);
  const [mine] = useFetch('/albums/saved');
  const [view, setView] = useState(null); // null = saved if there are any
  const show = view || (mine?.length ? 'saved' : 'all');
  const [every] = useFetch(`/albums?limit=500&sort=${sort}`, [], () => 60e3);
  const all = show === 'saved' ? mine : every;
  const t = useT();
  const [fq, setFq] = useState('');
  const k = fq.trim().toLowerCase();
  const a = all && k ? all.filter((x) => `${x.title} ${x.artist}`.toLowerCase().includes(k)) : all;
  return (
    <>
      {all && all.length > 12 && <div className="listtools"><input type="search" value={fq} onChange={(e) => setFq(e.target.value)} placeholder={t('searchInList')} aria-label={t('searchInList')} /><span className="muted tab-count">{a.length} / {all.length}</span></div>}
      <div className="chips">
        <button className={`chip ${show === 'saved' ? 'on' : ''}`} onClick={() => setView('saved')}>{lang === 'en' ? 'Saved' : 'Gespeichert'}{mine?.length ? ` (${mine.length})` : ''}</button>
        <button className={`chip ${show === 'all' ? 'on' : ''}`} onClick={() => setView('all')}>{lang === 'en' ? 'All albums' : 'Alle Alben'}</button>
      </div>
      {show === 'all' && <div className="chips">{['artist', 'title', 'year', 'recent'].map((s) => <button key={s} className={`chip ${sort === s ? 'on' : ''}`} onClick={() => setSort(s)}>{{ artist: t('artist'), title: t('album'), year: 'Jahr/Year', recent: t('newest') }[s]}</button>)}</div>}
      {show === 'saved' && mine && !mine.length && <p className="muted">{lang === 'en' ? 'Nothing saved yet. Open an album and tap “Save”.' : 'Noch nichts gespeichert. Öffne ein Album und tippe auf „Speichern“.'}</p>}
      {!a ? <Skeleton kind="grid" n={12} /> : <ChunkGrid items={a} render={(x) => <AlbumCard key={x.id} album={x} />} />}
    </>
  );
}

function ArtistsTab() {
  const t = useT();
  const [a] = useFetch('/artists');
  const [only, setOnly] = useState(false);
  const [fq, setFq] = useState('');
  const [f] = useFetch('/follows/artists');
  const [shown, more] = useChunk(a?.length || 0, 60);
  if (!a || !f) return <Skeleton kind="grid" n={12} />;
  const k = fq.trim().toLowerCase();
  const list = (only ? a.filter((x) => x.following) : a).filter((x) => !k || x.name.toLowerCase().includes(k));
  const ghosts = only ? f.filter((x) => !x.id && (!k || x.name.toLowerCase().includes(k))) : []; // followed, but nothing in the library yet
  return (
    <>
      {a.length > 12 && <div className="listtools"><input type="search" value={fq} onChange={(e) => setFq(e.target.value)} placeholder={t('searchInList')} aria-label={t('searchInList')} /><span className="muted tab-count">{list.length} / {a.length}</span></div>}
      <div className="chips">
        <button className={`chip ${!only ? 'on' : ''}`} onClick={() => setOnly(false)}>{t('all')} ({a.length})</button>
        <button className={`chip ${only ? 'on' : ''}`} onClick={() => setOnly(true)}>{t('followingList')} ({f.length})</button>
      </div>
      {only && !list.length && !ghosts.length && <p className="muted">{t('noFollows')}</p>}
      <div className="grid">
        {list.slice(0, shown).map((x) => (
          <Link key={x.id} to={`/artist/${x.id}`} className="card artist">
            <ArtistPic id={x.id} hasImage={x.has_image} albumId={x.cover_album} size="100%" className="card-cover" />
            <div className="card-title">{x.name}</div>
            <div className="card-sub">{t('artist')}</div>
            <FollowBtn name={x.name} initial={x.following} compact />
          </Link>
        ))}
        {ghosts.map((g) => (
          <div key={g.key} className="card artist ghost">
            <div className="artist-bubble">{g.name[0]}</div>
            <div className="card-title">{g.name}</div>
            <div className="card-sub">{t('waitingForMusic')}</div>
            <FollowBtn name={g.name} initial compact />
          </div>
        ))}
      </div>
      {more}
    </>
  );
}

function PlaylistsTab() {
  const t = useT();
  const nav = useNavigate();
  const [rev, setRev] = useState(0);
  const [p] = useFetch('/playlists', [rev], () => 60e3);
  const [fq, setFq] = useState('');
  const create = async () => {
    const name = prompt(t('newPlaylist'));
    if (!name) return;
    const { id } = await api('/playlists', { method: 'POST', body: { name } });
    nav(`/playlist/${id}`);
  };
  const [sp, setSp] = useSearchParams();
  useEffect(() => { if (sp.get('new')) { setSp({}, { replace: true }); create(); } }, []);
  if (!p) return <Loading />;
  const k = fq.trim().toLowerCase();
  const found = k ? p.filter((x) => x.name.toLowerCase().includes(k)) : p;
  return (
    <>
    <div className="listtools"><input type="search" value={fq} onChange={(e) => setFq(e.target.value)} placeholder={t('searchPlaylist')} aria-label={t('searchPlaylist')} /></div>
    <div className="grid lib-list">
      <Link to="/library/liked" className="card liked-card"><div className="card-cover add liked"><Icon n="heart" size={30} fill /></div><div className="card-title">Lieblingssongs</div><div className="card-sub">Playlist</div></Link>
      <button className="card mk" onClick={create}><div className="card-cover add"><Icon n="plus" size={40} /></div><div className="card-title">{t('newPlaylist')}</div></button>
      <Link to="/auto-playlist" className="card mk"><div className="card-cover add"><Icon n="queue" size={40} /></div><div className="card-title">Auto-Playlist</div></Link>
      <Link to="/podcasts" className="card mk"><div className="card-cover add"><Icon n="wave" size={40} /></div><div className="card-title">Podcasts &amp; Hörbücher</div></Link>
      <Link to="/import" className="card mk"><div className="card-cover add"><Icon n="down" size={40} /></div><div className="card-title">Playlist aus Bild</div></Link>
      {found.map((x) => (
        <Link key={x.id} to={`/playlist/${x.id}`} className="card">
          <PlaylistCover pl={x} size="100%" className="card-cover" /><div className="card-title">{x.name}</div><div className="card-sub">{x.have < x.count ? `${x.have} / ${x.count}` : x.count} {t('tracks')}{x.have < x.count && <i className="card-prog"><b style={{ width: `${Math.round((x.have / x.count) * 100)}%` }} /></i>}</div>
        </Link>
      ))}
    </div>
    </>
  );
}

function ChunkGrid({ items, render }) {
  const [shown, more] = useChunk(items.length, 48);
  return <><div className="grid lib-list">{items.slice(0, shown).map(render)}</div>{more}</>;
}

function TrackList({ tracks, empty, onRemove }) {
  const t = useT();
  const [shown, more] = useChunk(tracks?.length || 0, 80);
  if (!tracks) return <Skeleton kind="rows" n={10} />;
  if (!tracks.length) return <p className="muted">{empty || t('empty')}</p>;
  const missing = tracks.filter((x) => x.missing).length;
  return (
    <>
      <PlayHero tracks={tracks} />
      {missing > 0 && <p className="muted">{t('missingNote', missing)}</p>}
      <div className="rows">{tracks.slice(0, shown).map((x, i) => <TrackRow key={x.id} track={x} i={i} list={tracks} onRemove={onRemove} />)}</div>
      {more}
    </>
  );
}

function LikedTab() {
  const [rev, setRev] = useState(0);
  const [all] = useFetch('/likes', [rev], (d) => (d?.some((x) => x.missing) ? 30e3 : 0));
  const remove = async (x) => { await api(`/likes/wanted/${x.wanted_id}`, { method: 'DELETE' }); setRev(rev + 1); };
  // a heart taken off anywhere (row, song menu, player) removes the song from this list right away; a new heart brings the list up to date
  const [gone, setGone] = useState(() => new Set());
  useEffect(() => {
    const h = (e) => {
      const { id, liked } = e.detail || {};
      if (liked) { setGone((g) => { const n = new Set(g); n.delete(id); return n; }); setRev((r) => r + 1); } else setGone((g) => new Set(g).add(id));
    };
    window.addEventListener('auralis-liked', h);
    return () => window.removeEventListener('auralis-liked', h);
  }, []);
  const l = useMemo(() => (all ? all.filter((x) => !gone.has(x.id)) : all), [all, gone]);
  const [shown, tools] = useListTools(l);
  return (
    <>
      {l && <div className="chips"><DownloadAll tracks={l} syncKey="liked" /></div>}
      {tools}
      <TrackList tracks={shown} onRemove={remove} />
    </>
  );
}

function OfflineTab() {
  const [list, setList] = useState(null);
  const t = useT();
  const refresh = () => listOffline().then(setList);
  useEffect(() => { refresh(); }, []);
  if (!list) return <Loading />;
  return (
    <>
      <p className="muted">{t('protectNote')}</p>
      <TrackList tracks={list.map((m) => ({ ...m, liked: false }))} />
      {list.length > 0 && <button className="btn" onClick={async () => { for (const m of list) await removeOffline(m.id); refresh(); }}>{t('clearOffline')}</button>}
    </>
  );
}

// shown instead of every server page while the offline mode is on (set by hand, or because the server / network is gone):
// only what is saved on this device, nothing here needs the server
export function OfflineHome() {
  const lang = useApp((x) => x.settings.lang);
  const online = useApp((x) => x.online);
  const auto = useApp((x) => x.offlineAuto);
  const manual = useApp((x) => x.settings.offlineMode);
  const L = (de, en) => (lang === 'en' ? en : de);
  const [list, setList] = useState(null);
  const [fq, setFq] = useState('');
  const [fi, setFi] = useState(null);
  useEffect(() => { listOffline().then(setList).catch(() => setList([])); folderInfo().then(setFi).catch(() => {}); }, []);
  if (!list) return <div className="page"><Loading /></div>;
  const f = fq.trim().toLowerCase();
  const shown = list.filter((m) => !f || `${m.title} ${m.artist} ${m.album}`.toLowerCase().includes(f)).map((m) => ({ ...m, liked: false }));
  const goOnline = () => { useApp.setState({ offlineAuto: false }); useApp.getState().setSetting('offlineMode', false); };
  return (
    <div className="page off-home">
      <div className="off-head">
        <h1>{L('Offline-Modus', 'Offline mode')}</h1>
        <p className="muted">
          {online
            ? L('Nur Musik, die auf diesem Gerät gespeichert ist. Der Server wird nicht gebraucht.', 'Only music saved on this device. The server is not needed.')
            : L('Kein Netz. Du hörst, was auf diesem Gerät gespeichert ist.', 'No network. You can play what is saved on this device.')}
          {auto && ' ' + L('Sobald der Server wieder da ist, geht es von allein weiter.', 'Once the server is back this ends by itself.')}
        </p>
        {online && manual !== undefined && <button className="chip on" onClick={goOnline}>{L('Wieder online gehen', 'Go online again')}</button>}
      </div>
      {fi?.state === 'locked' && (
        <div className="banner keep" role="note">
          <span>{L('Dein Speicherordner ist nach dem Neustart gesperrt: ohne Freigabe lassen sich die Downloads nicht abspielen.', 'Your storage folder is locked after the restart: the downloads cannot play until you allow it.')}</span>
          <button className="chip on" onClick={async () => { await unlockFolder(); folderInfo().then(setFi); }}>{L('Ordner freigeben', 'Allow folder')}</button>
        </div>
      )}
      {list.length === 0 ? (
        <div className="empty-state"><p>{L('Noch nichts heruntergeladen. Lade Alben und Playlists herunter, dann hörst du sie auch ohne Server.', 'Nothing downloaded yet. Download albums and playlists to play them without the server.')}</p></div>
      ) : (
        <>
          {list.length > 12 && <div className="listtools"><input type="search" value={fq} onChange={(e) => setFq(e.target.value)} placeholder={L('In Downloads suchen', 'Search downloads')} aria-label="search" /><span className="muted tab-count">{shown.length} / {list.length}</span></div>}
          <TrackList tracks={shown} />
        </>
      )}
    </div>
  );
}

// audio plays come in parts ("001 - und der Super-Papagei (Teil 01)"): several parts of one episode collapse into one row
const EPISODE = /^(\d{1,3})\s*-\s*(.+?)\s*\(Teil\s*(\d+)\)\s*$/i;
function groupEpisodes(tracks) {
  const out = [], seen = new Map();
  tracks.forEach((x, i) => {
    const m = EPISODE.exec(x.title || '');
    if (!m) { out.push({ x, i }); return; }
    const key = x.album_id + '|' + m[1] + '|' + m[2].toLowerCase();
    if (!seen.has(key)) { const g = { ep: true, key, num: m[1], name: m[2], parts: [], first: x, i }; seen.set(key, g); out.push(g); }
    seen.get(key).parts.push({ x, n: +m[3] });
  });
  return out.map((g) => (g.ep && g.parts.length < 2 ? { x: g.first, i: g.i } : g));
}

// for audiobooks and audio plays: carry on where you were (the big play button below starts at the beginning)
function SpokenResume({ album, quiet = false }) {
  const [s, setS] = useState(null);
  const load = () => api(`/albums/${album.id}/spoken`).then(setS).catch(() => setS(null));
  useEffect(() => { load(); }, [album.id]);
  if (!s || quiet === !!s.spoken) return null;
  const mark = async (on) => { try { await api(`/albums/${album.id}/spoken`, { method: 'PUT', body: { on } }); forgetAlbum(album.id); await load(); } catch (e) { useToast.getState().show(e.message); } };
  const at = s.resume;
  if (quiet) return <button className="spoken-mark" onClick={() => mark(true)}>{L('Das ist ein Hörbuch: Stelle merken', 'This is an audiobook: remember position')}</button>;
  return (
    <div className="chips">
      {at && <button className="btn primary" onClick={() => usePlayer.getState().resumeAlbum(album.tracks, at.trackId, at.position)}>{L(`Weiterhören: Teil ${at.part}, ${fmtTime(at.position)}`, `Resume: part ${at.part}, ${fmtTime(at.position)}`)}</button>}
      <button className={`chip${s.spoken ? ' on' : ''}`} onClick={() => mark(!s.spoken)}>{s.spoken ? L('Hörbuch: Stelle wird gemerkt', 'Audiobook: position is remembered') : L('Als Hörbuch merken', 'Mark as audiobook')}</button>
    </div>
  );
}

export function Album() {
  const { id } = useParams();
  const t = useT();
  const [a, err] = useFetch(`/albums/${id}`);
  const [gap, setGap] = useState(null);
  const [gapDone, setGapDone] = useState(false);
  useEffect(() => { setGap(null); setGapDone(false); api(`/albums/${id}/gaps`).then(setGap).catch(() => {}); }, [id]);
  usePageTint(a?.has_cover ? a.id : null);
  const [more, setMore] = useState([]);
  const lang = useApp((x) => x.settings.lang);
  useEffect(() => {
    setMore([]);
    if (!a?.artist_id) return undefined;
    let live = true;
    api(`/artists/${a.artist_id}`).then((x) => { if (live) setMore((x?.albums || []).filter((y) => y.id !== a.id).slice(0, 12)); }).catch(() => {});
    return () => { live = false; };
  }, [a?.id, a?.artist_id]);
  if (err) return <div className="page"><p className="muted">{err.message}</p></div>;
  if (!a) return <div className="page"><Skeleton kind="rows" n={10} /></div>;
  const total = a.tracks.reduce((s, x) => s + x.duration, 0);
  return (
    <div className="page">
      <div className="head">
        <Cover albumId={a.has_cover ? a.id : null} size={220} className="head-cover" />
        <div className="head-text">
          <span className="eyebrow">{t('album')}</span>
          <h1>{a.title}</h1>
          <div className="muted"><Link to={`/artist/${a.artist_id}`} className="strong">{a.artist}</Link>{a.year ? ` · ${a.year}` : ''} · {a.tracks.length} {t('tracks')} · {Math.round(total / 60)} min</div>
        </div>
      </div>
      <SpokenResume album={a} />
      <PlayHero tracks={a.tracks}><SaveAlbum key={a.id} album={a} /></PlayHero>
      {gap && <div className="banner keep"><span>{L(`Nur ${gap.have} von ${gap.total} Teilen/Songs vorhanden.`, `Only ${gap.have} of ${gap.total} parts/songs available.`)}</span>{gapDone ? <span className="status requested">{L('Fehlende angefragt', 'Missing ones requested')}</span> : <button className="btn sm primary" onClick={async () => { setGapDone(true); try { await api(`/albums/${a.id}/request-rest`, { method: 'POST', body: { foreignAlbumId: gap.foreignAlbumId, deezerId: gap.deezerId } }); useToast.getState().show(t('requestedToast')); } catch (e) { setGapDone(false); useToast.getState().show(e.message); } }}>{L('Fehlende anfragen', 'Request missing')}</button>}</div>}
      <div className="chips"><DownloadAll tracks={a.tracks} syncKey={`al:${a.id}`} /><ShareBtn kind="album" id={a.id} label={t('share')} /></div>
      <div className="rows">{a.tracks.map((x, i) => <TrackRow key={x.id} track={x} i={i} list={a.tracks} showAlbum={false} showCover={false} numbered />)}</div>
      <ReleaseInfo albumId={a.id} />
      <SpokenResume album={a} quiet key={`q${a.id}`} />
      {more.length > 0 && <Shelf title={lang === 'de' ? `Mehr von ${a.artist}` : `More by ${a.artist}`}>{more.map((x) => <AlbumCard key={x.id} album={{ ...x, artist: a.artist }} />)}</Shelf>}
    </div>
  );
}

export { Artist } from './artist.jsx';

export function Notifications() {
  const t = useT();
  const lang = useApp((x) => x.settings.lang);
  const [d, setD] = useState(null);
  const nav = useNavigate();
  const unread = useApp((x) => x.unread || 0);
  const load = () => api('/notifications').then((n) => { setD(n); useApp.setState({ unread: n.unread }); }).catch(() => setD((old) => old || { items: [], unread: 0 }));
  useEffect(() => { load(); }, [unread]); // the badge counted something new: show it right away
  useLive(15e3, load);
  if (!d) return <div className="page"><Skeleton kind="rows" n={10} /></div>;
  const label = (n) => (n.type === 'new_release' ? t('newRelease') : n.type === 'upcoming' ? `${t('upcomingRelease')} ${n.body}` : n.type === 'released' ? `${t('justReleased')} ${n.body}` : n.type === 'disk_low' ? t('diskLow') : n.type === 'import_arrived' ? '' : n.type === 'quality_upgrade' ? `${t('betterQuality')}: ${n.body}` : n.body || '');
  return (
    <div className="page">
      <div className="shelf-head notif-head"><h1>{t('notifications')}</h1>
        {d.unread > 0 && <button className="chip" onClick={async () => { await api('/notifications/read', { method: 'POST' }); setD({ ...d, unread: 0, items: d.items.map((n) => ({ ...n, read: 1 })) }); useApp.setState({ unread: 0 }); }}>{t('markRead')}</button>}
        {d.items.some((n) => n.read) && <button className="chip" onClick={async () => { await api('/notifications/read', { method: 'DELETE' }); setD({ ...d, items: d.items.filter((n) => !n.read) }); }}>{t('deleteRead')}</button>}
      </div>
      {!d.items.length && <div className="empty-state"><span className="empty-ico"><Icon n="bell" size={34} /></span><b>{t('noNotifications')}</b><small>{lang === 'de' ? 'Hier meldet sich Auralis, wenn neue Alben deiner Künstler da sind, deine Wünsche erfüllt wurden oder jemand auf deine Ideen antwortet.' : 'Auralis tells you here when new albums from your artists arrive, your requests are fulfilled or someone answers your ideas.'}</small></div>}
      <div className="disc-list">
        {d.items.map((n) => (
          <div key={n.id} className={`disc-row notif ${n.read ? '' : 'unread'}`} onClick={() => n.link && nav(n.link)}>
            <Icon n={n.type === 'disk_low' ? 'settings' : 'wave'} size={22} />
            <div className="row-text"><div className="row-title"><span className="ellip">{n.type === 'import_arrived' ? t('arrivedMsg', n.title) : n.title}</span></div><div className="row-sub">{label(n)} · {new Date(n.ts).toLocaleString()}</div>{n.type === 'import_arrived' && n.body && n.body !== 'arrived' && <div className="row-sub notif-songs">{n.body.split('\n').map((l, i) => <div key={i}>{l.startsWith('+') ? t('andMore', l.slice(1)) : l}</div>)}</div>}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Playlist() {
  const { id } = useParams();
  const nav = useNavigate();
  const t = useT();
  const [rev, setRev] = useState(0);
  const [p, err] = useFetch(`/playlists/${id}`, [rev], (d) => (d?.tracks.some((x) => x.missing) ? 30e3 : 0));
  const [shown0, tools] = useListTools(p?.tracks);
  const [grp, setGrp] = useState('all');
  const lang = useApp((x) => x.settings.lang);
  usePageTint(p?.tracks?.find((x) => x.album_id)?.album_id || null);
  if (err) return <div className="page"><p className="muted">{err.message}</p></div>;
  if (!p) return <div className="page"><Skeleton kind="rows" n={10} /></div>;
  const ro = !!p.readonly;
  // "Meine Anfragen": split into whole albums and single songs; the album view puts the songs of one album together under its title
  const hasGrp = p.tracks.some((x) => x.grp);
  const nAlb = p.tracks.filter((x) => x.grp === 'album').length, nSong = p.tracks.filter((x) => x.grp === 'song').length;
  let shown = shown0;
  if (hasGrp && grp !== 'all') shown = shown0.filter((x) => x.grp === grp);
  if (hasGrp && grp === 'album') {
    const order = new Map();
    for (const x of shown) { const k = `${x.artist}|${x.album}`; if (!order.has(k)) order.set(k, order.size); }
    shown = [...shown].sort((a, b) => order.get(`${a.artist}|${a.album}`) - order.get(`${b.artist}|${b.album}`));
  }
  return (
    <div className="page">
      <div className="head">
        <PlaylistCover pl={p} size={200} className="head-cover" />
        <div className="head-text">
          <span className="eyebrow">{t('playlists')}</span>
          <h1>{p.name}</h1>
          {ro && p.owner && <Link className="muted" to={`/user/${p.owner.id}`}>{t('by')} {p.owner.name}</Link>}
          <div className="muted">{p.tracks.length} {t('tracks')} · {Math.round(p.tracks.reduce((s, x) => s + x.duration, 0) / 60)} min</div>
          {p.updated && <div className="muted">{t('updatedAt')} {new Date(p.updated).toLocaleString([], { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>}
        </div>
      </div>
      {!ro && p.kind === 'monthly' && (
        <div className="banner keep" role="note">
          <span>{t('monthlyHint')}</span>
          <button className="chip on" onClick={async () => { await api(`/playlists/${id}/keep`, { method: 'POST' }); setRev(rev + 1); useToast.getState().show(t('monthlySaved')); }}>{t('monthlyKeep')}</button>
        </div>
      )}
      {p.tracks.length > 0 && <PlayHero tracks={p.tracks} />}
      <div className="chips">
        <DownloadAll tracks={p.tracks} syncKey={`pl:${id}`} />
        {!ro && <button className={`chip ${p.public ? 'on' : ''}`} onClick={async () => { await api(`/playlists/${id}/public`, { method: 'POST', body: { public: !p.public } }); setRev(rev + 1); useToast.getState().show(p.public ? t('nowPrivate') : t('nowPublic')); }}>{p.public ? t('public') : t('private')}</button>}
        {!ro && <>
        <button className="chip" onClick={async () => { const n = prompt(t('name'), p.name); if (n) { await api(`/playlists/${id}`, { method: 'PATCH', body: { name: n } }); setRev(rev + 1); } }}>{t('name')}</button>
        {p.kind !== 'charts' && <button className="chip" onClick={async () => { if (confirm(t('delete') + '?')) { await api(`/playlists/${id}`, { method: 'DELETE' }); nav('/library/playlists'); } }}>{t('delete')}</button>}
        <label className="chip file-chip">{t('changeImage')}<input type="file" accept="image/*" hidden onChange={async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { await api(`/playlists/${id}/image`, { method: 'POST', body: { data: await toSquareJpeg(f) } }); setRev(rev + 1); } catch (x) { useToast.getState().show(x.message); } }} /></label>
        {p.has_image && <button className="chip" onClick={async () => { await api(`/playlists/${id}/image`, { method: 'DELETE' }); setRev(rev + 1); }}>{t('removeImage')}</button>}
        </>}
      </div>
      {p.tracks.some((x) => x.missing) && <p className="muted">{t('missingNote', p.tracks.filter((x) => x.missing).length)}</p>}
      {hasGrp && <p className="muted">{p.tracks.filter((x) => !x.missing).length} / {p.tracks.length} {lang === 'en' ? 'arrived, the rest unlocks by itself' : 'angekommen, der Rest wird von selbst freigeschaltet'}</p>}
      {hasGrp && (
        <div className="chips">
          <button className={`chip ${grp === 'all' ? 'on' : ''}`} onClick={() => setGrp('all')}>{t('all')} {p.tracks.length}</button>
          <button className={`chip ${grp === 'album' ? 'on' : ''}`} onClick={() => setGrp('album')}>{t('albums')} {nAlb}</button>
          <button className={`chip ${grp === 'song' ? 'on' : ''}`} onClick={() => setGrp('song')}>{t('songs')} {nSong}</button>
        </div>
      )}
      {tools}
      <div className="rows">
        {shown.map((x, i) => (
          <div key={x.entry} className="row-wrap">
            {hasGrp && grp === 'album' && (i === 0 || `${shown[i - 1].artist}|${shown[i - 1].album}` !== `${x.artist}|${x.album}`) && <h3 className="grp-h">{x.album || '—'} <small>{x.artist} · {shown.filter((y) => y.artist === x.artist && y.album === x.album && !y.missing).length}/{shown.filter((y) => y.artist === x.artist && y.album === x.album).length}</small></h3>}
            <TrackRow track={x} i={i} list={shown} />
            {!ro && !x.missing && <button className="icon-btn rm" aria-label={t('delete')} onClick={async () => { await api(`/playlists/${id}/entries/${x.entry}`, { method: 'DELETE' }); setRev(rev + 1); }}><Icon n="close" size={16} /></button>}
            {!ro && x.missing && <button className="icon-btn rm on" aria-label={t('delete')} onClick={async () => { await api(`/playlists/${id}/entries/${x.entry}`, { method: 'DELETE' }); setRev(rev + 1); }}><Icon n="close" size={16} /></button>}
          </div>
        ))}
      </div>
      {p.tracks.length > 0 && <div className="release-info muted">{p.tracks.length} {t('tracks')}, {(() => { const m = Math.round(p.tracks.reduce((n, x) => n + x.duration, 0) / 60); return m >= 60 ? `${Math.floor(m / 60)} ${lang === 'en' ? 'h' : 'Std.'} ${m % 60} min` : `${m} min`; })()}</div>}
    </div>
  );
}

// centre-crop to a square and shrink to 512 px so the upload stays small
async function toSquareJpeg(file) {
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height);
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  c.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 512, 512);
  return c.toDataURL('image/jpeg', 0.85);
}

// Android phone in a browser (Firefox, Chrome, ...): point to the app download once, can be dismissed for good
function AndroidBanner() {
  const [app, setApp] = useState(null);
  const [hide, setHide] = useState(() => { try { return !!localStorage.getItem('auralis.apkHide'); } catch { return false; } });
  const on = /Android/i.test(navigator.userAgent) && !window.Capacitor?.isNativePlatform?.() && !hide;
  useEffect(() => { if (on) { api('/companion/info').then(setApp).catch(() => {}); } }, [on]);
  if (!on || !app?.android) return null;
  return (
    <div className="recap-banner home-recap">
      <b>Auralis-App für Android</b>
      <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <a className="btn" style={{ background: '#fff', color: '#111' }} href="/api/android/download" download="Auralis.apk">Herunterladen</a>
        <button aria-label="close" onClick={() => { try { localStorage.setItem('auralis.apkHide', '1'); } catch { /* private mode */ } setHide(true); }}>✕</button>
      </span>
    </div>
  );
}
