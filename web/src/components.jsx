import { useSwipe } from './gestures.js';
import { flyToQueue } from './swipefx.js';
import { useBackClose } from './back.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { Link, useNavigate } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { api, artistImageUrl, avatarUrl, coverUrl, ensureMediaKey, mediaKeyNow, fmtTime, getToken, playlistImageUrl } from './api.js';
import { useApp, usePlayer, useT, useToast } from './store.js';
import { downloadTrack, isOffline, removeOffline } from './offline.js';
import { qualityOf } from './quality.js';

const P = {
  home: <path d="M3 11l9-8 9 8v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z" />,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></>,
  library: <><path d="M5 4v16M10 4v16" /><path d="M15 6l5 13" /></>,
  phone: <><rect x="6" y="2" width="12" height="20" rx="2.5" /><path d="M11 18h2" /></>,
  headphones: <><path d="M4 15v-3a8 8 0 0 1 16 0v3" /><rect x="3" y="14" width="4" height="6" rx="1.5" /><rect x="17" y="14" width="4" height="6" rx="1.5" /></>,
  monitor: <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>,
  play: <path d="M7 4.5v15l13-7.5z" fill="currentColor" stroke="none" />,
  pause: <><rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" /><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" /></>,
  next: <><path d="M6 5l10 7-10 7z" fill="currentColor" stroke="none" /><path d="M19 5v14" /></>,
  prev: <><path d="M18 5L8 12l10 7z" fill="currentColor" stroke="none" /><path d="M5 5v14" /></>,
  shuffle: <><path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5" /></>,
  repeat: <><path d="M17 2l4 4-4 4" /><path d="M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4" /><path d="M21 13v2a3 3 0 0 1-3 3H3" /></>,
  heart: <path d="M12 21s-8-5.2-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.800-8 11-8 11z" />,
  video: <><rect x="3" y="6" width="13" height="12" rx="2" /><path d="M16 10.500l5-3v9l-5-3z" /></>,
  share: <><circle cx="6" cy="12" r="2.6" /><circle cx="17" cy="6" r="2.6" /><circle cx="17" cy="18" r="2.6" /><path d="M8.3 10.800l6.400-3.600M8.3 13.200l6.400 3.600" /></>,
  more: <><circle cx="5" cy="12" r="1.4" fill="currentColor" /><circle cx="12" cy="12" r="1.4" fill="currentColor" /><circle cx="19" cy="12" r="1.4" fill="currentColor" /></>,
  queue: <path d="M3 6h13M3 12h13M3 18h9M17 15l5 3-5 3z" />,
  bt: <><path d="M7 7l10 10-5 5V2l5 5L7 17" /></>,
  volumeOff: <><path d="M4 9v6h4l5 4V5L8 9z" /><path d="M17 9l5 6M22 9l-5 6" /></>,
  volume: <><path d="M4 9v6h4l5 4V5L8 9z" /><path d="M16.500 8.500a5 5 0 0 1 0 7M19 6a8.500 8.500 0 0 1 0 12" /></>,
  down: <><path d="M12 4v11M7 11l5 5 5-5M5 20h14" /></>,
  check: <path d="M5 13l4 4L19 7" />,
  cast: <><path d="M3 18a3 3 0 0 1 3 3M3 13a8 8 0 0 1 8 8M3 8a13 13 0 0 1 13 13" /><path d="M3 4h18v14h-5" /></>,
  chevron: <path d="M6 9l6 6 6-6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  sleep: <path d="M21 13a9 9 0 1 1-10-10 7 7 0 0 0 10 10z" />,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  wave: <path d="M4 14v-4M8 18V6M12 21V3M16 18V6M20 14v-4" />,
  offline: <><circle cx="12" cy="12" r="9" /><path d="M8 12l3 3 5-6" /></>,
  bell: <><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.300 21a1.940 1.940 0 0 0 3.400 0" /></>,
  sparkle: <path d="M12 3l1.900 5.100L19 10l-5.100 1.900L12 17l-1.900-5.100L5 10l5.100-1.900zM19 16l.8 2.200L22 19l-2.200.8L19 22l-.8-2.200L16 19l2.200-.8z" />,
  expand: <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />,
};

export const Icon = ({ n, size = 22, fill = false, className = '' }) => (
  <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill={fill ? 'currentColor' : 'none'}
    stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{P[n]}</svg>
);

