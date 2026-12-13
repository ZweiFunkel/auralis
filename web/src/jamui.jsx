import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useToast } from './store.js';
import { useJam, startJam, joinJam, leaveJam } from './jam.js';

export function JamPanel() {
  const jam = useJam();
  const toast = useToast((s) => s.show);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const link = jam.code ? `${location.origin}/jam/${jam.code}` : '';
  const run = async (f) => { setBusy(true); try { await f(); } catch (e) { toast(e.message || 'Fehlgeschlagen'); } setBusy(false); };
  const copy = async () => {
    try {
      if (navigator.share && /Android|iPhone|iPad/.test(navigator.userAgent)) await navigator.share({ title: 'Auralis Jam', text: `Hör mit mir zusammen Musik: ${jam.code}`, url: link });
      else { await navigator.clipboard.writeText(link); toast('Link kopiert'); }
    } catch { /* cancelled */ }
  };
  return (
    <div className="setting col">
      <b>Jam</b>
      {!jam.code ? (
        <>
          <span className="muted">Gemeinsam hören: Du startest einen Jam, andere treten mit dem Code bei und hören deine Musik live mit.</span>
          <div className="row-actions"><button className="btn primary" disabled={busy} onClick={() => run(startJam)}>Jam starten</button></div>
          <div className="row-actions">
            <input className="input" style={{ width: 130, textTransform: 'uppercase' }} value={code} maxLength={8} placeholder="Code" onChange={(e) => setCode(e.target.value)} />
            <button className="btn" disabled={busy || !code.trim()} onClick={() => run(() => joinJam(code))}>Beitreten</button>
          </div>
        </>
      ) : (
        <>
          <div style={{ fontSize: 28, fontWeight: 800, letterSpacing: 4 }}>{jam.code}</div>
          <span className="muted">{jam.host ? 'Du bist der Host. Gäste hören mit, was du spielst.' : `Du hörst bei ${jam.hostName} mit. Dein Player folgt dem Host.`}</span>
          <div className="row-actions">{jam.members.map((m) => <span key={m.id} className="chip">{m.name}{m.host ? ' (Host)' : ''}{m.anon ? ' (anonym)' : ''}</span>)}</div>
          <div className="row-actions">
            {jam.host && <button className="btn" onClick={copy}>Einladung teilen</button>}
            <button className="btn" onClick={() => leaveJam()}>{jam.host ? 'Jam beenden' : 'Verlassen'}</button>
          </div>
        </>
      )}
    </div>
  );
}

// /jam/CODE: invite link
export function JamJoin() {
  const { code } = useParams();
  const nav = useNavigate();
  const toast = useToast((s) => s.show);
  useEffect(() => {
    joinJam(code).then(() => toast('Jam beigetreten')).catch((e) => toast(e.message || 'Beitritt fehlgeschlagen')).finally(() => nav('/', { replace: true }));
  }, [code]);
  return <div className="page"><p className="muted">Jam wird betreten …</p></div>;
}
