import { useEffect, useState } from 'react';
import { api } from './api.js';
import { useApp, useToast } from './store.js';

// Every user: connect your own Amazon account so Echo speakers show up under "Play on" (unofficial, uses Alexa's web API)
export function EchoAdmin({ Section, Row }) {
  const lang = useApp((s) => s.settings.lang);
  const L = (de, en) => (lang === 'de' ? de : en);
  const toast = useToast((s) => s.show);
  const [st, setSt] = useState(null);
  const [cookie, setCookie] = useState('');
  const [domain, setDomain] = useState('amazon.de');
  const [busy, setBusy] = useState(false);
  const load = () => api('/me/amazon').then((s) => { setSt(s); setDomain(s.domain); }).catch(() => {});
  useEffect(() => { load(); }, []);
  const save = async () => {
    setBusy(true);
    try { const r = await api('/me/amazon', { method: 'PUT', body: { cookie, domain } }); toast(L(`Verbunden – ${r.devices} Geräte gefunden`, `Connected – ${r.devices} devices found`)); setCookie(''); load(); } catch (e) { toast(e.message); }
    setBusy(false);
  };
  if (!st) return null;
  return (
    <Section title={L('Echo-Lautsprecher (Amazon)', 'Echo speakers (Amazon)')}>
      <p className="muted">{L(
        'Damit erscheinen deine eigenen Echos unter „Wiedergabe auf". Inoffiziell: Auralis nutzt dafür deinen Amazon-Login-Cookie (verschlüsselt gespeichert, nur du siehst deine Geräte). Der Cookie gibt Zugriff auf dein ganzes Amazon-Konto: nur eintragen, wenn du dem Server vertraust. Kann nach Amazon-Änderungen oder wenn der Cookie abläuft aufhören zu funktionieren.',
        'Makes your Echos show up under "Play on". Unofficial: Auralis uses your Amazon login cookie for this (stored encrypted on the Pi). May stop working after Amazon changes or when the cookie expires.')}</p>
      {st.configured ? (
        <>
          <Row label={st.error ? L('Verbindung gestört', 'Connection problem') : L('Verbunden', 'Connected')} sub={st.error || st.devices.map((d) => `${d.name}${d.online ? '' : ' (offline)'}`).join(', ') || L('Keine Geräte gefunden', 'No devices found')}>
            <button className="btn danger" onClick={async () => { await api('/me/amazon', { method: 'DELETE' }); toast(L('Getrennt', 'Disconnected')); load(); }}>{L('Trennen', 'Disconnect')}</button>
          </Row>
          {st.error && <p className="err">{L('Neuen Cookie unten einfügen, um die Verbindung zu erneuern.', 'Paste a new cookie below to renew the connection.')}</p>}
        </>
      ) : null}
      {(!st.configured || st.error) && (
        <>
          <details className="howto">
            <summary>{L('So kommst du an den Cookie', 'How to get the cookie')}</summary>
            <ol>
              <li>{L('Am PC im Browser www.amazon.de öffnen und einloggen.', 'Open www.amazon.de in a browser on a PC and sign in.')}</li>
              <li>{L('F12 drücken → Tab „Application" (evtl. hinter „>>"). Links „Cookies" aufklappen und `https://www.amazon.de` anklicken.', 'Press F12 → "Application" tab (maybe behind ">>"). Expand "Cookies" on the left and click `https://www.amazon.de`.')}</li>
              <li>{L('Auf eine Zeile der Tabelle klicken, mit Strg+A alle Zeilen markieren und mit Strg+C kopieren.', 'Click a row in the table, press Ctrl+A to select all rows and Ctrl+C to copy.')}</li>
              <li>{L('Hier einfügen und „Verbinden" drücken.', 'Paste it here and press "Connect".')}</li>
            </ol>
          </details>
          <Row label={L('Amazon-Seite', 'Amazon site')}>
            <select value={domain} onChange={(e) => setDomain(e.target.value)}>{['amazon.de', 'amazon.com', 'amazon.co.uk', 'amazon.fr', 'amazon.it', 'amazon.es'].map((d) => <option key={d}>{d}</option>)}</select>
          </Row>
          <div className="setting col">
            <textarea rows={4} placeholder="Cookie…" value={cookie} onChange={(e) => setCookie(e.target.value)} spellCheck={false} autoComplete="off" />
            <button className="btn primary" disabled={busy || cookie.length < 200} onClick={save}>{busy ? '…' : L('Verbinden', 'Connect')}</button>
          </div>
        </>
      )}
    </Section>
  );
}
