// "Künstler": register with an artist name, then publish own songs. Admins answer requests for names that exist already.
import { Suspense, lazy, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, last, remember } from './api.js';
import { useApp, useToast } from './store.js';
import { Cover, Loading } from './components.jsx';

const StudioAdmin = lazy(() => import('./studioadmin.jsx'));

export function StudioUpload({ forUser, title, onDone }) {
  const lang = useApp((s) => s.settings.lang);
  const L = (de, en) => (lang === 'en' ? en : de);
  const [files, setFiles] = useState([]);
  const [pct, setPct] = useState(null);
  const [res, setRes] = useState(null);
  const upload = () => {
    const fd = new FormData();
    files.forEach((f) => fd.append('file', f, f.name));
    const x = new XMLHttpRequest(); // fetch has no upload progress
    x.open('POST', `/api/studio/upload${forUser ? `?for=${forUser}` : ''}`);
    x.setRequestHeader('Authorization', `Bearer ${localStorage.getItem('auralis.token')}`);
    x.upload.onprogress = (e) => e.lengthComputable && setPct(Math.round((e.loaded / e.total) * 100));
    x.onload = () => {
      setPct(null);
      try { setRes(JSON.parse(x.responseText)); } catch { setRes({ error: x.status }); }
      if (x.status === 200) setFiles([]);
      onDone?.();
    };
    x.onerror = () => { setPct(null); setRes({ error: 'network' }); };
    setPct(0); setRes(null);
    x.send(fd);
  };
  return (
    <div className="setting col">
      <b>{title}</b>
      <span className="muted">{L('Jeder Song wird eine eigene Single. Ein Bild dazu (JPG/PNG) wird das Cover. Der Dateiname wird der Titel, wenn die Datei keinen hat. Nur Musik hochladen, an der die Rechte da sind.', 'Every song becomes a single. An added picture becomes the cover. The file name is the title if the file has none. Only upload music you have the rights to.')}</span>
      <input type="file" multiple accept="audio/*,.flac,.opus,.m4a,image/*" disabled={pct !== null} onChange={(e) => { setFiles([...e.target.files]); setRes(null); }} />
      {files.length > 0 && <button className="btn primary" disabled={pct !== null} onClick={upload}>{L(`${files.length} Dateien hochladen`, `Upload ${files.length} files`)}</button>}
      {pct !== null && <><div className="bar"><i style={{ width: `${pct}%` }} /></div>{pct >= 100 && <span className="muted">{L('Wird eingelesen…', 'Processing…')}</span>}</>}
      {res && <div className="muted">{res.error ? res.error : `${L('Veröffentlicht', 'Published')}: ${res.published.join(', ') || '–'}${res.failed.length ? ` · ${L('nicht geklappt', 'failed')}: ${res.failed.join(', ')}` : ''}`}</div>}
    </div>
  );
}

export default function StudioPage() {
  const admin = useApp((s) => s.user?.role === 'admin');
  const lang = useApp((s) => s.settings.lang);
  const L = (de, en) => (lang === 'en' ? en : de);
  const toast = useToast((s) => s.show);
  const [version, setVersion] = useState(0);
  const [data, setData] = useState(() => last('/studio'));
  useEffect(() => { api('/studio').then((d) => { remember('/studio', d); setData(d); }).catch((e) => toast(e.message)); }, [version]);
  const [name, setName] = useState('');
  const reload = () => setVersion((v) => v + 1);
  if (!data) return <div className="page"><h1>{L('Für Künstler', 'For artists')}</h1><Loading /></div>;
  const me = data.account;

  const register = async (e) => {
    e.preventDefault();
    try { await api('/studio/register', { method: 'POST', body: { name } }); reload(); } catch (err) { toast(err.message); }
  };
  const answer = async (user, ok) => { try { await api(`/studio/requests/${user}`, { method: 'POST', body: { ok } }); reload(); } catch (err) { toast(err.message); } };
  const remove = async (s) => {
    if (!confirm(L(`„${s.title}“ aus der Bibliothek entfernen?`, `Remove "${s.title}" from the library?`))) return;
    try { await api(`/studio/songs/${s.id}`, { method: 'DELETE' }); reload(); } catch (err) { toast(err.message); }
  };
  return (
    <div className="page">
      <h1>{L('Für Künstler', 'For artists')}</h1>
      {data.requests.map((r) => (
        <div key={r.user_id} className="banner keep">
          <span>{L(`${r.user} möchte der Künstler „${r.name}“ sein.`, `${r.user} wants to be the artist "${r.name}".`)}</span>
          <span className="chips">
            <button className="btn sm primary" onClick={() => answer(r.user_id, true)}>{L('Freigeben', 'Approve')}</button>
            <button className="chip" onClick={() => answer(r.user_id, false)}>{L('Ablehnen', 'Decline')}</button>
          </span>
        </div>
      ))}
      {me?.status === 'blocked' && <div className="banner keep"><span>{L(`„${me.name}“ ist gesperrt. Hochladen geht nicht.`, `"${me.name}" is blocked. Uploading is off.`)}</span></div>}
      {!me && (
        <form className="setting col" onSubmit={register}>
          <b>{L('Als Künstler eintragen', 'Register as an artist')}</b>
          <span className="muted">{L('Danach kannst du eigene Musik hochladen, sie erscheint unter deinem Künstlernamen. Gibt es den Namen schon, muss ein Admin zustimmen.', 'Afterwards you can upload your own music under your artist name. If the name exists already, an admin has to agree.')}</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={L('Dein Künstlername', 'Your artist name')} />
          <button className="btn primary" disabled={name.trim().length < 2}>{L('Eintragen', 'Register')}</button>
        </form>
      )}
      {me?.status === 'pending' && <div className="banner keep"><span>{L(`„${me.name}“ wartet auf die Freigabe durch einen Admin.`, `"${me.name}" is waiting for an admin.`)}</span></div>}
      {me?.status === 'ok' && (
        <>
          <div className="setting col">
            <b>{me.name}</b>
            {me.artistId && <Link to={`/artist/${me.artistId}`}>{L('Deine Künstlerseite ansehen', 'View your artist page')}</Link>}
          </div>
          <StudioUpload title={L('Eigene Musik veröffentlichen', 'Publish your music')} onDone={reload} />
          {data.blocked?.length > 0 && <div className="setting col"><b>{L('Gesperrt', 'Blocked')}</b><span className="muted">{data.blocked.map((b) => b.title).join(', ')}</span></div>}
          {data.songs.length > 0 && (
            <div className="setting col">
              <b>{L('Deine Songs', 'Your songs')}</b>
              <div className="wanted-list">
                {data.songs.map((s) => (
                  <div key={s.id} className="wanted-item">
                    <Link to={`/album/${s.album_id}`} style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}><Cover albumId={s.has_cover ? s.album_id : null} size={44} /><span className="ellip">{s.title}</span></Link>
                    <button className="chip" onClick={() => remove(s)}>{L('Entfernen', 'Remove')}</button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
      {admin && <Suspense fallback={null}><StudioAdmin key={version} /></Suspense>}
    </div>
  );
}