// Tidal-style quality tier from file properties. `stream` = server-side transcode setting ('original' | high | mid | low).
export function QualityBadge({ track, long = false }) {
  const stream = useApp((s) => s.settings.quality);
  const q = qualityOf(track, stream);
  if (!q || (!long && q.cls === 'lossy')) return null; // in lists only what stands out
  return <span className={`qbadge ${q.cls}`} title={q.detail}>{q.tier}{long && <em>{q.detail}</em>}</span>;
}

// grey placeholders in the shape of the content while it loads (instead of a spinner)
export function Skeleton({ kind = 'rows', n }) {
  if (kind === 'grid') return <div className="grid" aria-busy="true">{Array.from({ length: n || 8 }, (_, i) => <div key={i} className="sk-card"><div className="sk sk-sq" /><div className="sk sk-line" /><div className="sk sk-line short" /></div>)}</div>;
  if (kind === 'shelf') return <div className="shelf-row" aria-busy="true">{Array.from({ length: n || 6 }, (_, i) => <div key={i} className="sk-card"><div className="sk sk-sq" /><div className="sk sk-line" /></div>)}</div>;
  return <div className="rows" aria-busy="true">{Array.from({ length: n || 8 }, (_, i) => <div key={i} className="sk-row"><div className="sk sk-thumb" /><div className="sk-col"><div className="sk sk-line" /><div className="sk sk-line short" /></div></div>)}</div>;
}

// long lists: render a first chunk and add more as the end comes into view (like Spotify's endless lists)
export function useChunk(total, step = 60) {
  const [n, setN] = useState(step);
  const ref = useRef(null);
  useEffect(() => { setN(step); }, [total, step]);
  useEffect(() => {
    const el = ref.current;
    if (!el || n >= total) return undefined;
    const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) setN((x) => x + step); }, { rootMargin: '700px' });
    io.observe(el);
    return () => io.disconnect();
  }, [n, total, step]);
  return [Math.min(n, total), n < total ? <div ref={ref} className="sentinel" aria-hidden="true" /> : null];
}

// round profile picture of the signed-in user (falls back to the person icon)
export function Avatar({ user, size = 32 }) {
  const [bad, setBad] = useState(false);
  const [keyed, setKeyed] = useState(!!mediaKeyNow());
  const [tries, setTries] = useState(0);
  useEffect(() => { setBad(false); setTries(0); }, [user?.avatar]);
  useEffect(() => { if (!keyed) ensureMediaKey().then(() => setKeyed(true)).catch(() => {}); }, [keyed]); // the picture URL needs the media key
  if (!user?.avatar || bad || !keyed) return <span className="avatar-ph" style={{ width: size, height: size }}><Icon n="user" size={Math.round(size * 0.62)} /></span>;
  return <img className="avatar-img" style={{ width: size, height: size }} src={avatarUrl(user.id, user.avatar) + (tries ? `&r=${tries}` : '')} alt="" onError={() => { if (tries < 2) ensureMediaKey(true).then(() => setTries(tries + 1)).catch(() => setBad(true)); else setBad(true); }} />;
}

export function Cover({ albumId, size = 48, round = false, className = '' }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [albumId]);
  const style = { width: size, height: size, borderRadius: round ? '50%' : undefined };
  if (!albumId || bad) return <div className={`cover ph ${className}`} style={style}><Icon n="wave" size={typeof size === 'number' ? size * 0.4 : 48} /></div>;
  return <img className={`cover ${className}`} style={style} src={coverUrl(albumId, size)} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} />;
}

// the artist's own picture; falls back to an album cover while there is none
export function ArtistPic({ id, hasImage = true, albumId, size = 48, round = true, className = '' }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [id]);
  if (!id || !hasImage || bad) return <Cover albumId={albumId} size={size} round={round} className={className} />;
  return <img className={`cover ${className}`} style={{ width: size, height: size, borderRadius: round ? '50%' : undefined }} src={artistImageUrl(id, size)} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} />;
}

// a playlist's own picture, otherwise a 2x2 mosaic of four album covers (one cover when there are fewer)
export function PlaylistCover({ pl, size = 160, className = '' }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [pl.id, pl.has_image]);
  const style = { width: size, height: size };
  if (pl.has_image && !bad) return <img className={`cover ${className}`} style={style} src={playlistImageUrl(pl.id)} alt="" loading="lazy" onError={() => setBad(true)} />;
  const c = pl.covers || [];
  if (c.length >= 4) return <div className={`cover mosaic ${className}`} style={style}>{c.slice(0, 4).map((id) => <Cover key={id} albumId={id} size="100%" />)}</div>;
  return <Cover albumId={c[0]} size={size} className={className} />;
}

