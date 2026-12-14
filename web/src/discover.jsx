import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, last, remember } from './api.js';
import { useApp, useT, useToast } from './store.js';
import { FollowBtn, Icon, Loading } from './components.jsx';

const Art = ({ src, round = false }) => (src
  ? <img className="cover disc-art" style={{ borderRadius: round ? '50%' : undefined }} src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
  : <div className="cover ph disc-art"><Icon n="wave" size={36} /></div>);

// search the web (via Lidarr / MusicBrainz) and request what is missing in the library
export function Discover({ q }) {
  const t = useT();
  const toast = useToast((s) => s.show);
  const lang = useApp((s) => s.settings.lang);
  const nav = useNavigate();
  const [r, setR] = useState(null);
  const [err, setErr] = useState('');
  const [state, setState] = useState({}); // id -> 'busy' | 'done'
  const [dz, setDz] = useState(null); // Deezer catalog results

  useEffect(() => {
    setErr('');
    if (q.trim().length < 2) { setR(null); setDz(null); return; }
    const did = setTimeout(() => api(`/discover/deezer?q=${encodeURIComponent(q)}`).then((d) => setDz({ tracks: d?.tracks || [], albums: d?.albums || [], artists: d?.artists || [] })).catch(() => setDz({ tracks: [], albums: [], artists: [] })), 300);
    const id = setTimeout(() => api(`/discover/search?q=${encodeURIComponent(q)}`).then((d) => setR({ ...d, artists: d?.artists || [], albums: d?.albums || [] })).catch((e) => { setR(null); setErr(e.message); }), 400);
    return () => { clearTimeout(id); clearTimeout(did); };
  }, [q]);

  const openArtist = async (name) => { try { const r = await api('/artists/ensure', { method: 'POST', body: { name } }); nav(`/artist/${r.id}`); } catch (e) { toast(e.message); } };
  const request = async (kind, id) => {
    setState((s) => ({ ...s, [id]: 'busy' }));
    try {
      await api(`/discover/${kind}`, { method: 'POST', body: kind === 'album' ? { foreignAlbumId: id } : { foreignArtistId: id } });
      setState((s) => ({ ...s, [id]: 'done' }));
      toast(t('requestedToast'));
    } catch (e) { setState((s) => ({ ...s, [id]: undefined })); toast(`${t('failed')}: ${e.message}`); }
  };

  const wish = async (key, path, body) => {
    setState((s) => ({ ...s, [key]: 'busy' }));
    try { const r = await api(path, { method: 'POST', body }); setState((s) => ({ ...s, [key]: 'done' })); toast(t('requestedToast') + (r.songs > 1 ? ` (${r.songs})` : '')); }
    catch (e) { setState((s) => ({ ...s, [key]: undefined })); toast(`${t('failed')}: ${e.message}`); }
  };
  const WBtn = ({ k, path, body }) => (state[k] === 'done'
    ? <span className="status requested">{t('st_requested')}</span>
    : <button className="btn primary sm" disabled={state[k] === 'busy'} onClick={() => wish(k, path, body)}><Icon n="down" size={16} /> {t('getIt')}</button>);

  const save = async (id) => {
    setState((s) => ({ ...s, [id]: 'saving' }));
    try { await api('/discover/album/save', { method: 'POST', body: { foreignAlbumId: id } }); setState((s) => ({ ...s, [id]: 'saved' })); toast(t('savedToast')); } catch (e) { setState((s) => ({ ...s, [id]: 'done' })); toast(`${t('failed')}: ${e.message}`); }
  };
  const Btn = ({ kind, id, have, asked }) => (kind === 'album' && !have && (state[id] === 'done' || state[id] === 'saving' || state[id] === 'saved' || asked)
    ? <span className="row-actions">
      <span className="status requested">{t('alreadyAsked')}</span>
      {(state[id] === 'saved' || state[id] === 'done') ? <span className="muted">{t('inMyMusic')}</span>
        : <button className="btn sm" disabled={state[id] === 'saving'} onClick={() => save(id)}>{t('addToMine')}</button>}
    </span>
    : state[id] === 'done' || have
      ? <span className="status requested">{have ? t('inLibrary') : t('st_requested')}</span>
      : <button className="btn primary sm" disabled={state[id] === 'busy'} onClick={() => request(kind, id)}><Icon n="down" size={16} /> {t('getIt')}</button>);

  // the Lidarr part may be switched off or unreachable: the Deezer results must still show, so its error only counts when there is nothing else
  if (err && dz && !dz.tracks.length && !dz.albums.length && !dz.artists.length) return <p className="muted">{t('noResults')}</p>;
  if (q.trim().length < 2) return <p className="muted">{t('discoverHint')}</p>;
  if (!dz && !r) return <Loading />;
  const rr = r || { albums: [], artists: [] };
  return (
    <>
      {dz?.artists.length > 0 && (
        <section>
          <h2>{t('artists')}</h2>
          <div className="disc-list">
            {dz.artists.map((a) => (
              <div key={'r' + a.deezerId} className="disc-row">
                <button type="button" className="disc-open" onClick={() => openArtist(a.name)} aria-label={a.name}><Art src={a.image} round /></button>
                <div className="row-text disc-link" role="button" tabIndex={0} onClick={() => openArtist(a.name)} onKeyDown={(e) => e.key === 'Enter' && openArtist(a.name)}><div className="row-title">{a.name}</div><div className="row-sub">{a.fans ? `${a.fans.toLocaleString(lang)} ${lang === 'en' ? 'fans' : 'Fans'}` : ''}</div></div>
                <button className="chip" onClick={() => openArtist(a.name)}>{t('profile')}</button>
                <FollowBtn name={a.name} compact />
                <WBtn k={'r' + a.deezerId} path="/discover/deezer/artist" body={{ name: a.name }} />
              </div>
            ))}
          </div>
        </section>
      )}
      {dz?.tracks.length > 0 && (
        <section>
          <h2>{t('songs')}</h2>
          <div className="disc-list">
            {dz.tracks.map((x) => (
              <div key={'t' + x.id} className="disc-row">
                <Art src={x.cover} />
                <div className="row-text"><div className="row-title">{x.title}</div><div className="row-sub">{x.artist}{x.album ? ` · ${x.album}` : ''}</div></div>
                <WBtn k={'t' + x.id} path="/discover/deezer/track" body={{ title: x.title, artist: x.artist, album: x.album }} />
              </div>
            ))}
          </div>
        </section>
      )}
      {dz?.albums.length > 0 && (
        <section>
          <h2>{t('albums')}</h2>
          <div className="disc-list">
            {dz.albums.map((x) => (
              <div key={'a' + x.deezerId} className="disc-row">
                <Art src={x.cover} />
                <div className="row-text"><div className="row-title">{x.title}</div><div className="row-sub">{x.artist}{x.total ? ` · ${x.total} Songs` : ''}{x.type ? ` · ${x.type}` : ''}</div></div>
                <WBtn k={'a' + x.deezerId} path="/discover/deezer/album" body={{ deezerId: x.deezerId }} />
              </div>
            ))}
          </div>
        </section>
      )}
      {rr.artists.length > 0 && !dz?.artists.length && (
        <section>
          <h2>{t('artists')}</h2>
          <div className="disc-list">
            {rr.artists.map((a) => (
              <div key={a.foreignArtistId} className="disc-row">
                <Art src={a.image} round />
                <div className="row-text"><div className="row-title">{a.name}</div><div className="row-sub">{a.info}</div></div>
                <button className="chip" onClick={async () => { try { const r = await api('/artists/ensure', { method: 'POST', body: { name: a.name } }); nav(`/artist/${r.id}`); } catch (e) { toast(e.message); } }}>{t('profile')}</button>
                <FollowBtn name={a.name} mbid={a.foreignArtistId} compact />
                <Btn kind="artist" id={a.foreignArtistId} have={a.inLidarr} />
              </div>
            ))}
          </div>
        </section>
      )}
      {rr.albums.length > 0 && (
        <section>
          <h2>{t('albums')}</h2>
          <div className="disc-list">
            {rr.albums.map((a) => (
              <div key={a.foreignAlbumId} className="disc-row">
                <Art src={a.cover} />
                <div className="row-text">
                  <div className="row-title">{a.title}</div>
                  <div className="row-sub">{a.artist}{a.year ? ` · ${a.year}` : ''}{a.type ? ` · ${a.type}` : ''}{a.inLidarr && a.total ? ` · ${a.have}/${a.total}` : ''}</div>
                </div>
                <Btn kind="album" id={a.foreignAlbumId} have={a.inLidarr && a.total > 0 && a.have >= a.total} asked={a.inLidarr} />
              </div>
            ))}
          </div>
        </section>
      )}
      {!rr.albums.length && !rr.artists.length && !dz?.tracks.length && !dz?.albums.length && !dz?.artists.length && <p className="muted">{t('noResults')}</p>}
    </>
  );
}

