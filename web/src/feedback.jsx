import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from './api.js';
import { useApp, useToast } from './store.js';

const KIND = { idea: ['💡', 'Idee', 'Idea'], bug: ['🐞', 'Fehler', 'Bug'], other: ['💬', 'Sonstiges', 'Other'] };
const STATUS = { open: ['Offen', 'Open'], planned: ['Geplant', 'Planned'], done: ['Erledigt', 'Done'], declined: ['Abgelehnt', 'Declined'] };

// ideas, bug reports, wishes: everyone can send them and follows the status; admins answer and sort them
export function Feedback() {
  const lang = useApp((s) => s.settings.lang);
  const admin = useApp((s) => s.user?.role === 'admin');
  const toast = useToast((s) => s.show);
  const [params] = useSearchParams();
  const de = lang === 'de';
  const L = (a, b) => (de ? a : b);
  const [kind, setKind] = useState('idea');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState('mine');
  const [mine, setMine] = useState(null);
  const [all, setAll] = useState(null);
  const [filter, setFilter] = useState('open');
  const [drafts, setDrafts] = useState({});
  const load = () => {
    api('/feedback/mine').then(setMine).catch(() => setMine([]));
    if (admin) api('/feedback').then(setAll).catch(() => setAll([]));
  };
  useEffect(load, [admin]);
  const send = async () => {
    setBusy(true);
    try {
      await api('/feedback', { method: 'POST', body: { kind, text, page: params.get('from') || '' } });
      setText(''); toast(L('Danke! Ist angekommen.', 'Thanks! Received.')); load(); setTab('mine');
    } catch (e) { toast(e.message); }
    setBusy(false);
  };
  const upd = async (id, body) => { try { await api(`/feedback/${id}`, { method: 'PUT', body }); load(); } catch (e) { toast(e.message); } };
  const del = async (id) => { if (!confirm(L('Eintrag löschen?', 'Delete entry?'))) return; await api(`/feedback/${id}`, { method: 'DELETE' }).catch(() => {}); load(); };
  const when = (t) => new Date(t).toLocaleDateString(de ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const list = tab === 'all' ? (all || []).filter((f) => filter === 'all' || f.status === filter) : mine || [];

  return (
    <div className="page fb">
      <h1>{L('Ideen & Fehler', 'Ideas & bugs')}</h1>
      <p className="muted">{L('Etwas fehlt, nervt oder ist kaputt? Schreib es hier auf. Du siehst, was daraus wird.', 'Something missing, annoying or broken? Write it down. You will see what comes of it.')}</p>

      <div className="fb-form">
        <div className="seg">{Object.entries(KIND).map(([k, v]) => <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{v[0]} {de ? v[1] : v[2]}</button>)}</div>
        <textarea rows={5} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)}
          placeholder={kind === 'bug' ? L('Was ist passiert? Was hast du erwartet? Auf welcher Seite?', 'What happened? What did you expect? On which page?') : kind === 'idea' ? L('Was wünschst du dir? Je genauer, desto besser.', 'What do you wish for? The more precise the better.') : L('Schreib einfach los …', 'Just start writing …')} />
        <div className="fb-foot"><span className="muted">{text.length}/2000{params.get('from') ? ` · ${L('Seite', 'Page')}: ${params.get('from')}` : ''}</span>
          <button className="btn primary" disabled={busy || text.trim().length < 5} onClick={send}>{L('Abschicken', 'Send')}</button></div>
      </div>

      <div className="tabs">
        <button className={`tab ${tab === 'mine' ? 'on' : ''}`} onClick={() => setTab('mine')}>{L('Meine Beiträge', 'My entries')}</button>
        {admin && <button className={`tab ${tab === 'all' ? 'on' : ''}`} onClick={() => setTab('all')}>{L('Alle (Admin)', 'All (admin)')}{all ? ` · ${all.filter((f) => f.status === 'open').length}` : ''}</button>}
      </div>
      {tab === 'all' && <div className="chips">{['open', 'planned', 'done', 'declined', 'all'].map((s) => <button key={s} className={`chip ${filter === s ? 'on' : ''}`} onClick={() => setFilter(s)}>{s === 'all' ? L('Alle', 'All') : STATUS[s][de ? 0 : 1]}</button>)}</div>}

      {!list.length && <p className="muted">{L('Noch nichts hier.', 'Nothing here yet.')}</p>}
      <div className="fb-list">
        {list.map((f) => (
          <div key={f.id} className={`fb-item st-${f.status}`}>
            <div className="fb-head">
              <span className="fb-kind">{KIND[f.kind]?.[0]} {KIND[f.kind]?.[de ? 1 : 2]}</span>
              <span className={`fb-status st-${f.status}`}>{STATUS[f.status]?.[de ? 0 : 1]}</span>
              <span className="muted">{tab === 'all' ? `${f.user} · ` : ''}{when(f.created)}</span>
            </div>
            <p className="fb-text">{f.text}</p>
            {tab === 'all' && f.page && <div className="muted fb-meta">{L('Seite', 'Page')}: {f.page}</div>}
            {f.reply && tab !== 'all' && <div className="fb-reply"><b>{L('Antwort', 'Reply')}:</b> {f.reply}</div>}
            {tab === 'all' && (
              <div className="fb-admin">
                <textarea rows={2} placeholder={L('Antwort an die Person …', 'Reply to the person …')} defaultValue={f.reply || ''} onChange={(e) => setDrafts({ ...drafts, [f.id]: e.target.value })} />
                <div className="chips">
                  {Object.keys(STATUS).map((s) => <button key={s} className={`chip ${f.status === s ? 'on' : ''}`} onClick={() => upd(f.id, { status: s, reply: drafts[f.id] ?? f.reply ?? '' })}>{STATUS[s][de ? 0 : 1]}</button>)}
                  <button className="chip" onClick={() => upd(f.id, { reply: drafts[f.id] ?? f.reply ?? '' })}>{L('Nur Antwort senden', 'Send reply only')}</button>
                  <button className="chip" onClick={() => del(f.id)}>{L('Löschen', 'Delete')}</button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