export function useClickAway(ref, fn) {
  useEffect(() => {
    const h = (e) => ref.current && !ref.current.contains(e.target) && fn();
    document.addEventListener('pointerdown', h);
    return () => document.removeEventListener('pointerdown', h);
  }, [ref, fn]);
}

import { useShare } from './share.jsx';
// "show credits": who is on the song (from the file's tags), shown in a small dialog
export const useCredits = create((set) => ({ id: null, data: null, show: (id) => { set({ id, data: null }); api(`/tracks/${id}/credits`).then((data) => set({ data })).catch(() => set({ data: { roles: [] } })); }, close: () => set({ id: null, data: null }) }));
const ROLE_DE = { artists: 'Künstler', albumartist: 'Albumkünstler', composer: 'Komponist', lyricist: 'Texter', producer: 'Produzent', remixer: 'Remixer', mixer: 'Mix', engineer: 'Tontechnik', conductor: 'Dirigent', label: 'Label', copyright: 'Copyright' };
export function CreditsHost() {
  const { id, data, close } = useCredits();
  useBackClose(!!id, close);
  if (!id) return null;
  return (
    <div className="credits-back" onClick={close}>
      <div className="credits-box" role="dialog" aria-label="Mitwirkende" onClick={(e) => e.stopPropagation()}>
        <h2>Mitwirkende</h2>
        {!data ? <p className="muted">Lädt …</p> : (
          <>
            <p><b>{data.title}</b><br /><span className="muted">{data.album}{data.year ? ` · ${data.year}` : ''}</span></p>
            {data.roles.map((r) => <div key={r.role} className="credit-row"><span className="muted">{ROLE_DE[r.role] || r.role}</span><b>{r.names.join(', ')}</b></div>)}
            {data.isrc && <div className="credit-row"><span className="muted">ISRC</span><b>{data.isrc}</b></div>}
            {!data.roles.length && <p className="muted">Keine Angaben in der Datei.</p>}
          </>
        )}
        <button className="btn" onClick={close}>Schließen</button>
      </div>
    </div>
  );
}

import { useJam, suggestToJam } from './jam.js';

// admins pick several songs with Ctrl/Shift + click and delete them from the right-click menu
const useSel = create((set) => ({ ids: new Set(), last: null, gone: new Set() }));
function pickRow(e, track, i, list) {
  const s = useSel.getState();
  const ids = new Set(s.ids);
  const from = e.shiftKey && s.last != null ? (list || []).findIndex((x) => x.id === s.last) : -1;
  if (from >= 0) for (const x of list.slice(Math.min(from, i), Math.max(from, i) + 1)) { if (x.id && !x.missing) ids.add(x.id); }
  else if (ids.has(track.id)) ids.delete(track.id); else ids.add(track.id);
  window.getSelection?.()?.removeAllRanges();
  useSel.setState({ ids, last: track.id });
}
if (typeof window !== 'undefined') window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && useSel.getState().ids.size) useSel.setState({ ids: new Set(), last: null }); });

