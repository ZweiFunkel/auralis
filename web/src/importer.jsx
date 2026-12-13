import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from './api.js';
import { useT, useToast } from './store.js';
import { Icon } from './components.jsx';

const LIKED_RE = /liked|saved|favou?rite|favorit|library|lieblings|tracks?\b.*saved/i;
const NAMES = { spotify: 'Spotify', tidal: 'Tidal' };

// Spotify without a developer app: copy the songs in the Spotify app (select, Ctrl+C), paste here
function LinkImport({ onDone }) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState('liked');
  const [name, setName] = useState('');
  const [job, setJob] = useState(null);
  const [err, setErr] = useState('');
  const [format, setFormat] = useState('links');
  const list = format !== 'links';
  const count = list ? text.split('\n').filter((l) => l.trim()).length :  (text.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:track|playlist|album)\/[A-Za-z0-9]{22}|spotify:(?:track|playlist|album):[A-Za-z0-9]{22}/g) || []).length;
  const run = async () => {
    setErr(''); setJob({ state: 'running', done: 0, total: count });
    try {
      const { id } = await api('/import/links', { method: 'POST', body: { text, kind, name, format: list ? 'list' : 'links', order: format === 'list-artist' ? 'artist-title' : 'title-artist' } });
      for (;;) {
        await new Promise((r) => setTimeout(r, 1500));
        const j = await api(`/import/links/${id}`);
        setJob(j);
        if (j.state !== 'running') { if (j.state === 'error') setErr(j.error); else { setText(''); onDone?.(); } break; }
      }
    } catch (e) { setErr(e.message); setJob(null); }
  };
  const running = job?.state === 'running';
  return (
    <div className="setting col">
      <b>Songs einfügen (Spotify-Links, Amazon Music oder Liste)</b>
      <select className="input" value={format} onChange={(e) => setFormat(e.target.value)} disabled={running}>
        <option value="links">Spotify-Links</option>
        <option value="list">Amazon Music / Liste: Titel – Künstler</option>
        <option value="list-artist">Liste: Künstler – Titel</option>
      </select>
      <span className="muted">{list ? 'Amazon Music im Browser öffnen, Songs der Playlist markieren (Strg+A), Strg+C und hier einfügen. Auch Zeilen wie "Titel - Künstler" oder Tabellen aus Excel gehen.' : 'Ohne Spotify-Entwickler-App und ohne Export. In der Spotify-App Songs markieren (Strg+A für alle), Strg+C und hier einfügen. Playlist- und Album-Links gehen auch (bis 100 Songs pro Link).'}</span>
      <textarea className="input" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={list ? 'Titel - Künstler' : 'https://open.spotify.com/track/…'} disabled={running} />
      <div className="row-actions">
        <select className="input" value={kind} onChange={(e) => setKind(e.target.value)} disabled={running}>
          <option value="liked">→ Meine Musik (Lieblingssongs)</option>
          <option value="playlist">→ Neue Playlist</option>
        </select>
        {kind === 'playlist' && <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name der Playlist" disabled={running} />}
        <button className="btn primary" disabled={!count || running} onClick={run}>{running ? `${job.done} / ${job.total} …` : `${count} ${list ? 'Zeilen' : 'Links'} importieren`}</button>
      </div>
      {err && <span className="err">{err}</span>}
      {job?.state === 'done' && job.stats && <span className="muted"><Summary s={job.stats} />{job.stats.unresolved ? ` ${job.stats.unresolved} Links nicht lesbar.` : ''}{job.stats.capped ? ' Playlist-Links liefern höchstens 100 Songs, für mehr die Songs per Strg+A kopieren.' : ''}</span>}
    </div>
  );
}

