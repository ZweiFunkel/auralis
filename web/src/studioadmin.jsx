// Admin corner of the artist page: publish for somebody, rename / block / delete their songs, block the artist.
import { useEffect, useState } from 'react';
import { api } from './api.js';
import { useApp, useToast } from './store.js';
import { Cover } from './components.jsx';
import { StudioUpload } from './studio.jsx';

export default function StudioAdmin() {
  const lang = useApp((s) => s.settings.lang);
  const L = (de, en) => (lang === 'en' ? en : de);
  const toast = useToast((s) => s.show);
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null);
  const [user, setUser] = useState('');
  const [name, setName] = useState('');
  const load = () => api('/studio/admin').then(setData).catch((e) => toast(e.message));
  useEffect(() => { load(); }, []);
  if (!data) return null;
  const call = async (path, method = 'POST', body) => {
    try { const r = await api(path, { method, body }); if (r?.failed) toast(L(`${r.failed} Songs ließen sich nicht verschieben`, `${r.failed} songs could not be moved`)); } catch (e) { toast(e.message); }
    load();
  };
  const create = async (e) => { e.preventDefault(); await call('/studio/admin/artists', 'POST', { user: +user, name }); setUser(''); setName(''); };
  const rename = (s) => { const title = prompt(L('Neuer Titel', 'New title'), s.title); if (title && title.trim() !== s.title) call(`/studio/admin/songs/${s.id}/rename`, 'POST', { title }); };

  return (
    <div className="setting col">
      <b>{L('Verwaltung (Admin)', 'Management (admin)')}</b>
      {data.artists.filter((a) => a.status !== 'pending').map((a) => (
        <div key={a.user_id} className="studio-artist">
          <button className="studio-head" onClick={() => setOpen(open === a.user_id ? null : a.user_id)} aria-expanded={open === a.user_id}>
            <b>{a.name}</b>
            <span className="muted">{a.user} · {a.songs.length} Songs{a.blocked.length ? ` · ${a.blocked.length} ${L('gesperrt', 'blocked')}` : ''}{a.status === 'blocked' ? ` · ${L('Künstler gesperrt', 'artist blocked')}` : ''}</span>
          </button>
          {open === a.user_id && (
            <div className="studio-body">
              <div className="chips">
                <button className="chip" onClick={() => { const on = a.status !== 'blocked'; if (confirm(on ? L(`„${a.name}“ sperren? Alle Songs verschwinden aus der Bibliothek (Likes und Playlist-Einträge gehen verloren), Hochladen geht nicht mehr.`, `Block "${a.name}"? All songs disappear from the library (likes and playlist entries are lost), no more uploads.`) : L(`Sperre für „${a.name}“ aufheben? Alle Songs kommen zurück.`, `Unblock "${a.name}"? All songs come back.`))) call(`/studio/admin/artists/${a.user_id}/block`, 'POST', { on }); }}>
                  {a.status === 'blocked' ? L('Künstler entsperren', 'Unblock artist') : L('Künstler sperren', 'Block artist')}
                </button>
                {a.status !== 'blocked' && <button className="chip" onClick={() => { if (confirm(L(`${a.user} ist dann nicht mehr „${a.name}“. Die Songs bleiben.`, `${a.user} is no longer "${a.name}". Songs stay.`))) call(`/studio/admin/artists/${a.user_id}`, 'DELETE'); }}>{L('Zuordnung lösen', 'Unlink person')}</button>}
              </div>
              {a.status !== 'blocked' && <StudioUpload forUser={a.user_id} title={L(`Für ${a.name} hochladen`, `Upload for ${a.name}`)} onDone={load} />}
              <div className="wanted-list">
                {a.songs.map((s) => (
                  <div key={s.id} className="wanted-item">
                    <span className="studio-song"><Cover albumId={s.has_cover ? s.album_id : null} size={40} /><span className="ellip">{s.title}</span></span>
                    <span className="chips">
                      <button className="chip" onClick={() => rename(s)}>{L('Umbenennen', 'Rename')}</button>
                      <button className="chip" onClick={() => { if (confirm(L(`„${s.title}“ sperren? Likes und Playlist-Einträge gehen verloren.`, `Block "${s.title}"? Likes and playlist entries are lost.`))) call(`/studio/admin/songs/${s.id}/block`); }}>{L('Sperren', 'Block')}</button>
                      <button className="chip" onClick={() => { if (confirm(L(`„${s.title}“ löschen? Die Datei liegt noch 7 Tage im Papierkorb.`, `Delete "${s.title}"? The file stays in the bin for 7 days.`))) call(`/studio/admin/songs/${s.id}/delete`); }}>{L('Löschen', 'Delete')}</button>
                    </span>
                  </div>
                ))}
                {a.blocked.map((s) => (
                  <div key={`b${s.id}`} className="wanted-item">
                    <span className="studio-song muted"><span className="ellip">{s.title} · {L('gesperrt', 'blocked')}</span></span>
                    {a.status !== 'blocked' && <button className="chip" onClick={() => call(`/studio/admin/songs/${s.id}/unblock`)}>{L('Entsperren', 'Unblock')}</button>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ))}
      <form className="studio-new" onSubmit={create}>
        <span className="muted">{L('Jemanden als Künstler eintragen', 'Register somebody as an artist')}</span>
        <select className="input" value={user} onChange={(e) => setUser(e.target.value)}>
          <option value="">{L('Person wählen', 'Choose a person')}</option>
          {data.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={L('Künstlername', 'Artist name')} />
        <button className="btn primary" disabled={!user || name.trim().length < 2}>{L('Eintragen', 'Register')}</button>
      </form>
    </div>
  );
}