export function TrackMenu({ track, onClose, anchor }) {
  useBackClose(true, onClose);
  const t = useT();
  const nav = useNavigate();
  const ref = useRef();
  const { playNext, addToQueue } = usePlayer.getState();
  const [offline, setOffline] = useState(false);
  const [lists, setLists] = useState(null);
  const limit = useApp((s) => s.settings.offlineLimitMB) * 1024 ** 2;
  const admin = useApp((s) => s.user?.role === 'admin');
  const toast = useToast((s) => s.show);
  const picked = useSel((s) => s.ids);
  const delIds = picked.has(track.id) && picked.size > 1 ? [...picked] : [track.id];
  const remove = async () => {
    const what = delIds.length > 1 ? `${delIds.length} Titel` : `„${track.title}“`;
    if (!confirm(`${what} wirklich löschen? Die Datei bleibt noch 7 Tage im Papierkorb auf dem Pi.`)) return;
    const res = await api('/tracks/delete', { method: 'POST', body: { ids: delIds } });
    useSel.setState((s) => ({ ids: new Set(), last: null, gone: new Set([...s.gone, ...delIds]) }));
    const p = usePlayer.getState();
    const cur = p.queue[p.index]?.id;
    const queue = p.queue.filter((q, n) => n === p.index || !delIds.includes(q.id));
    usePlayer.setState({ queue, index: Math.max(0, queue.findIndex((q) => q.id === cur)), orig: null });
    toast(res.kept ? `Aus der Bibliothek entfernt. ${res.kept} Datei(en) konnte der Server nicht löschen.` : `${res.removed} Titel gelöscht`);
  };
  useClickAway(ref, onClose);
  useEffect(() => { isOffline(track.id).then(setOffline); }, [track.id]);
  const [pq, setPq] = useState('');
  const inQueue = usePlayer.getState().queue.find((q) => q.id === track.id);
  const [liked, setLikedNow] = useState(!!(inQueue ? inQueue.liked : track.liked));
  const act = (f) => async () => { try { await f(); } catch (e) { toast(`${t('failed')}: ${e.message}`); } onClose(); };

  if (lists) {
    return (
      <><div className="menu-backdrop" onClick={(e) => { e.stopPropagation(); onClose(); }} />
      <div className="menu" ref={ref} style={anchor}>
        <div className="menu-head"><b className="ellip">{track.title}</b><span className="muted ellip">{track.artist}</span></div>
        {lists.length > 6 && <input type="search" className="menu-q" autoFocus value={pq} onChange={(e) => setPq(e.target.value)} placeholder={t('searchPlaylist')} />}
        <button onClick={act(async () => {
          const name = prompt(t('newPlaylist'));
          if (!name) return;
          const { id } = await api('/playlists', { method: 'POST', body: { name } });
          await api(`/playlists/${id}/tracks`, { method: 'POST', body: { trackIds: [track.id] } });
        })}><Icon n="plus" size={16} />{t('newPlaylist')}</button>
        {lists.filter((p) => !pq || p.name.toLowerCase().includes(pq.toLowerCase())).map((p) => (
          <button key={p.id} onClick={act(() => api(`/playlists/${p.id}/tracks`, { method: 'POST', body: { trackIds: [track.id] } }))}>{p.name}</button>
        ))}
      </div></>
    );
  }
  return (
    <><div className="menu-backdrop" onClick={(e) => { e.stopPropagation(); onClose(); }} />
    <div className="menu" ref={ref} style={anchor}>
      <div className="menu-head"><b className="ellip">{track.title}</b><span className="muted ellip">{track.artist}</span></div>
      <button onClick={() => { usePlayer.getState().setLiked(track.id, !liked); setLikedNow(!liked); toast(liked ? 'Aus Lieblingssongs entfernt' : 'Zu Lieblingssongs hinzugefügt'); onClose(); }}><Icon n="heart" size={16} fill={liked} />{liked ? 'Aus Lieblingssongs entfernen' : 'Zu Lieblingssongs hinzufügen'}</button>
      {useJam.getState().code && !useJam.getState().host && <button onClick={act(async () => { await suggestToJam(track); toast('Im Jam vorgeschlagen'); })}>Im Jam vorschlagen</button>}
      <button onClick={act(async () => playNext(track))}>{t('playNext')}</button>
      <button onClick={act(async () => addToQueue(track))}>{t('addQueue')}</button>
      <button onClick={act(async () => { const more = await api(`/tracks/${track.id}/similar`); usePlayer.getState().playTracks([track, ...more.filter((x) => x.id !== track.id)], 0); })}>{t('songRadio')}</button>
      <button onClick={() => api('/playlists').then(setLists)}>{t('addPlaylist')}</button>
      <button onClick={act(async () => {
        if (offline) await removeOffline(track.id);
        else { await downloadTrack(track, limit); toast(t('downloaded')); }
      })}>{offline ? t('removeDownload') : t('download')}</button>
      {admin && <button onClick={act(async () => { await api(`/tracks/${track.id}/ai`, { method: 'POST', body: { ai: !track.ai } }); toast(t('saved')); })}>{track.ai ? t('unmarkAi') : t('markAi')}</button>}
      <button onClick={act(async () => {
        const r = await api(`/tracks/${track.id}/video/request`, { method: 'POST' });
        toast(r.state === 'ready' ? 'Video ist schon da: im großen Player auf das Video-Symbol tippen' : r.state === 'requested' ? (r.release ? `Video wird geladen (${r.mb} MB): ${r.release}` : 'Video wurde schon angefragt') : 'Kein Musikvideo gefunden');
      })}>Musikvideo suchen</button>
      <button onClick={() => { useShare.getState().open('track', track.id); onClose(); }}>{t('share')}</button>
      <button onClick={() => { useCredits.getState().show(track.id); onClose(); }}>Mitwirkende anzeigen</button>
      <button onClick={() => { nav(`/album/${track.album_id}`); onClose(); }}>{t('goAlbum')}</button>
      <button onClick={() => { nav(`/artist/${track.artist_id}`); onClose(); }}>{t('goArtist')}</button>
      {admin && <button className="danger" onClick={act(remove)}>{delIds.length > 1 ? `${delIds.length} Titel löschen` : 'Löschen'}</button>}
    </div></>
  );
}

