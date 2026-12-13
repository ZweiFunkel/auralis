import { useBackClose } from './back.js';
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, squareJpeg } from './api.js';
import { useApp, useToast } from './store.js';
import { Avatar } from './components.jsx';

export const openProfile = () => window.dispatchEvent(new Event('auralis:profile'));

// "Edit profile": big picture with change / remove (click or drop an image), name, shortcuts
export function ProfileModal() {
  const user = useApp((s) => s.user);
  const lang = useApp((s) => s.settings.lang);
  const toast = useToast((s) => s.show);
  const nav = useNavigate();
  const L = (de, en) => (lang === 'de' ? de : en);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const file = useRef(null);
  useEffect(() => {
    const h = () => setOpen(true);
    window.addEventListener('auralis:profile', h);
    return () => window.removeEventListener('auralis:profile', h);
  }, []);
  useEffect(() => {
    if (!open) return undefined;
    const k = (e) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open]);
  useBackClose(!!open, () => setOpen(false));
  if (!open || !user) return null;
  const upload = async (f) => {
    if (!f || !f.type.startsWith('image/')) return;
    setBusy(true);
    try { const r = await api('/me/avatar', { method: 'POST', body: { data: await squareJpeg(f) } }); useApp.setState({ user: { ...user, avatar: r.avatar } }); toast(L('Gespeichert', 'Saved')); } catch (e) { toast(e.message); }
    setBusy(false);
  };
  const remove = async () => {
    setBusy(true);
    try { await api('/me/avatar', { method: 'DELETE' }); useApp.setState({ user: { ...user, avatar: null } }); toast(L('Bild entfernt', 'Picture removed')); } catch (e) { toast(e.message); }
    setBusy(false);
  };
  const to = (p) => () => { setOpen(false); nav(p); };
  return (
    <div className="modal-back" onMouseDown={() => setOpen(false)}>
      <div className="modal prof" role="dialog" aria-modal="true" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{L('Profil bearbeiten', 'Edit profile')}</h2>
        <div className={`prof-pic ${over ? 'over' : ''}`} onClick={() => file.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files[0]); }}>
          <Avatar user={user} size={168} />
          <span className="prof-hint">{busy ? '…' : L('Bild wählen oder hier ablegen', 'Choose or drop a picture')}</span>
        </div>
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { upload(e.target.files[0]); e.target.value = ''; }} />
        <div className="prof-name">{user.name}</div>
        <div className="muted">{user.role === 'admin' ? L('Administrator', 'Administrator') : L('Mitglied', 'Member')}</div>
        <div className="prof-actions">
          <button className="btn primary" disabled={busy} onClick={() => file.current?.click()}>{L('Bild ändern', 'Change picture')}</button>
          {user.avatar && <button className="btn danger" disabled={busy} onClick={remove}>{L('Bild entfernen', 'Remove picture')}</button>}
        </div>
        <div className="prof-links">
          <button className="chip" onClick={to(`/user/${user.id}`)}>{L('Mein Profil ansehen', 'View my profile')}</button>
          <button className="chip" onClick={to('/me')}>{L('Meine Statistik', 'My stats')}</button>
          <button className="chip" onClick={to('/recap')}>{L('Jahresrückblick', 'Year recap')}</button>
          <button className="chip" onClick={to('/settings')}>{L('Einstellungen', 'Settings')}</button>
        </div>
        <button className="btn" onClick={() => setOpen(false)}>{L('Fertig', 'Done')}</button>
      </div>
    </div>
  );
}
