import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ensureMediaKey, getToken } from './api.js';
import { useT, useToast, usePlayer } from './store.js';
import { Icon } from './components.jsx';

const SP_RE = /open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:track|playlist|album)\/[A-Za-z0-9]{22}|spotify:(?:track|playlist|album):[A-Za-z0-9]{22}/;
const STATUS = { pending: 'wartet auf Suche', requested: 'angefragt', downloading: 'wird geladen', notfound: 'nicht gefunden', failed: 'fehlgeschlagen', found: 'da' };

// Paste one Spotify link: see what it is first, then open it in Auralis, or ask for it when it is missing.
export function SpotifyLookup() {
  const nav = useNavigate();
  const toast = useToast((s) => s.show);
  const play = usePlayer((s) => s.playTracks);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [res, setRes] = useState(null);
  const [done, setDone] = useState('');
  const [job, setJob] = useState(null);

  const [sampling, setSampling] = useState(null);
  const audio = useRef(null);
  const stopSample = () => { audio.current?.pause(); audio.current = null; setSampling(null); };
  useEffect(() => stopSample, []);
  const toggleSample = async (id) => {
    const same = sampling === id;
    if (audio.current) stopSample();
    if (same) return;
    try {
      usePlayer.getState().playing && usePlayer.getState().toggle(false);
      const a = new Audio(`/api/spotify/sample?s=${id}&k=${encodeURIComponent(await ensureMediaKey())}`);
      a.onended = stopSample; a.onerror = () => { stopSample(); toast('Keine Hörprobe verfügbar'); };
      audio.current = a; setSampling(id);
      await a.play();
    } catch { stopSample(); }
  };
  const check = async (value = text) => {
    if (!SP_RE.test(value)) { setErr('Das ist kein Spotify-Link (Song, Playlist oder Album).'); return; }
    stopSample();
    setBusy(true); setErr(''); setRes(null); setDone(''); setJob(null);
    try { setRes(await api('/spotify/preview', { method: 'POST', body: { text: value } })); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const request = async (t) => {
    try {
      const r = await api('/spotify/request', { method: 'POST', body: { title: t.title, artist: t.artist, album: t.album } });
      if (r.trackId) setDone('Der Song ist inzwischen in Auralis.');
      else setDone(r.already ? 'Wurde schon angefragt und liegt jetzt auch in deinen Songs.' : 'Angefragt. Er erscheint in „Meine Musik“, sobald er da ist.');
      check();
    } catch (e) { toast(e.message); }
  };
  const rebuild = async () => {
    setJob({ state: 'running', done: 0, total: res.count });
    try {
      const { id } = await api('/import/links', { method: 'POST', body: { text, kind: 'playlist', name: res.name, format: 'links' } });
      for (;;) {
        await new Promise((r) => setTimeout(r, 1500));
        const j = await api(`/import/links/${id}`);
        setJob(j);
        if (j.state !== 'running') break;
      }
    } catch (e) { setJob({ state: 'error', error: e.message }); }
  };

  return (
    <div className="setting col">
      <b>Spotify-Link prüfen</b>
      <span className="muted">Song-, Playlist- oder Album-Link einfügen. Du siehst zuerst, was es ist. Was Auralis nicht hat, kannst du anfragen.</span>
      <div className="row-actions">
        <input className="input" style={{ flex: 1, minWidth: 200 }} value={text} placeholder="https://open.spotify.com/track/…"
          onChange={(e) => setText(e.target.value)} onPaste={(e) => { const v = e.clipboardData.getData('text'); if (SP_RE.test(v)) { e.preventDefault(); setText(v); check(v); } }}
          onKeyDown={(e) => e.key === 'Enter' && check()} />
        <button className="btn primary" disabled={!text.trim() || busy} onClick={() => check()}>{busy ? '…' : 'Prüfen'}</button>
      </div>
      {err && <span className="err">{err}</span>}

      {res?.kind === 'track' && (
        <div className="wanted-item" style={{ alignItems: 'center', gap: 12 }}>
          <span><b>{res.title}</b><br /><span className="muted">{res.artist}{res.album ? ` · ${res.album}` : ''}</span></span>
          <span className="wanted-right">
            {res.track ? (
              <>
                <span className="status requested">in Auralis</span>
                <button className="btn primary" onClick={() => play([res.track], 0)}><Icon n="play" size={16} /> Abspielen</button>
                <button className="btn" onClick={() => nav(`/album/${res.track.album_id}`)}>Album öffnen</button>
              </>
            ) : res.requested ? (
              <>
                <span className={`status ${res.requested}`}>{STATUS[res.requested] || res.requested}</span>
                <button className="btn" onClick={() => request(res)}>Auch zu meinen Songs</button>
              </>
            ) : (
              <>
                <span className="status notfound">nicht in Auralis</span>
                {res.sample && <button className="btn" onClick={() => toggleSample(res.sample)}>{sampling === res.sample ? '■ Stopp' : '▶ Hörprobe (30 s)'}</button>}
                <button className="btn primary" onClick={() => request(res)}>Anfragen</button>
              </>
            )}
          </span>
        </div>
      )}

      {res && res.kind !== 'track' && (
        <>
          <div><b>{res.name}</b> <span className="muted">· {res.kind === 'album' ? 'Album' : 'Playlist'} · {res.count} Songs{res.capped ? ' (Spotify liefert höchstens 100)' : ''}</span></div>
          <div className="muted">{res.inLibrary} in Auralis · {res.alreadyRequested} schon angefragt · {res.toRequest} werden neu angefragt</div>
          <div className="wanted-list" style={{ maxHeight: 260, overflow: 'auto' }}>
            {res.tracks.map((t, i) => (
              <div key={i} className="wanted-item">
                <span>{t.artist} – {t.title}</span>
                <span className="wanted-right">{!t.trackId && t.sample && <button className="chip" onClick={() => toggleSample(t.sample)}>{sampling === t.sample ? '■' : '▶ 30 s'}</button>}<span className={`status ${t.trackId ? 'requested' : t.requested || 'notfound'}`}>{t.trackId ? 'in Auralis' : t.requested ? (STATUS[t.requested] || t.requested) : 'fehlt'}</span></span>
              </div>
            ))}
          </div>
          <div className="row-actions">
            <button className="btn primary" disabled={job?.state === 'running'} onClick={rebuild}>
              {job?.state === 'running' ? `${job.done} / ${job.total} …` : 'Als Playlist nachbauen, Fehlendes anfragen'}
            </button>
          </div>
          {job?.state === 'error' && <span className="err">{job.error}</span>}
          {job?.state === 'done' && job.stats && (
            <span className="muted">Playlist „{res.name}“ angelegt: {job.stats.matched} vorhanden, {job.stats.missing} fehlen und sind angefragt (schon Angefragte nicht doppelt). <Link to="/library/playlists">Zu den Playlists</Link></span>
          )}
        </>
      )}
      {done && <span className="muted">{done}</span>}
    </div>
  );
}

// Pick a few songs, say how long the playlist should be, Auralis fills it with songs that fit.
export function AutoPlaylist() {
  const nav = useNavigate();
  const toast = useToast((s) => s.show);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState([]);
  const [seeds, setSeeds] = useState([]);
  const [count, setCount] = useState(30);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const timer = useRef();

  useEffect(() => {
    clearTimeout(timer.current);
    if (q.trim().length < 2) { setHits([]); return undefined; }
    timer.current = setTimeout(() => api(`/search?q=${encodeURIComponent(q.trim())}`).then((r) => setHits(r.tracks || [])).catch(() => {}), 250);
    return () => clearTimeout(timer.current);
  }, [q]);

  const add = (t) => { if (seeds.length < 50 && !seeds.some((s) => s.id === t.id)) setSeeds([...seeds, t]); };
  const create = async () => {
    setBusy(true);
    try {
      const r = await api('/playlists/auto', { method: 'POST', body: { seeds: seeds.map((s) => s.id), count, name } });
      if (r.short) toast(`Nur ${r.count} passende Songs gefunden`);
      nav(`/playlist/${r.id}`);
    } catch (e) { toast(e.message); setBusy(false); }
  };

  return (
    <div className="page">
      <h1>Automatische Playlist</h1>
      <div className="setting col">
        <span className="muted">Such ein paar Songs aus. Auralis ergänzt Songs vom selben Künstler, Genre und aus der Zeit, dazu Songs, die in Playlists und Likes oft daneben stehen.</span>
        <input className="input" value={q} placeholder="Song oder Künstler suchen" onChange={(e) => setQ(e.target.value)} />
        {hits.length > 0 && (
          <div className="wanted-list" style={{ maxHeight: 240, overflow: 'auto' }}>
            {hits.map((t) => (
              <div key={t.id} className="wanted-item">
                <span>{t.artist} – {t.title}</span>
                <button className="chip" disabled={seeds.some((s) => s.id === t.id)} onClick={() => add(t)}>{seeds.some((s) => s.id === t.id) ? 'dabei' : 'Hinzufügen'}</button>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="setting col">
        <b>Deine Auswahl ({seeds.length})</b>
        {!seeds.length && <span className="muted">Noch nichts gewählt.</span>}
        <div className="wanted-list">
          {seeds.map((t) => (
            <div key={t.id} className="wanted-item">
              <span>{t.artist} – {t.title}</span>
              <button className="chip" onClick={() => setSeeds(seeds.filter((s) => s.id !== t.id))}>Entfernen</button>
            </div>
          ))}
        </div>
        <label className="row-actions">
          <span>Anzahl Songs</span>
          <input className="input" type="number" min={5} max={200} style={{ width: 90 }} value={count} onChange={(e) => setCount(Math.max(5, Math.min(200, +e.target.value || 30)))} />
        </label>
        <input className="input" value={name} placeholder="Name (leer = automatisch)" onChange={(e) => setName(e.target.value)} />
        <div className="row-actions">
          <button className="btn primary" disabled={!seeds.length || busy} onClick={create}>{busy ? '…' : `Playlist mit ${count} Songs erstellen`}</button>
        </div>
      </div>
    </div>
  );
}

const MASH_STATUS = { queued: 'Wartet in der Schlange', processing: 'Wird gebaut', done: 'Fertig', failed: 'Fehlgeschlagen' };

// A picture of a track list (concert programme, poster, sleeve): the text is read, you correct it, then it becomes a playlist.
// The picture is not kept: the server deletes it as soon as the text is read.
export function ImageList() {
  const nav = useNavigate();
  const toast = useToast((s) => s.show);
  const [artist, setArtist] = useState('');
  const [name, setName] = useState('');
  const [order, setOrder] = useState('artist-title');
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [done, setDone] = useState('');

  const read = async (file) => {
    if (!file) return;
    setBusy(true); setDone(''); setText('');
    try {
      const form = new FormData();
      form.append('artist', artist);
      form.append('order', order);
      form.append('file', file);
      const res = await fetch('/api/import/image', { method: 'POST', headers: { Authorization: `Bearer ${getToken()}` }, body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Bild konnte nicht gelesen werden');
      setText(data.tracks.map((t) => (t.artist ? `${t.artist} - ${t.title}` : `? - ${t.title}`)).join('\n'));
    } catch (e) { toast(e.message); }
    setBusy(false);
  };
  const build = async () => {
    const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('?'));
    if (!lines.length) { toast('Bei jeder Zeile fehlt noch der Künstler (Format: Künstler - Titel)'); return; }
    setBusy(true);
    try {
      const { id } = await api('/import/links', { method: 'POST', body: { text: lines.join('\n'), format: 'list', order: 'artist-title', name: name.trim() || 'Aus Bild' } });
      for (let i = 0; i < 60; i++) {
        const j = await api(`/import/links/${id}`);
        if (j.state === 'error') throw new Error(j.error || 'Fehlgeschlagen');
        if (j.state === 'done') {
          const s = j.stats || {};
          setDone(`${s.matched || 0} Songs sind da, ${s.missing || 0} fehlen und wurden angefragt.`);
          setText('');
          if (s.playlistIds?.[0]) nav(`/playlist/${s.playlistIds[0]}`);
          break;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
    } catch (e) { toast(e.message); }
    setBusy(false);
  };
  const unknown = text.split('\n').filter((l) => l.trim().startsWith('?')).length;

  return (
    <div className="setting col">
      <b>Playlist aus einem Bild</b>
      <span className="muted">Foto oder Screenshot einer Songliste (Konzertprogramm, Plakat, Plattenhülle). Auralis liest den Text, du prüfst ihn, dann wird eine Playlist daraus. Fehlende Songs werden angefragt. Das Bild wird nach dem Lesen sofort gelöscht.</span>
      <input className="input" value={artist} placeholder="Künstler (nur nötig, wenn im Bild nur Titel stehen)" onChange={(e) => setArtist(e.target.value)} />
      <input className="input" value={name} placeholder="Playlist-Name (leer = „Aus Bild“)" onChange={(e) => setName(e.target.value)} />
      <label className="row-actions"><span>Zeilen im Bild lauten</span>
        <select value={order} onChange={(e) => setOrder(e.target.value)}><option value="artist-title">Künstler - Titel</option><option value="title-artist">Titel - Künstler</option></select>
      </label>
      <input type="file" accept="image/*" disabled={busy} onChange={(e) => { read(e.target.files?.[0]); e.target.value = ''; }} />
      {busy && !text && <span className="muted">Bild wird gelesen …</span>}
      {text && (
        <>
          <span className="muted">Erkannt – bitte prüfen und verbessern (eine Zeile pro Song, „Künstler - Titel“){unknown ? `. ${unknown} Zeile(n) mit „?“ brauchen noch einen Künstler, sonst werden sie ausgelassen.` : '.'}</span>
          <textarea className="input" rows={12} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="row-actions"><button className="btn primary" disabled={busy} onClick={build}>{busy ? '…' : 'Playlist bauen'}</button></div>
        </>
      )}
      {done && <span className="muted">{done}</span>}
    </div>
  );
}