export function LikeBtn({ track }) {
  return track.podcast ? null : <Heart track={track} />;
}

function Heart({ track }) {
  const [liked, setLiked] = useState(track.liked);
  useEffect(() => setLiked(track.liked), [track.id, track.liked]);
  useEffect(() => {
    const h = (e) => { if (e.detail.id === track.id) setLiked(e.detail.liked); };
    window.addEventListener('auralis-liked', h);
    return () => window.removeEventListener('auralis-liked', h);
  }, [track.id]);
  const [burst, setBurst] = useState(false); // only a fresh like celebrates, not every liked heart on the page
  return (
    <button className={`icon-btn like ${liked ? 'on' : ''} ${burst && liked ? 'burst' : ''}`} aria-pressed={liked}
      onClick={(e) => { e.stopPropagation(); setBurst(!liked); setLiked(!liked); usePlayer.getState().setLiked(track.id, !liked); }}>
      <Icon n="heart" size={18} fill={liked} />
    </button>
  );
}

const STATUS_KEY = { pending: 'st_pending', requested: 'st_requested', downloading: 'st_downloading', nosource: 'st_nosource', notfound: 'st_notfound', failed: 'st_failed' };

// greyed-out placeholder for a song imported from Spotify/Tidal that is not in the library (yet)
function MissingRow({ track, i, onRemove }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const retry = async (e) => {
    e.stopPropagation(); setBusy(true);
    try { await api(`/wanted/${track.wanted_id}/retry`, { method: 'POST' }); useToast.getState().show(t('st_pending')); } catch { /* ignore */ }
    setBusy(false);
  };
  return (
    <div className="row missing" title={track.note || ''}>
      <div className="row-idx"><span className="n">{i + 1}</span></div>
      <div className="row-main">
        <Cover albumId={null} size={40} />
        <div className="row-text">
          <div className="row-title"><span className="ellip">{track.title}</span><span className={`status ${track.status}`}>{t(STATUS_KEY[track.status] || 'st_pending')}{track.status === 'downloading' && track.progress != null ? ` ${track.progress}%` : ''}</span></div>
          <div className="row-sub">{track.artist}</div>
        </div>
      </div>
      <span className="row-album" />
      <span />
      <span className="row-dur">{track.duration ? fmtTime(track.duration) : ''}</span>
      <div className="row-actions">
        {(track.status === 'notfound' || track.status === 'failed') && <button className="icon-btn" disabled={busy} onClick={retry} aria-label={t('retry')} title={t('retry')}><Icon n="repeat" size={16} /></button>}
        {onRemove && <button className="icon-btn" onClick={(e) => { e.stopPropagation(); onRemove(track); }} aria-label={t('delete')}><Icon n="close" size={16} /></button>}
      </div>
    </div>
  );
}

// the first genre of the tag ("Techno, Hardstyle, Dance" -> Techno)
export const genreOf = (t) => String(t?.genre || '').split(/[;,/\\]+/)[0].trim();

export function useListTools(tracks) {
  const t = useT();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('own');
  const shown = useMemo(() => {
    if (!tracks) return tracks;
    const k = q.trim().toLowerCase();
    let l = k ? tracks.filter((x) => `${x.title} ${x.artist} ${x.album}`.toLowerCase().includes(k)) : tracks;
    if (sort !== 'own') { const by = { title: 'title', artist: 'artist', album: 'album' }[sort]; l = [...l].sort((a, b) => String(a[by] || '').localeCompare(String(b[by] || ''), undefined, { sensitivity: 'base' })); }
    return l;
  }, [tracks, q, sort]);
  const bar = tracks && tracks.length > 8 ? (
    <div className="listtools">
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchInList')} aria-label={t('searchInList')} />
      <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label={t('sortBy')}>
        <option value="own">{t('sortOwn')}</option><option value="title">{t('sortTitle')}</option><option value="artist">{t('sortArtist')}</option><option value="album">{t('sortAlbum')}</option>
      </select>
    </div>
  ) : null;
  return [shown, bar];
}