// per-song state from the library service: library result (both folders), real progress, requested vs delivered quality
const KIND = { active: 'Aktiv', error: 'Technischer Fehler', provider_not_found: 'Beim Anbieter nicht gefunden', done: 'Fertig', missing: 'Fehlt in der Bibliothek' };
const STATE = { not_started: 'Nicht gestartet', queued: 'In der Warteschlange', searching: 'Suche', resolving: 'Wird aufgelöst', downloading: 'Lädt', processing: 'Verarbeitung', paused: 'Pausiert', done: 'Fertig', failed: 'Fehlgeschlagen', cancelled: 'Abgebrochen', not_found: 'Nicht gefunden', skipped: 'Übersprungen' };
const VERDICT = { not_verified: 'Qualität nicht geprüft', best_available: 'Beste verfügbare Qualität', improved: 'Verbessert', kept_better: 'Bessere Datei behalten', below_target: 'Unter dem Ziel' };
function SongStatus() {
  const [d, setD] = useState(null);
  const [kind, setKind] = useState('all');
  useEffect(() => {
    let live = true, timer;
    const load = async () => { try { const r = await api('/smartlib/songs'); if (live) setD(r); } catch { /* retry */ } if (live) timer = setTimeout(load, 5000); };
    load();
    return () => { live = false; clearTimeout(timer); };
  }, []);
  if (!d?.configured) return null;
  const rows = (d.list || []).filter((r) => kind === 'all' || r.kind === kind);
  const ago = (s) => { if (!s) return '–'; const x = Math.max(0, Math.round(d.now - s)); return x < 60 ? `vor ${x} s` : x < 3600 ? `vor ${Math.round(x / 60)} min` : `vor ${Math.round(x / 3600)} h`; };
  return (
    <>
      <h2>Song-Status</h2>
      <p className="muted">Echter Stand pro Song. Das Ziel ist immer die beste Qualität. Verglichen werden beide Musikordner. {d.error ? `Fehler: ${d.error}` : ''}</p>
      <div className="chips">
        {['all', 'active', 'error', 'provider_not_found', 'missing', 'done'].map((k) => <button key={k} className={`chip ${kind === k ? 'on' : ''}`} onClick={() => setKind(k)}>{k === 'all' ? 'Alle' : KIND[k]}{k !== 'all' && d.counts?.[k] ? ` (${d.counts[k]})` : ''}</button>)}
      </div>
      <div className="disc-list">
        {rows.slice(0, 120).map((r) => {
          const stale = r.kind === 'active' && d.now - r.updatedAt > 120;
          return (
            <div key={r.wishId} className="disc-row sstat">
              <div className="row-text">
                <div className="row-title"><span className="ellip">{r.artist} – {r.title}</span></div>
                <div className="row-sub">{KIND[r.kind] || r.library} · Bibliothek: {r.library} · {STATE[r.state] || r.state}{stale ? ' · keine aktuelle Rückmeldung' : ''} · {ago(r.updatedAt)}</div>
                {(r.kind === 'active' || r.state === 'downloading' || r.state === 'processing') && (
                  <div className="sbar" role="progressbar" aria-valuenow={Math.round(r.percent)} aria-valuemin="0" aria-valuemax="100"><i style={{ width: `${Math.round(r.percent)}%` }} /><span>{Math.round(r.percent)} %{r.processing ? ` · Verarbeitung ${Math.round(r.processing)} %` : ''}</span></div>
                )}
                <div className="row-sub">Angefordert: {String(r.requested || 'best').toUpperCase()} · Geliefert: {r.delivered || '–'} · {VERDICT[r.verdict] || r.verdict}{r.message ? ` · ${r.message}` : ''}</div>
              </div>
            </div>
          );
        })}
        {!rows.length && <p className="muted">Nichts in dieser Gruppe.</p>}
      </div>
    </>
  );
}