// Import from a streaming service: sign in -> see what you have -> pick what to take along -> watch the status.
export function Importer() {
  const t = useT();
  const toast = useToast((s) => s.show);
  const [params, setParams] = useSearchParams();
  const [providers, setProviders] = useState(null);
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [wanted, setWanted] = useState(null);
  const [lidarr, setLidarr] = useState(null);
  const [lastId, setLastId] = useState(null);
  const [closed, setClosed] = useState(false);
  const fileRef = useRef();

  const loadWanted = () => api('/wanted').then(setWanted).catch(() => {});
  useEffect(() => {
    loadWanted();
    api('/lidarr/status').then(setLidarr).catch(() => {});
    api('/import/providers').then(setProviders).catch(() => setProviders({}));
    api('/import/last').then((j) => j && setLastId(j.id)).catch(() => {});
  }, []);
  useEffect(() => {
    if (params.get('importError')) { toast(params.get('importError')); setParams({}, { replace: true }); }
  }, []);

  const jobId = closed ? null : params.get('import') || lastId;

  const connect = async (provider) => {
    try { location.href = (await api(`/import/${provider}/start`, { method: 'POST', body: {} })).url; } catch (e) { toast(e.message); }
  };

  const onFiles = async (files) => {
    setBusy(true);
    const out = [];
    for (const f of files) {
      const base = f.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ');
      try {
        const stats = await api('/import/file', { method: 'POST', body: { source: 'file', kind: LIKED_RE.test(f.name) ? 'liked' : 'playlist', name: base, text: await f.text() } });
        out.push({ name: f.name, stats });
      } catch (e) { out.push({ name: f.name, error: e.message }); }
    }
    setResults(out); setBusy(false); loadWanted();
    if (fileRef.current) fileRef.current.value = '';
  };

  return (
    <>
      <p className="muted">{t('importIntro')}</p>
      {lidarr && <div className={`pill-info ${lidarr.configured ? 'ok' : 'warn'}`}>{lidarr.configured ? t('lidarrOn') : t('lidarrOff')}</div>}

      {jobId ? (
        <Wizard key={jobId} id={jobId} onClose={() => { setClosed(true); setParams({}, { replace: true }); }} onDone={loadWanted} />
      ) : (
        <div className="setting col">
          <b>{t('importFromService')}</b>
          <span className="muted">{t('importFromServiceHow')}</span>
          <div className="row-actions">
            {['spotify', 'tidal'].map((p) => (
              <button key={p} className="btn primary" disabled={!providers?.[p]} onClick={() => connect(p)}>
                {t('signInWith', NAMES[p])}{p === 'tidal' ? ' (Beta)' : ''}
              </button>
            ))}
          </div>
          {providers && !providers.spotify && !providers.tidal && <span className="muted">{t('providersMissing')}</span>}
        </div>
      )}

      <LinkImport onDone={loadWanted} />

      <div className="setting col">
        <b>{t('fileImport')}</b>
        <span className="muted">{t('fileHow')}</span>
        <input ref={fileRef} type="file" multiple accept=".csv,.json,text/csv,application/json" disabled={busy} onChange={(e) => onFiles([...e.target.files])} />
        {results.map((r) => (
          <div key={r.name} className="muted">{r.name}: {r.error ? `${t('failed')} (${r.error})` : <Summary s={r.stats} />}</div>
        ))}
      </div>

      {wanted && wanted.items.length > 0 && (
        <div className="setting col">
          <div className="wanted-head">
            <b>{t('wantedTitle', wanted.total ?? wanted.items.length)}</b>
            <span className="row-actions">
              <button className="chip" onClick={() => exportCsv(wanted.items)}>{t('exportCsv')}</button>
              <button className="chip" onClick={async () => { await api('/wanted/retry-all', { method: 'POST' }); toast(t('st_pending')); loadWanted(); }}>{t('retryAll')}</button>
            </span>
          </div>
          <div className="muted">{Object.entries(wanted.counts).map(([k, n]) => `${t(`st_${k}`)}: ${n}`).join(' · ')}</div>
          <div className="wanted-list">
            {wanted.items.slice(0, 200).map((w) => (
              <div key={w.id} className="wanted-item">
                <span>{w.artist} – {w.title}
                  <small className="muted" style={{ display: 'block' }}>{t(w.f_state === 'ordered' ? 'wf_ordered' : w.f_state === 'none' ? 'wf_none' : 'wf_wait')}{w.f_state === 'ordered' && w.f_release ? `: ${w.f_release}` : ''}{w.sl ? ` · ${t('wf_sl')}` : ''}</small>
                </span>
                <span className="wanted-right">
                  <a className="buy" href={`https://bandcamp.com/search?q=${encodeURIComponent(`${w.artist} ${w.title}`)}`} target="_blank" rel="noreferrer noopener">Bandcamp</a>
                  <a className="buy" href={`https://www.amazon.de/s?k=${encodeURIComponent(`${w.artist} ${w.title}`)}&i=digital-music`} target="_blank" rel="noreferrer noopener">Amazon</a>
                  <span className={`status ${w.status}`}>{t(`st_${w.status}`)}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

function Wizard({ id, onClose, onDone }) {
  const t = useT();
  const toast = useToast((s) => s.show);
  const [job, setJob] = useState(null);
  const [sel, setSel] = useState(null); // { liked, playlists:Set }
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    let live = true;
    let timer;
    const tick = async () => {
      try {
        const j = await api(`/import/jobs/${id}`);
        if (!live) return;
        setJob(j);
        if (j.status === 'ready') setSel((s) => s || { liked: true, playlists: new Set((j.overview?.playlists || []).map((p) => p.id)) });
        if (j.status === 'loading' || j.status === 'importing') timer = setTimeout(tick, 1200);
        if (j.status === 'done') onDone?.();
      } catch (e) { if (live) setJob({ status: 'error', error: e.status === 404 ? t('importGone') : e.message, provider: '' }); }
    };
    tick();
    return () => { live = false; clearTimeout(timer); };
  }, [id]);

  // polling resumes by itself: re-run the effect's loop after the start
  useEffect(() => {
    if (job?.status !== 'importing') return undefined;
    const iv = setInterval(async () => { try { const j = await api(`/import/jobs/${id}`); setJob(j); if (j.status === 'done') { clearInterval(iv); onDone?.(); } } catch { /* retry */ } }, 1200);
    return () => clearInterval(iv);
  }, [job?.status]);

  if (!job) return <div className="setting col"><span className="muted">…</span></div>;
  const name = NAMES[job.provider] || '';
  const ov = job.overview || { liked: {}, playlists: [] };
  const chosen = sel ? (sel.liked ? 1 : 0) + sel.playlists.size : 0;
  const toggle = (pid) => setSel((s) => { const n = new Set(s.playlists); n.has(pid) ? n.delete(pid) : n.add(pid); return { ...s, playlists: n }; });

  const start = async () => {
    setStarting(true);
    try { setJob(await api(`/import/jobs/${id}/start`, { method: 'POST', body: { liked: sel.liked, playlists: [...sel.playlists] } })); } catch (e) { toast(e.message); }
    setStarting(false);
  };

  return (
    <div className="setting col wizard">
      <div className="wanted-head"><b>{name ? t('importFrom', name) : t('importNav')}</b><button className="chip" onClick={onClose}>{t('close')}</button></div>

      {job.status === 'loading' && <span className="muted">{t('importLoading', name)}</span>}
      {job.status === 'error' && <span className="err">{t('failed')}: {job.error}</span>}

      {job.status === 'ready' && sel && (
        <>
          <span className="muted">{t('importPick')}</span>
          {ov.note && <span className="muted">{ov.note}</span>}
          <div className="row-actions">
            <button className="chip" onClick={() => setSel({ liked: true, playlists: new Set(ov.playlists.map((p) => p.id)) })}>{t('selectAll')}</button>
            <button className="chip" onClick={() => setSel({ liked: false, playlists: new Set() })}>{t('selectNone')}</button>
          </div>
          <div className="wiz-list">
            <label className="wiz-item">
              <input type="checkbox" checked={sel.liked} onChange={(e) => setSel({ ...sel, liked: e.target.checked })} />
              <Icon n="heart" size={18} /><span className="wiz-name">{t('liked')}</span><span className="wiz-count">{ov.liked?.count ?? '?'}</span>
            </label>
            {ov.playlists.map((p) => (
              <label key={p.id} className="wiz-item">
                <input type="checkbox" checked={sel.playlists.has(p.id)} onChange={() => toggle(p.id)} />
                <Icon n="queue" size={18} /><span className="wiz-name">{p.name}</span><span className="wiz-count">{p.count ?? '?'}</span>
              </label>
            ))}
            {!ov.playlists.length && <span className="muted">{t('noPlaylistsFound')}</span>}
          </div>
          <button className="btn primary" disabled={!chosen || starting} onClick={start}>{t('importStart', chosen)}</button>
        </>
      )}

      {(job.status === 'importing' || job.status === 'done') && (
        <>
          <div className="wiz-list">
            {job.items.map((it) => (
              <div key={it.key} className="wiz-item static">
                <Icon n={it.kind === 'liked' ? 'heart' : 'queue'} size={18} />
                <span className="wiz-name">{it.kind === 'liked' ? t('liked') : it.name}</span>
                <span className="wiz-count">
                  {it.status === 'wait' && t('itWait')}
                  {it.status === 'run' && `${it.done ?? 0}${it.total ? ` / ${it.total}` : ''}`}
                  {it.status === 'done' && t('itDone', it.matched, it.missing)}
                  {it.status === 'error' && <span className="err" title={it.note}>{t('failed')}</span>}
                </span>
              </div>
            ))}
          </div>
          {job.status === 'importing' && <span className="muted">{t('importRunning')}</span>}
          {job.status === 'done' && job.stats && (
            <>
              <span className="status requested">{t('importDone', job.stats.tracks, job.stats.matched, job.stats.missing)}</span>
              {job.stats.missing > 0 && <span className="muted">{t('importMissingNote')}</span>}
              <div className="row-actions">
                <Link className="btn" to="/library/liked">{t('liked')}</Link>
                <Link className="btn" to="/library/playlists">{t('playlists')}</Link>
              </div>
              {job.items.some((i) => i.status === 'error') && <span className="muted">{job.items.filter((i) => i.status === 'error').map((i) => `${i.name}: ${i.note}`).join(' · ')}</span>}
            </>
          )}
        </>
      )}
    </div>
  );
}

function Summary({ s }) {
  const t = useT();
  if (!s) return null;
  return <span>{t('importSummary', s.tracks, s.matched, s.missing, s.playlists, s.liked)}</span>;
}

// the whole "still missing" list as CSV (to buy the songs, or to search for them elsewhere)
function exportCsv(items) {
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = ["Artist,Title,Album,Status", ...items.map((w) => [w.artist, w.title, w.album, w.status].map(q).join(","))].join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  a.download = "auralis-missing.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
