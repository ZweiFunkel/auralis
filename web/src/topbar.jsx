import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, squareJpeg } from './api.js';
import { useApp, useT, useToast } from './store.js';
import { ArtistPic, Avatar, Cover, Icon } from './components.jsx';
import { openProfile } from './profile.jsx';

// round profile button: phone opens the sheet, desktop a menu like Spotify's (profile, picture, settings, news, sign out)
function ProfileMenu() {
  const t = useT();
  const nav = useNavigate();
  const loc = useLocation();
  const toast = useToast((x) => x.show);
  const user = useApp((x) => x.user);
  const unread = useApp((x) => x.unread);
  const logout = useApp((x) => x.logout);
  const lang = useApp((x) => x.settings.lang);
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => { // right after signing in the user object has no picture field yet
    if (user && user.avatar === undefined && user.id) api('/me').then((m) => useApp.setState({ user: { ...user, avatar: m.avatar } })).catch(() => {});
  }, [user]);
  useEffect(() => {
    const off = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, []);
  const go = (to) => () => { setOpen(false); nav(to); };
  const pick = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try { const r = await api('/me/avatar', { method: 'POST', body: { data: await squareJpeg(f) } }); useApp.setState({ user: { ...user, avatar: r.avatar } }); toast(t('saved')); } catch (x) { toast(x.message); }
  };
  return (
    <div className="profile-wrap" ref={ref}>
      <button className="profile" aria-label={t('profile')} title={t('profile')} aria-haspopup="menu" aria-expanded={open}
        onClick={() => { if (matchMedia('(max-width: 820px)').matches) useApp.setState({ sheet: true }); else setOpen(!open); }}><Avatar user={user} size={40} /></button>
      {open && (
        <div className="menu profile-menu" role="menu">
          <button onClick={() => { setOpen(false); openProfile(); }}>{lang === 'de' ? 'Profil bearbeiten' : 'Edit profile'}</button>
          <button onClick={go('/me')}>{t('myStats')}</button>
          <button onClick={go('/people')}>{t('people')}</button>
          <button onClick={go('/history')}>{lang === 'de' ? 'Zuletzt gehört' : 'Recently played'}</button>
          <button onClick={go('/settings')}>{t('settings')}</button>
          <button onClick={() => { setOpen(false); useApp.setState({ offlineAuto: false }); useApp.getState().setSetting('offlineMode', true); }}>{lang === 'de' ? 'Offline-Modus' : 'Offline mode'}</button>
          <button onClick={() => { setOpen(false); nav(`/feedback?from=${encodeURIComponent(loc.pathname)}`); }}>{lang === 'de' ? 'Ideen & Fehler melden' : 'Ideas & bug reports'}</button>
          <hr />
          <button onClick={() => { setOpen(false); logout(); }}>{t('logout')}</button>
          {unread > 0 && <div className="profile-news"><button onClick={go('/notifications')}>{t('newNotifications', unread)}</button></div>}
        </div>
      )}
    </div>
  );
}

// Global search at the top (like Tidal): live hits from the own library, Enter opens the full search page,
// which also offers to request what is not in the library yet.
// the pages the bottom tabs lead to have nothing to go back to; everything else gets a back button
const TAB_ROOTS = /^\/($|search$|library\/)/;

export function TopBar() {
  const t = useT();
  const nav = useNavigate();
  const loc = useLocation();
  const [q, setQ] = useState('');
  const [r, setR] = useState(null);
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const input = useRef(null);
  const onSearch = loc.pathname === '/search';

  useEffect(() => { // keep the field in sync when the search page is opened by link / reload
    if (loc.pathname === '/search') setQ(new URLSearchParams(loc.search).get('q') || '');
  }, [loc.pathname, loc.search]);

  useEffect(() => { // phone: the Search tab opens an empty search page, ready to type
    if (onSearch && !new URLSearchParams(loc.search).get('q') && matchMedia('(max-width: 820px)').matches) input.current?.focus();
  }, [onSearch]);

  useEffect(() => {
    if (q.trim().length < 2) { setR(null); return; }
    const id = setTimeout(() => api(`/search?q=${encodeURIComponent(q)}`).then(setR).catch(() => {}), 200);
    return () => clearTimeout(id);
  }, [q]);

  useEffect(() => {
    const off = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, []);

  const go = () => { if (!q.trim()) return; setOpen(false); nav(`/search?q=${encodeURIComponent(q.trim())}`); };
  const none = r && !r.artists.length && !r.albums.length && !r.tracks.length;
  const close = () => setOpen(false);

  return (
    <div className={`topbar ${onSearch ? 'on-search' : ''}`}>
      {!TAB_ROOTS.test(loc.pathname) && (
        <button className="back-btn" aria-label={t('back')} onClick={() => (window.history.state?.idx > 0 ? nav(-1) : nav('/'))}><Icon n="chevron" size={24} /></button>
      )}
      <div className="tsearch" ref={box}>
        <div className="field">
          <Icon n="search" size={20} />
          <input
            ref={input} type="search" value={q} placeholder={t('search')} aria-label={t('search')} autoComplete="off"
            onChange={(e) => { setQ(e.target.value); setOpen(true); }}
            onFocus={() => setOpen(true)}
            onKeyDown={(e) => { if (e.key === 'Enter') go(); if (e.key === 'Escape') { setOpen(false); e.target.blur(); } }}
          />
        </div>
        {open && q.trim().length >= 2 && (
          <div className="sugg" role="listbox">
            {r?.artists.slice(0, 3).length > 0 && <h4>{t('artists')}</h4>}
            {r?.artists.slice(0, 3).map((a) => <Link key={`a${a.id}`} to={`/artist/${a.id}`} onClick={close}><ArtistPic id={a.id} hasImage={a.has_image} albumId={a.cover_album} size={36} />{a.name}</Link>)}
            {r?.albums.slice(0, 3).length > 0 && <h4>{t('albums')}</h4>}
            {r?.albums.slice(0, 3).map((a) => <Link key={`b${a.id}`} to={`/album/${a.id}`} onClick={close}><Cover albumId={a.has_cover === false ? null : a.id} size={36} />{a.title} <small>{a.artist}</small></Link>)}
            {r?.tracks.slice(0, 4).length > 0 && <h4>{t('songs')}</h4>}
            {r?.tracks.slice(0, 4).map((x) => <Link key={`t${x.id}`} to={`/album/${x.albumId ?? x.album_id}`} onClick={close}><Cover albumId={x.albumId ?? x.album_id} size={36} />{x.title} <small>{x.artist}</small></Link>)}
            {none && <p className="muted" style={{ margin: '8px 10px' }}>{t('notInLibrary')}</p>}
            <button className="reqrow" onClick={go}><Icon n="down" size={18} /> {t('requestNew')}: „{q.trim()}“</button>
          </div>
        )}
      </div>
      <ProfileMenu />
    </div>
  );
}