export function Downloads() {
  const t = useT();
  const admin = useApp((s) => s.user?.role === 'admin');
  const [q, setQ] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true, timer;
    const load = async () => {
      try { const d = await api('/discover/queue'); if (live) { setQ(d); setErr(''); } } catch (e) { if (live) setErr(e.message); }
      if (live) timer = setTimeout(load, 5000);
    };
    load();
    return () => { live = false; clearTimeout(timer); };
  }, []);
  const [miss, setMiss] = useState(() => last('/discover/missing') || []);
  useEffect(() => { api('/discover/missing').then((x) => { remember('/discover/missing', x); setMiss(x); }).catch(() => {}); }, []);
  const [soon, setSoon] = useState(() => last('/discover/upcoming') || []);
  useEffect(() => { api('/discover/upcoming').then((x) => { const list = Array.isArray(x) ? x : []; remember('/discover/upcoming', list); setSoon(list); }).catch(() => {}); }, []);
  const lang = useApp((s) => s.settings.lang);
  if (err) return <p className="muted">{err}</p>;
  if (!q) return <Loading />;
  const upcoming = soon.length > 0 && (
    <>
      <h2>{lang === 'de' ? 'Neu von deinen Künstlern' : 'New from your artists'}</h2>
      <p className="muted">{lang === 'de' ? 'Neue Alben und Singles von Künstlern, denen du folgst. Auralis wünscht sie sich automatisch, die Smart Library lädt sie, dann tauchen sie in deiner Bibliothek auf.' : 'New albums and singles from artists you follow. Auralis wishes for them automatically, the smart library fetches them, then they show up in your library.'}</p>
      <div className="disc-list">
        {soon.map((a) => {
          const done = a.total > 0 && a.have >= a.total;
          return (
            <div key={a.id} className="disc-row">
              <div className="row-text"><div className="row-title">{a.title}</div><div className="row-sub">{a.artist} · {new Date(a.date).toLocaleDateString(lang === 'de' ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'short' })}{a.total ? ` · ${a.have}/${a.total}` : ''}</div></div>
              <span className={`status ${done ? '' : 'requested'}`}>{done ? (lang === 'de' ? 'in der Bibliothek' : 'in library') : (lang === 'de' ? 'wird besorgt' : 'on its way')}</span>
            </div>
          );
        })}
      </div>
    </>
  );
  const waiting = (
    miss.length > 0 && (
      <>
        <h2>{t('waitingSource')}</h2>
        <p className="muted">{t('waitingHow')}</p>
        <div className="disc-list">
          {miss.map((m) => (
            <div key={m.id} className="disc-row">
              <div className="row-text"><div className="row-title">{m.title}</div><div className="row-sub">{m.artist}{m.type ? ` · ${m.type}` : ''}{m.lastSearch ? ` · ${t('lastSearch')} ${new Date(m.lastSearch).toLocaleDateString()}` : ''}</div></div>
              <button className="btn sm" onClick={async () => { await api(`/discover/missing/${m.id}/search`, { method: 'POST' }); useToast.getState().show(t('requestedToast')); }}>{t('retry')}</button>
            </div>
          ))}
        </div>
      </>
    )
  );
  if (!q.length) return <><p className="muted">{t('noDownloads')}</p>{upcoming}{waiting}<SongStatus /></>;
  return (
    <>
    <SongStatus />
    <div className="disc-list">
      {q.map((d) => (
        <div key={d.id} className={`disc-row dl ${d.failed ? 'failed' : ''}`}>
          <div className="row-text">
            <div className="row-title">{d.title}</div>
            <div className="row-sub">{d.artist} · {t(`dl_${d.status}`) === `dl_${d.status}` ? d.status : t(`dl_${d.status}`)}{d.timeleft ? ` · ${d.timeleft}` : ''}</div>
            {d.failed && d.reason && <div className="dl-reason">{d.reason}. {t('autoRetry')}</div>}
            {!d.failed && <div className="bar"><i style={{ width: `${d.progress}%` }} /></div>}
          </div>
          {d.failed && admin ? (
            <div className="row-actions">
              <button className="btn sm" onClick={async () => { await api(`/discover/queue/${d.id}/retry`, { method: 'POST' }); useToast.getState().show(t('retryStarted')); }}>{t('otherRelease')}</button>
              <button className="btn sm" onClick={async () => { await api(`/discover/queue/${d.id}/remove`, { method: 'POST' }); setQ(q.filter((x) => x.id !== d.id)); }}>{t('discard')}</button>
            </div>
          ) : <span className="val">{d.failed ? '' : `${d.progress}%`}</span>}
        </div>
      ))}
    </div>
    {upcoming}
    {waiting}
    </>
  );
}