export function TrackRow({ track, i, list, showAlbum = true, showCover = true, numbered = false, onRemove }) {
  const [menu, setMenu] = useState(false);
  const [ctx, setCtx] = useState(null); // right click: menu opens at the pointer
  const aiMode = useApp((x) => x.settings.aiMode);
  const curId = usePlayer((s) => s.queue[s.index]?.id); // all hooks before the early returns: a placeholder that turns into a real song keeps its row
  const playing = usePlayer((s) => s.playing);
  const sel = useSel((s) => s.ids.has(track.id));
  const gone = useSel((s) => s.gone.has(track.id));
  const admin = useApp((s) => s.user?.role === 'admin');
  const swipeRow = useSwipe({
    icons: { right: 'queue' },
    right: (row) => { flyToQueue(row); usePlayer.getState().addToQueue(track); useToast.getState().show(useApp.getState().settings.lang === 'en' ? 'Added to queue' : 'Zur Warteschlange hinzugefügt'); },
    threshold: 80,
  });
  if (gone) return null;
  if (track.missing) return <MissingRow track={track} i={i} onRemove={onRemove} />;
  if (track.ai && aiMode === 'hide') return null;
  const { playTracks } = usePlayer.getState();
  const active = curId === track.id;
  return (
    <div className={`row ${active ? 'active' : ''} ${sel ? 'sel' : ''}`} {...swipeRow} onDoubleClick={() => playTracks(list, i)}
      onClickCapture={(e) => { if (admin && (e.ctrlKey || e.metaKey || e.shiftKey)) { e.preventDefault(); e.stopPropagation(); pickRow(e, track, i, list); } }}
      onClick={() => matchMedia('(pointer:coarse)').matches && playTracks(list, i)}
      onContextMenu={(e) => { if (matchMedia('(pointer:coarse)').matches || innerWidth <= 820) return; e.preventDefault(); { const top = Math.max(8, Math.min(e.clientY, innerHeight - 330)); setCtx({ position: 'fixed', right: 'auto', left: Math.max(8, Math.min(e.clientX, innerWidth - 250)), top, maxHeight: innerHeight - top - 12, overflowY: 'auto' }); } setMenu(true); }}>
      <div className="row-idx" onClick={(e) => { if (!active) return playTracks(list, i); e.stopPropagation(); usePlayer.getState().toggle(); }}>
        {active && playing ? <span className="eqb"><i /><i /><i /><i /></span> : <span className="n">{numbered ? track.track_no || i + 1 : i + 1}</span>}
        <Icon n={active && playing ? 'pause' : 'play'} size={16} className="hover-play" />
      </div>
      <div className="row-main">
        {showCover && <Cover albumId={track.album_id} size={40} />}
        <div className="row-text">
          <div className="row-title"><span className="ellip">{track.title}</span>{track.ai && aiMode !== 'show' && <span className="aibadge" title={track.ai_reason || ''}>AI</span>}<QualityBadge track={track} /></div>
          <div className="row-subline">
            <Link className="row-sub" to={`/artist/${track.artist_id}`} onClick={(e) => e.stopPropagation()}>{track.artist}</Link>
            {genreOf(track) && <Link className="row-genre" to={`/genre/${encodeURIComponent(genreOf(track))}`} onClick={(e) => e.stopPropagation()}>{genreOf(track)}</Link>}
          </div>
        </div>
      </div>
      {showAlbum && <Link className="row-album" to={`/album/${track.album_id}`} onClick={(e) => e.stopPropagation()}>{track.album}</Link>}
      <LikeBtn track={track} />
      <span className="row-dur">{fmtTime(track.duration)}</span>
      <div className="menu-wrap">
        <button className="icon-btn" onClick={(e) => { e.stopPropagation(); setCtx(null); setMenu(true); }} aria-label="more"><Icon n="more" size={20} /></button>
        {menu && (ctx ? createPortal(<TrackMenu track={track} anchor={ctx} onClose={() => { setMenu(false); setCtx(null); }} />, document.body) : <TrackMenu track={track} onClose={() => setMenu(false)} />)}
      </div>
    </div>
  );
}

// Spotify-style follow button: optimistic toggle; following makes Lidarr fetch new releases automatically
export function FollowBtn({ name, mbid, initial = false, compact = false, onChange }) {
  const t = useT();
  const toast = useToast((x) => x.show);
  const [on, setOn] = useState(initial);
  useEffect(() => setOn(initial), [initial, name]);
  const toggle = async (e) => {
    e?.preventDefault(); e?.stopPropagation();
    const next = !on;
    setOn(next);
    try {
      const r = await api(next ? '/follow' : '/unfollow', { method: 'POST', body: { name, mbid } });
      if (next) toast(r.lidarr === 'following' ? t('followAuto') : t('followed'));
      onChange?.(next);
    } catch (x) { setOn(!next); toast(x.message); }
  };
  return (
    <button className={`follow-btn ${on ? 'on' : ''} ${compact ? 'compact' : ''}`} onClick={toggle} aria-pressed={on}>
      {on ? t('following') : t('follow')}
    </button>
  );
}

