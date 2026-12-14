import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, last, remember } from './api.js';
import { useApp, usePlayer, useT, useToast } from './store.js';
import { AlbumCard, SuggestCard, ArtistPic, Cover, Icon, Loading, Shelf, TrackRow, usePageTint } from './components.jsx';

const kind = (a) => (a.track_count <= 3 ? 'single' : a.track_count <= 6 ? 'ep' : 'album');

// YouTube artists: fetch new videos by themselves, if wished
function AutoLoad({ name, lang }) {
  const [on, setOn] = useState(null);
  useEffect(() => { api(`/youtube/auto?artist=${encodeURIComponent(name)}`).then((r) => setOn(r.on)).catch(() => {}); }, [name]);
  if (on === null) return null;
  return <button className={`outline txt ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => api('/youtube/auto', { method: 'PUT', body: { artist: name, on: !on } }).then((r) => setOn(r.on)).catch(() => {})}>
    {lang === 'en' ? 'Fetch new videos' : 'Neue Videos laden'}{on ? ' ✓' : ''}</button>;
}

// Spotify-style artist profile: banner, big name, play/follow, popular, discography with filters, "not in library yet", about, related
export function Artist() {
  const { id } = useParams();
  const t = useT();
  const toast = useToast((s) => s.show);
  const admin = useApp((s) => s.user?.role === 'admin');
  const lang = useApp((s) => s.settings.lang);
  const [a, setA] = useState(() => last(`/artists/${id}`));
  const [err, setErr] = useState(null);
  const [info, setInfo] = useState(() => last(`/artists/${id}/info`));
  const [catalog, setCatalog] = useState(() => last(`/artists/${id}/catalog`) || []);
  const [following, setFollowing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [filter, setFilter] = useState('all');
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState({});

  useEffect(() => {
    const seen = (path) => last(`/artists/${id}${path}`);
    const get = (path) => api(`/artists/${id}${path}`).then((d) => { remember(`/artists/${id}${path}`, d); return d; });
    setA(seen('')); setErr(null); setInfo(seen('/info')); setFollowing(!!seen('/info')?.following); setCatalog(seen('/catalog') || []); setShowAll(false); setFilter('all'); setMore(false);
    get('').then(setA).catch(setErr);
    get('/info').then((i) => { setInfo(i || {}); setFollowing(!!i?.following); }).catch(() => setInfo((old) => old || {}));
    get('/catalog').then(setCatalog).catch(() => {});
  }, [id]);

  usePageTint(a?.albums?.find((x) => x.has_cover)?.id || null);
  if (err && !a) return <div className="page"><p className="muted">{err.message}</p></div>;
  if (!a) return <Loading />;

  const toggleFollow = async () => {
    const next = !following;
    setFollowing(next);
    try {
      const r = await api(next ? '/follow' : '/unfollow', { method: 'POST', body: { name: a.name, mbid: info?.mbid } });
      if (next) toast(r.lidarr === 'following' ? t('followAuto') : t('followed'));
    } catch (e) { setFollowing(!next); toast(e.message); }
  };
  const downloadAll = async () => {
    if (!confirm(t('downloadAllConfirm', a.name))) return;
    setBusy(true);
    try { await api('/discover/deezer/artist', { method: 'POST', body: { name: a.name } }); toast(t('requestedToast')); setTimeout(() => api(`/artists/${id}/catalog`).then(setCatalog).catch(() => {}), 1500); } catch (e) { toast(`${t('failed')}: ${e.message}`); }
    setBusy(false);
  };
  const getAlbum = async (foreignAlbumId) => {
    setAsked((s) => ({ ...s, [foreignAlbumId]: 1 }));
    try { await api('/discover/album', { method: 'POST', body: { foreignAlbumId } }); toast(t('requestedToast')); } catch (e) { setAsked((s) => ({ ...s, [foreignAlbumId]: 0 })); toast(e.message); }
  };

  const heroImg = info?.banner || info?.image;
  const coverAlbum = a.albums.find((x) => x.has_cover)?.id;
  const bio = (info?.bio || '').trim();
  const stats = info?.stats;
  const when = (x) => x.released || (x.year ? `${x.year}-00-00` : '');
  const shown = filter === 'new' ? [...a.albums].sort((x, y) => when(y).localeCompare(when(x))) : a.albums.filter((x) => filter === 'all' || kind(x) === filter || (filter === 'single' && kind(x) === 'ep'));
  const missing = catalog.filter((c) => c.total > 0 && c.have < c.total);
  const popular = showAll ? a.top : a.top.slice(0, 5);
  const onlySingles = a.albums.length > 0 && a.albums.every((x) => kind(x) === 'single');
  const compact = shown.length > 12 && shown.every((x) => kind(x) === 'single');
  const years = compact ? [...shown].sort((x, y) => when(y).localeCompare(when(x)))
    .reduce((m, x) => m.set(when(x).slice(0, 4), [...(m.get(when(x).slice(0, 4)) || []), x]), new Map()) : null;

  return (
    <div className="page artist-page">
      <div className="sp-hero" style={heroImg ? { '--hero': `url(${heroImg})` } : undefined}>
        {!heroImg && <div className="sp-hero-cover"><ArtistPic id={Number(id)} albumId={coverAlbum} size={200} /></div>}
        <div className="sp-hero-text">
          <span className="sp-verified"><Icon n="check" size={14} /> {info?.type || t('artist')}{info?.status ? ` · ${info.status}` : ''}{a.youtube && !a.verified ? ` · ${lang === 'en' ? 'from YouTube' : 'von YouTube'}` : ''}</span>
          {/* sized by the longest word, so a long name is not broken in the middle of it */}
          <h1 className="sp-name" style={{ '--word': Math.max(8, ...a.name.split(/\s+/).map((w) => w.length)), '--max': a.name.length > 16 ? '68px' : '104px' }}>{a.name}</h1>
          <div className="sp-stats">{stats ? `${stats.albums} ${onlySingles ? (stats.albums === 1 ? 'Single' : 'Singles') : t('albums')} · ${stats.tracks} ${t('tracks')}${stats.plays ? ` · ${stats.plays}× ${t('playedByYou')}` : ''}` : ''}</div>
        </div>
      </div>

      <div className="sp-actions">
        {a.top.length > 0 && <button className="play-big lg" onClick={() => usePlayer.getState().playTracks(a.top, 0)} aria-label={t('play')}><Icon n="play" size={30} /></button>}
        <button className="outline" onClick={() => { usePlayer.setState({ shuffle: true }); usePlayer.getState().playTracks([...a.top], 0); }} aria-label={t('shuffle')}><Icon n="shuffle" size={20} /></button>
        <button className={`outline txt ${following ? 'on' : ''}`} onClick={toggleFollow} aria-pressed={following}>{following ? t('following') : t('follow')}</button>
        {info?.followers > 0 && <span className="muted">{info.followers} Follower</span>}
        {a.youtube && <AutoLoad name={a.name} lang={lang} />}
        {admin && <button className="outline txt" onClick={async () => { await api(`/artists/${id}/ai`, { method: 'POST', body: { ai: !a.ai } }); toast(t('saved')); }}>{t('markAiArtist')}</button>}
        <button className="outline txt" disabled={busy} onClick={downloadAll}><Icon n="down" size={16} /> {busy ? '…' : t('downloadAll')}</button>
      </div>

      {a.top.length > 0 && (
        <section>
          <h2>{t('topTracks')}</h2>
          <div className="rows">{popular.map((x, i) => <TrackRow key={x.id} track={x} i={i} list={a.top} />)}</div>
          {a.top.length > 5 && <button className="more-btn" onClick={() => setShowAll(!showAll)}>{showAll ? t('less') : t('showMore')}</button>}
        </section>
      )}

      <section>
        <h2>{t('discography')}</h2>
        <div className="chips">
          {[['all', t('popularReleases')], ['new', lang === 'en' ? 'Latest' : 'Neueste'], ['album', t('albums')], ['single', t('singlesEps')]].map(([k, l]) => (
            <button key={k} className={`chip ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k)}>{l}</button>
          ))}
        </div>
        {compact && [...years].map(([year, list]) => (
          <div key={year || 'x'} className="single-year">
            <h3>{year || '–'}</h3>
            <div className="single-list">{list.map((x) => (
              <Link key={x.id} to={`/album/${x.id}`} className="single-item">
                <Cover albumId={x.has_cover ? x.id : null} size={48} />
                <span><b>{x.title}</b><small>{x.released ? new Date(`${x.released}T12:00`).toLocaleDateString(lang === 'en' ? 'en-GB' : 'de-DE') : x.year || ''}</small></span>
              </Link>
            ))}</div>
          </div>
        ))}
        <div className="grid">{!compact && shown.map((x) => (filter === 'new'
          ? <div key={x.id}><AlbumCard album={x} /><div className="muted release-under">{x.released ? new Date(`${x.released}T12:00`).toLocaleDateString(lang === 'en' ? 'en-GB' : 'de-DE') : x.year || ''}</div></div>
          : <AlbumCard key={x.id} album={x} />))}</div>
        {!shown.length && <p className="muted">{t('empty')}</p>}
      </section>

      {missing.length > 0 && (
        <Shelf title={t('notInLibrary')} sub={admin ? undefined : undefined}>
          {missing.map((m) => (
            <div key={m.foreignAlbumId} className="card ghost">
              {m.cover ? <img className="cover card-cover" src={m.cover} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <div className="cover ph card-cover"><Icon n="wave" size={36} /></div>}
              <div className="card-title">{m.title}</div>
              <div className="card-sub">{m.year || ''} · {m.type} · {m.have}/{m.total}</div>
              <button className="btn sm primary" disabled={!!asked[m.foreignAlbumId]} onClick={() => getAlbum(m.foreignAlbumId)}><Icon n="down" size={14} /> {asked[m.foreignAlbumId] ? t('st_requested') : t('getIt')}</button>
            </div>
          ))}
        </Shelf>
      )}

      {a.similar?.length > 0 && (
        <Shelf title={t('related')}>
          {a.similar.map((r) => <SuggestCard key={r.name} a={r} why={r.id ? '' : t('notYet')} />)}
        </Shelf>
      )}

      {!a.similar?.length && info?.related?.length > 0 && (
        <Shelf title={t('related')}>
          {info.related.map((r) => <Link key={r.id} to={`/artist/${r.id}`} className="card artist"><div className="artist-bubble">{r.name[0]}</div><div className="card-title">{r.name}</div></Link>)}
        </Shelf>
      )}

      {(bio || info?.genres?.length > 0) && (
        <section className="about-card" style={heroImg ? { '--hero': `url(${heroImg})` } : undefined}>
          <div className="about-in">
            <h2>{t('about_artist')}</h2>
            {info?.genres?.length > 0 && <div className="chips">{info.genres.slice(0, 5).map((g) => <span key={g} className="chip">{g}</span>)}</div>}
            {bio && <p className={`bio ${more ? 'open' : ''}`}>{bio}</p>}
            {bio.length > 380 && <button className="chip" onClick={() => setMore(!more)}>{more ? t('less') : t('more')}</button>}
            {info?.links?.length > 0 && <div className="chips">{info.links.map((l) => <a key={l.url} className="chip" href={l.url} target="_blank" rel="noreferrer noopener">{l.name}</a>)}</div>}
          </div>
        </section>
      )}
    </div>
  );
}