// admin: upload audio files straight into the library
export function Uploader() {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState(0);
  const [res, setRes] = useState(null);
  const send = (files) => {
    if (!files.length) return;
    const fd = new FormData();
    files.forEach((f) => fd.append('file', f, f.name));
    const x = new XMLHttpRequest(); // fetch has no upload progress
    x.open('POST', '/api/upload');
    x.setRequestHeader('Authorization', `Bearer ${localStorage.getItem('auralis.token')}`);
    x.upload.onprogress = (e) => e.lengthComputable && setPct(Math.round((e.loaded / e.total) * 100));
    x.onload = () => { setBusy(false); try { setRes(JSON.parse(x.responseText)); } catch { setRes({ error: x.status }); } };
    x.onerror = () => { setBusy(false); setRes({ error: 'network' }); };
    setBusy(true); setPct(0); setRes(null);
    x.send(fd);
  };
  return (
    <div className="setting col">
      <b>{t('uploadTitle')}</b>
      <span className="muted">{t('uploadHow')}</span>
      <input type="file" multiple accept="audio/*,.flac,.opus,.m4a,.wma" disabled={busy} onChange={(e) => { send([...e.target.files]); e.target.value = ''; }} />
      {busy && <div className="bar"><i style={{ width: `${pct}%` }} /></div>}
      {res && <div className="muted">{res.error ? `${t('failed')}: ${res.error}` : t('uploadDone', res.saved.length, res.skipped.length)}</div>}
    </div>
  );
}