function AlbumCtx({ album, at, onClose }) {
  useBackClose(true, onClose);
  const ref = useRef();
  const nav = useNavigate();
  const toast = useToast((x) => x.show);
  const lang = useApp((x) => x.settings.lang);
  const L = (de, en) => (lang === 'de' ? de : en);
  useClickAway(ref, onClose);
  useEffect(() => { const k = (e) => e.key === 'Escape' && onClose(); addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [onClose]);
  const withTracks = (f) => async () => {
    onClose();
    try { const a = await api(`/albums/${album.id}`); if (a.tracks?.length) f(a.tracks); } catch (e) { toast(e.message); }
  };
  const P = usePlayer.getState();
  const items = [
    [L('Abspielen', 'Play'), 'play', withTracks((tr) => P.playTracks(tr, 0))],
    [L('Zufällig abspielen', 'Shuffle play'), 'shuffle', withTracks((tr) => { usePlayer.setState({ shuffle: true }); P.playTracks([...tr], 0); })],
    [L('Als Nächstes', 'Play next'), 'queue', withTracks((tr) => { [...tr].reverse().forEach((x) => P.playNext(x)); toast(L('Kommt als Nächstes', 'Playing next')); })],
    [L('An Warteschlange', 'Add to queue'), 'queue', withTracks((tr) => { P.addToQueue(tr); toast(L('Zur Warteschlange hinzugefügt', 'Added to queue')); })],
    [L('Zum Album', 'Go to album'), 'library', () => { onClose(); nav(`/album/${album.id}`); }],
    album.artist_id ? [L('Zum Künstler', 'Go to artist'), 'user', () => { onClose(); nav(`/artist/${album.artist_id}`); }] : null,
  ].filter(Boolean);
  return (
    <div className="menu" ref={ref} style={{ position: 'fixed', right: 'auto', ...at }} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      <div className="menu-head"><b className="ellip">{album.title}</b><span className="muted ellip">{album.artist}</span></div>
      {items.map(([label, icon, fn]) => <button key={label} onClick={fn}><Icon n={icon} size={16} /> {label}</button>)}
    </div>
  );
}

// the lines Spotify puts under an album: release date, then who owns it
export function ReleaseInfo({ albumId }) {
  const lang = useApp((s) => s.settings.lang);
  const [r, setR] = useState(null);
  useEffect(() => { setR(null); if (albumId) api(`/albums/${albumId}/release`).then(setR).catch(() => {}); }, [albumId]);
  if (!r || !(r.released || r.copyright || r.label)) return null;
  const date = r.released ? new Date(`${r.released}T12:00`).toLocaleDateString(lang === 'en' ? 'en-GB' : 'de-DE', { day: 'numeric', month: 'long', year: 'numeric' }) : r.year;
  return (
    <div className="release-info muted">
      {date && <div className="release-date">{date}</div>}
      {r.copyright ? <div>{r.copyright}</div> : r.label && <div>{r.label}</div>}
    </div>
  );
}

export function AlbumCard({ album }) {
  const [ctx, setCtx] = useState(null);
  return (
    <Link to={`/album/${album.id}`} className="card" onContextMenu={(e) => {
      if (matchMedia('(pointer:coarse)').matches || innerWidth <= 820) return;
      e.preventDefault();
      { const top = Math.max(8, Math.min(e.clientY, innerHeight - 330)); setCtx({ left: Math.max(8, Math.min(e.clientX, innerWidth - 250)), top, maxHeight: innerHeight - top - 12, overflowY: 'auto' }); }
    }}>
      <div className="card-art">
        <Cover albumId={album.has_cover ? album.id : null} size="100%" className="card-cover" />
        <button className="card-play" aria-label="play" onClick={async (e) => {
          e.preventDefault(); e.stopPropagation();
          try { const a = await api(`/albums/${album.id}`); if (a.tracks?.length) usePlayer.getState().playTracks(a.tracks, 0); } catch { /* ignore */ }
        }}><Icon n="play" size={22} /></button>
      </div>
      <div className="card-title">{album.title}</div>
      <div className="card-sub">{album.year ? `${album.year} · ` : ''}{album.artist}</div>
      {ctx && createPortal(<AlbumCtx album={album} at={ctx} onClose={() => setCtx(null)} />, document.body)}
    </Link>
  );
}

export function Shelf({ title, sub, children }) {
  const row = useRef(null);
  const [can, setCan] = useState({ l: false, r: false });
  const upd = useCallback(() => {
    const el = row.current; if (!el) return;
    setCan({ l: el.scrollLeft > 4, r: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 });
  }, []);
  useEffect(() => {
    upd();
    const el = row.current; if (!el) return undefined;
    const ro = new ResizeObserver(upd); ro.observe(el);
    return () => ro.disconnect();
  }, [upd, children]);
  const go = (dir) => { const el = row.current; el?.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: 'smooth' }); };
  return (
    <section className="shelf">
      <div className="shelf-head"><h2>{title}</h2>{sub && <span>{sub}</span>}</div>
      <div className="shelf-wrap">
        {can.l && <button className="shelf-arrow l" onClick={() => go(-1)} aria-label="←">‹</button>}
        <div className="shelf-row" ref={row} onScroll={upd}>{children}</div>
        {can.r && <button className="shelf-arrow r" onClick={() => go(1)} aria-label="→">›</button>}
      </div>
    </section>
  );
}

export function PlayHero({ tracks, onShuffle, children }) {
  const t = useT();
  const { playTracks } = usePlayer.getState();
  const ref = useRef(null);
  const [stuck, setStuck] = useState(null);
  // when the big play button scrolls out of view a slim bar with the title and a play button takes over (like Spotify)
  useEffect(() => {
    const el = ref.current;
    const main = el?.closest('.main');
    if (!el || !main || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver(([e]) => {
      const gone = !e.isIntersecting && e.boundingClientRect.bottom <= (e.rootBounds?.top ?? 0) + 4;
      if (!gone) { setStuck(null); return; }
      const r = main.getBoundingClientRect();
      setStuck({ left: r.left, width: r.width, top: r.top, title: main.querySelector('h1')?.textContent || '' });
    }, { root: main, threshold: 0 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div className="hero-actions" ref={ref}>
      <button className="play-big" onClick={() => playTracks(tracks, 0)} aria-label={t('play')}><Icon n="play" size={26} /></button>
      <button className="pill" onClick={() => { usePlayer.setState({ shuffle: true }); onShuffle ? onShuffle() : playTracks([...tracks].sort(() => Math.random() - 0.5), 0); }}>
        <Icon n="shuffle" size={18} /> {t('shuffle')}
      </button>
      {children}
      {stuck && createPortal(
        <div className="sticky-hero" style={{ left: stuck.left, width: stuck.width, top: stuck.top }}>
          <button className="play-big" onClick={() => playTracks(tracks, 0)} aria-label={t('play')}><Icon n="play" size={20} /></button>
          <b>{stuck.title}</b>
        </div>, document.body)}
    </div>
  );
}

export const Loading = () => <div className="loading"><div className="eq"><i /><i /><i /><i /></div></div>;
export const useAuthed = () => !!getToken();

// artist suggestion from the internet: opens the library artist if there is one, else the search (where it can be requested)
export function SuggestCard({ a, why }) {
  return (
    <Link to={a.id ? `/artist/${a.id}` : `/search?q=${encodeURIComponent(a.name)}`} className="card artist">
      {a.picture ? <img className="artist-bubble photo" src={a.picture} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <div className="artist-bubble">{a.name[0]}</div>}
      <div className="card-title">{a.name}</div>
      <div className="card-sub">{a.id ? why : `${why ? why + ' · ' : ''}+`}</div>
    </Link>
  );
}

// the page header takes the colour of the cover: picks the most vivid pixels (a plain average turns grey), sets --page-tint on <main>
export function usePageTint(albumId) {
  useEffect(() => {
    const main = document.querySelector('.main');
    if (!main) return undefined;
    if (!albumId) { main.style.removeProperty('--page-tint'); return undefined; }
    let live = true;
    const img = new Image();
    img.onload = () => {
      try {
        const cv = document.createElement('canvas'); cv.width = cv.height = 24;
        const ctx = cv.getContext('2d'); ctx.drawImage(img, 0, 0, 24, 24);
        const d = ctx.getImageData(0, 0, 24, 24).data;
        let r = 0, g = 0, b = 0, w = 0;
        for (let i = 0; i < d.length; i += 4) {
          const mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]);
          const sat = mx ? (mx - mn) / mx : 0, wt = sat * sat * (0.35 + mx / 400) + 0.01; // vivid and not too dark
          r += d[i] * wt; g += d[i + 1] * wt; b += d[i + 2] * wt; w += wt;
        }
        if (live) main.style.setProperty('--page-tint', `rgb(${Math.round(r / w)}, ${Math.round(g / w)}, ${Math.round(b / w)})`);
      } catch { /* tainted canvas: keep the accent */ }
    };
    img.src = coverUrl(albumId, 192);
    return () => { live = false; main.style.removeProperty('--page-tint'); };
  }, [albumId]);
}
