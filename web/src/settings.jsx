import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ensureMediaKey, fmtBytes } from './api.js';
import { IS_PHONE, useApp, usePlayer, useT, useToast } from './store.js';
import { EQ_FREQS } from './engine.js';
import { Outputs } from './player.jsx';
import { deviceId, folderInfo, lease, moveStorage, offlineUsage, refreshLease, unlockFolder, wipeOffline } from './offline.js';
import { Icon } from './components.jsx';
import { usePhoneDiscord } from './native.js';
import { Account } from './account.jsx';
import { Uploader } from './discover.jsx';
import { ActivityBody } from './activity.jsx';
import { EchoAdmin } from './echoadmin.jsx';

const ACCENTS = ['#8b6cff', '#22d3ee', '#1ed760', '#ff5d8f', '#ffb020', '#ff6b3d', '#4f8cff'];
const PRESETS = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass+': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  'Treble+': [0, 0, 0, 0, 0, 1, 2, 4, 5, 6],
  Vocal: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1],
  Rock: [4, 3, 1, -1, -2, 0, 2, 3, 4, 4],
  Electronic: [5, 4, 1, 0, -2, 2, 1, 2, 4, 5],
  Acoustic: [3, 3, 2, 1, 2, 2, 3, 3, 2, 1],
};

const Section = ({ title, children }) => <section className="sec"><h2>{title}</h2><div className="sec-body">{children}</div></section>;
const Row = ({ label, sub, children }) => <div className="setting"><div><b>{label}</b>{sub && <div className="muted">{sub}</div>}</div><div className="ctl">{children}</div></div>;
const Toggle = ({ on, onChange, label }) => <button role="switch" aria-checked={on} aria-label={label} className={`switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)}><i /></button>;

export function Settings({ installPrompt }) {
  const t = useT();
  const { settings: s, setSetting: set, user, logout } = useApp();
  const toast = useToast((x) => x.show);
  const [used, setUsed] = useState(0);
  const [fi, setFi] = useState(null);
  const [mv, setMv] = useState(null); // { done, total } while songs are being moved to another place
  const refreshFi = () => folderInfo().then(setFi).catch(() => {});
  useEffect(() => { refreshFi(); }, []);
  const moveTo = async (pick) => {
    try {
      let h = null;
      if (pick) h = await window.showDirectoryPicker({ id: 'auralis-music', mode: 'readwrite' });
      setMv({ done: 0, total: 0 });
      const r = await moveStorage(h, (done, total) => setMv({ done, total }));
      toast(r.failed ? (s.lang === 'en' ? `${r.moved} moved, ${r.failed} could not be moved (they stay readable)` : `${r.moved} verschoben, ${r.failed} nicht (bleiben lesbar)`) : (s.lang === 'en' ? 'Moved. Everything is in the new place.' : 'Verschoben. Alles liegt am neuen Ort.'));
    } catch (e) { if (e?.name !== 'AbortError') toast(e.message); }
    setMv(null); refreshFi();
  };
  const [lz, setLz] = useState(null);
  useEffect(() => { offlineUsage().then(setUsed); lease().then(setLz); }, []);
  const sleepAt = usePlayer((p) => p.sleepAt);
  const sleepEnd = usePlayer((p) => p.sleepEnd);
  const setSleep = usePlayer((p) => p.setSleep);

  const [params, setParams] = useSearchParams();
  const admin = user?.role === 'admin';
  const tabs = [['sound', t('tabSound')], ['look', t('appearance')], ['library', t('tabLibrary')], ['offline', t('storage')], ['account', t('tabAccount')], ['connect', t('tabConnect')], ...(admin ? [['admin', t('tabAdmin')], ['activity', t('activityNav')]] : []), ['about', t('about')]];
  const [q, setQ] = useState('');
  const pane = useRef(null);
  const searching = q.trim().length > 0;
  // search: all normal tabs are rendered, rows and sections that do not mention the text are hidden
  useEffect(() => {
    const root = pane.current;
    if (!root) return;
    const needle = q.trim().toLowerCase();
    root.querySelectorAll('.setting, .sec, .eq, .muted').forEach((el) => { el.hidden = false; });
    if (!needle) return;
    root.querySelectorAll('.sec').forEach((sec) => {
      const rows = [...sec.querySelectorAll('.setting, .eq')];
      let any = sec.querySelector('h2')?.textContent.toLowerCase().includes(needle);
      rows.forEach((row) => { const hit = any || row.textContent.toLowerCase().includes(needle); row.hidden = !hit; });
      if (!any) any = rows.some((row) => !row.hidden);
      sec.hidden = !any;
    });
  });
  const wanted = params.get('import') || params.get('importError') ? 'library' : params.get('t'); // coming back from Spotify/Tidal: show the import
  const tab = tabs.some(([k]) => k === wanted) ? wanted : 'sound';
  const show = (k) => tab === k || (searching && k !== 'admin' && k !== 'activity');

  return (
    <div className="page settings">
      <h1>{t('settings')}</h1>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t('settings')}>
          <input className="settings-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={s.lang === 'de' ? 'Einstellungen suchen …' : 'Search settings …'} aria-label="search" />
          <div className="settings-tabs">{tabs.map(([k, label]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setParams({ t: k }, { replace: true })}>{label}</button>)}</div>
        </nav>
        <div className="settings-pane" ref={pane}>
          {show('sound') && (<>
      <AndroidCard />
      <DesktopCard />
      <Section title={t('playback')}>
        <Row label={t('crossfade')} sub={t('crossfadeSub')}>
          <input type="range" min="0" max="12" step="1" value={s.crossfade} style={{ '--pct': `${(s.crossfade / 12) * 100}%` }} onChange={(e) => set('crossfade', +e.target.value)} />
          <span className="val">{s.crossfade}s</span>
        </Row>
        <Row label={s.lang === 'de' ? 'Songtext im großen Player' : 'Lyrics in the full player'} sub={s.lang === 'de' ? 'Was beim Öffnen gilt. Im Player selbst blendest du ihn mit „Songtext“ ein und aus.' : 'What applies on opening. In the player, “Lyrics” shows and hides them.'}>
          <select value={s.lyricsView || 'auto'} onChange={(e) => set('lyricsView', e.target.value)}>
            <option value="auto">{s.lang === 'de' ? 'Automatisch (PC an, Handy aus)' : 'Automatic (PC on, phone off)'}</option>
            <option value="on">{s.lang === 'de' ? 'Anzeigen' : 'Show'}</option>
            <option value="off">{s.lang === 'de' ? 'Ausblenden' : 'Hide'}</option>
          </select>
        </Row>
        <Row label={t('normalize')} sub={t('normalizeSub')}><Toggle on={s.normalize} onChange={(v) => set('normalize', v)} label={t('normalize')} /></Row>
        <Row label={s.lang === 'de' ? 'Lautstärke-Stufe' : 'Loudness level'} sub={s.lang === 'de' ? 'Wirkt mit Lautstärke-Angleichung, ab dem nächsten Lied. „Laut“ hebt an und bremst Spitzen ab.' : 'Works with volume leveling, from the next song. "Loud" boosts and tames peaks.'}>
          <select value={s.loudLevel || 'normal'} onChange={(e) => set('loudLevel', e.target.value)} disabled={!s.normalize}>
            <option value="quiet">{s.lang === 'de' ? 'Leise' : 'Quiet'}</option>
            <option value="normal">{s.lang === 'de' ? 'Normal' : 'Normal'}</option>
            <option value="loud">{s.lang === 'de' ? 'Laut' : 'Loud'}</option>
          </select>
        </Row>
        <Row label="Mono" sub={s.lang === 'de' ? 'Beide Kanäle zusammen, zum Beispiel mit nur einem Ohrstöpsel. Braucht Audio-Effekte.' : 'Both channels together, for example with one earbud. Needs audio effects.'}><Toggle on={!!s.mono} onChange={(v) => set('mono', v)} label="mono" /></Row>
        <Row label={s.lang === 'de' ? 'Balance' : 'Balance'} sub={s.lang === 'de' ? 'Links / rechts verschieben. Braucht Audio-Effekte.' + (IS_PHONE ? ' Auf dem Handy wird die Klangverarbeitung dafür erst eingeschaltet, wenn du es nutzt; bei dunklem Bildschirm kann es zwischen Songs kurz haken.' : '') : 'Shift left / right. Needs audio effects.' + (IS_PHONE ? ' On a phone the sound processing is only switched on once you use it; with the screen off there can be a short gap between songs.' : '')}>
          <span className="bal"><small>L</small><input type="range" min="-1" max="1" step="0.05" value={s.balance || 0} onChange={(e) => set('balance', +e.target.value)} onDoubleClick={() => set('balance', 0)} title={s.lang === 'de' ? 'Doppelklick = Mitte' : 'Double-click = center'} /><small>R</small></span>
        </Row>
        <Row label={t('speed')}>
          <select value={s.rate} onChange={(e) => set('rate', +e.target.value)}>{[0.75, 0.9, 1, 1.1, 1.25, 1.5, 2].map((r) => <option key={r} value={r}>{r}×</option>)}</select>
        </Row>
        <Row label={t('resumeOnStart')} sub={t('resumeOnStartSub')}><Toggle on={s.resumeOnStart} onChange={(v) => set('resumeOnStart', v)} label={t('resumeOnStart')} /></Row>
        <Row label={t('autoRadio')} sub={t('autoRadioSub')}><Toggle on={s.autoRadio} onChange={(v) => set('autoRadio', v)} label={t('autoRadio')} /></Row>
        <Row label={t('quality')} sub={t('qualitySub')}>
          <select value={s.quality} onChange={(e) => set('quality', e.target.value)}>
            {['auto', 'original', 'high', 'mid', 'low'].map((q) => <option key={q} value={q}>{t(q)}</option>)}
          </select>
        </Row>
        <Row label={t('sleepTimer')}>
          <select value={sleepAt || sleepEnd ? 'on' : '0'} onChange={(e) => setSleep(e.target.value === 'end' ? 'end' : +e.target.value)}>
            <option value="0">{sleepAt || sleepEnd ? '…' : t('off')}</option>
            <option value="end">{s.lang === 'de' ? 'Ende des Titels' : 'End of song'}</option>
            {[15, 30, 45, 60, 90].map((m) => <option key={m} value={m}>{t('minutes', m)}</option>)}
          </select>
        </Row>
        <Row label={t('effects')} sub={t('effectsSub')}><Toggle on={s.effects} onChange={(v) => set('effects', v)} label={t('effects')} /></Row>
        <div className="eq">
          <Row label={t('eq')}><Toggle on={s.eqEnabled} onChange={(v) => set('eqEnabled', v)} label={t('eqOn')} /></Row>
          <div className="chips">{Object.keys(PRESETS).map((p) => <button key={p} className="chip" onClick={() => { set('eqGains', PRESETS[p]); set('eqEnabled', true); }}>{p}</button>)}</div>
          <div className="eq-bands">
            {EQ_FREQS.map((f, i) => (
              <label key={f} className="band">
                <input type="range" orient="vertical" min="-12" max="12" step="1" value={s.eqGains[i]} aria-label={`${f} Hz`}
                  onChange={(e) => { const g = [...s.eqGains]; g[i] = +e.target.value; set('eqGains', g); set('eqEnabled', true); }} />
                <span>{f >= 1000 ? `${f / 1000}k` : f}</span>
              </label>
            ))}
          </div>
        </div>
      </Section>

      <Section title={t('outputs')}><Outputs /></Section>
          </>)}

          {show('look') && (<>
      {installPrompt && (
        <Section title={t('install')}>
          <Row label={t('install')} sub={t('installSub')}><button className="btn primary" onClick={() => installPrompt.prompt()}>{t('install')}</button></Row>
        </Section>
      )}

      <Section title={t('appearance')}>
        <Row label={t('language')}>
          <select value={s.lang} onChange={(e) => set('lang', e.target.value)}><option value="de">Deutsch</option><option value="en">English</option></select>
        </Row>
        <Row label={t('theme')}>
          <div className="seg">{['auto', 'dark', 'light', 'amoled'].map((k) => <button key={k} className={s.theme === k ? 'on' : ''} onClick={() => set('theme', k)}>{t(k)}</button>)}</div>
        </Row>
        <Row label={t('accent')}>
          <div className="swatches">{ACCENTS.map((c) => <button key={c} aria-label={c} className={s.accent === c ? 'on' : ''} style={{ background: c }} onClick={() => { set('accent', c); if (s.coverAccent) set('coverAccent', false); }}>{s.accent === c && <Icon n="check" size={14} />}</button>)}</div>
        </Row>
        <Row label={s.lang === 'de' ? 'Farbe vom Cover' : 'Colour from the cover'} sub={s.lang === 'de' ? 'Der Akzent passt sich dem laufenden Lied an' : 'The accent follows the song that is playing'}><Toggle on={!!s.coverAccent} onChange={(v) => set('coverAccent', v)} label="cover accent" /></Row>
        <Row label={t('density')}>
          <div className="seg">{['comfy', 'compact'].map((k) => <button key={k} className={s.density === k ? 'on' : ''} onClick={() => set('density', k)}>{t(k)}</button>)}</div>
        </Row>
        <Row label={t('startPage')} sub={t('startPageSub')}>
          <select value={s.startPage} onChange={(e) => set('startPage', e.target.value)}>
            <option value="home">{s.lang === 'de' ? 'Start' : 'Home'}</option>
            <option value="/library/liked">{s.lang === 'de' ? 'Meine Musik' : 'My music'}</option>
            <option value="/library/playlists">{s.lang === 'de' ? 'Playlists' : 'Playlists'}</option>
            <option value="/search">{s.lang === 'de' ? 'Suche' : 'Search'}</option>
          </select>
        </Row>
        <Row label={s.lang === 'de' ? 'Animationen' : 'Animations'} sub={s.lang === 'de' ? 'Übergänge und Effekte. Bleiben aus, wenn dein Gerät „Bewegung reduzieren“ eingestellt hat' : 'Transitions and effects. Stay off when your device asks for reduced motion'}><Toggle on={!s.reduceMotion} onChange={(v) => set('reduceMotion', !v)} label={s.lang === 'de' ? 'Animationen' : 'Animations'} /></Row>
        <Row label={s.lang === 'de' ? 'Sparmodus' : 'Lite mode'} sub={s.lang === 'de' ? 'Schaltet Unschärfe, Leuchteffekte und bewegte Hintergründe ab. Hilft auf älteren Handys und Rechnern.' : 'Turns off blur, glow and moving backgrounds. Helps on older phones and computers.'}><Toggle on={!!s.lite} onChange={(v) => set('lite', v)} label="lite" /></Row>
      </Section>
          </>)}

          {show('offline') && (<>
      <Section title={t('storage')}>
        <p className="muted">{t('protectNote')}</p>
        <Row label={t('used')}><span className="val">{fmtBytes(used)}</span></Row>
        <Row label={t('offlineLimit')}>
          <select value={s.offlineLimitMB} onChange={(e) => set('offlineLimitMB', +e.target.value)}>
            <option value={0}>{s.lang === 'de' ? 'Unbegrenzt' : 'Unlimited'}</option>
            {[1024, 5120, 20480, 51200, 102400].map((m) => <option key={m} value={m}>{fmtBytes(m * 1024 ** 2)}</option>)}
          </select>
        </Row>
        <Row
          label={s.lang === 'en' ? 'Storage location' : 'Speicherort'}
          sub={mv ? (s.lang === 'en' ? `Moving songs: ${mv.done} / ${mv.total}. Please keep this page open.` : `Songs werden verschoben: ${mv.done} / ${mv.total}. Seite bitte offen lassen.`)
            : !fi?.supported ? (s.lang === 'en' ? 'Default (browser storage). Choosing a folder works in Chrome and Edge on a computer.' : 'Standard (Speicher des Browsers). Einen Ordner wählen geht in Chrome und Edge am Computer.')
            : fi.name ? (s.lang === 'en' ? `Folder: ${fi.name}${fi.state === 'locked' ? ' (locked: allow access again)' : ''}. Songs stay encrypted, the key stays on this device.` : `Ordner: ${fi.name}${fi.state === 'locked' ? ' (gesperrt: Zugriff erneut erlauben)' : ''}. Songs bleiben verschlüsselt, der Schlüssel bleibt auf diesem Gerät.`)
            : (s.lang === 'en' ? 'Default (browser storage). Pick a folder to keep your downloads there.' : 'Standard (Speicher des Browsers). Wähle einen Ordner, um deine Downloads dort abzulegen.')}
        >
          {fi?.supported && !mv && (
            <span className="row-btns">
              {fi.state === 'locked' && <button className="btn" onClick={async () => { await unlockFolder(); refreshFi(); }}>{s.lang === 'en' ? 'Allow' : 'Freigeben'}</button>}
              <button className="btn" onClick={() => moveTo(true)}>{s.lang === 'en' ? 'Choose folder…' : 'Ordner wählen…'}</button>
              {fi.name && <button className="btn" onClick={() => moveTo(false)}>{s.lang === 'en' ? 'Back to default' : 'Zurück zum Standard'}</button>}
            </span>
          )}
        </Row>
        <Row label={s.lang === 'en' ? 'Offline mode' : 'Offline-Modus'} sub={s.lang === 'en' ? 'Only music saved on this device is shown and played. Nothing needs the server.' : 'Zeigt und spielt nur, was auf diesem Gerät gespeichert ist. Der Server wird nicht gebraucht.'}><Toggle on={!!s.offlineMode} onChange={(v) => { useApp.setState({ offlineAuto: false }); set('offlineMode', v); }} label="offline" /></Row>
        <Row label={t('wifiOnly')} sub={t('wifiOnlySub')}><Toggle on={!!s.cellularDl} onChange={(v) => set('cellularDl', v)} label="cellular" /></Row>
        <Row label={t('leaseTitle')} sub={lz && lz.exp > Date.now() ? t('leaseUntil', new Date(lz.exp).toLocaleDateString(s.lang)) : t('leaseNone')}>
          <button className="btn" onClick={async () => { const l = await refreshLease(); setLz(l); toast(l ? 'OK' : t('failed')); }}>{t('leaseRefresh')}</button>
        </Row>
        <Row label={t('clearOffline')}><button className="btn danger" onClick={async () => { await wipeOffline(); setUsed(0); setLz(null); }}>{t('delete')}</button></Row>
        <Devices />
      </Section>
          </>)}
          {show('library') && (<>
            <Section title={t('aiMusic')}>
              <Row label={t('aiMode')} sub={t('aiModeSub')}>
                <select value={s.aiMode} onChange={(e) => { set('aiMode', e.target.value); api('/account/ai-mode', { method: 'PUT', body: { mode: e.target.value } }).catch(() => {}); }}>
                  <option value="show">{t('aiShow')}</option><option value="mark">{t('aiMark')}</option><option value="hide">{t('aiHide')}</option>
                </select>
              </Row>
              <p className="muted">{t('aiLimit')}</p>
            </Section>


            <Section title={t('importTitle')}>
              <Row label={t('importPageTitle')} sub={t('importFromServiceHow')}><Link className="btn primary" to="/import">{t('openImport')}</Link></Row>
            </Section>
          </>)}

          {show('account') && (<>
            <Section title={t('account')}><Account /></Section>

            <Section title={s.lang === 'de' ? 'Privatsphäre' : 'Privacy'}>
              <Row label={s.lang === 'de' ? 'Privater Modus' : 'Private mode'} sub={s.lang === 'de' ? 'Zeichnet nicht auf, was du hörst. Dann gibt es keinen Verlauf, keine Statistik und keine DJ-Vorschläge aus dem, was du gerade hörst.' : 'Does not record what you listen to: no history, no stats and no DJ suggestions from what you listen to now.'}>
                <Toggle on={!!s.privateListening} onChange={(v) => set('privateListening', v)} label="private" />
              </Row>
              <Row label={s.lang === 'de' ? 'Anderen zeigen, was ich höre' : 'Show others what I am listening to'} sub={s.lang === 'de' ? 'Du stehst dann auf der Startseite der anderen unter „Hören gerade“, und sie können mithören. Gilt für dieses Gerät.' : 'You then appear under "Listening now" on the others\' start page and they can play along. Applies to this device.'}>
                <Toggle on={!!s.shareListening} onChange={(v) => set('shareListening', v)} label="share" />
              </Row>
              <Row label={s.lang === 'de' ? 'Hörverlauf löschen' : 'Delete listening history'} sub={s.lang === 'de' ? 'Löscht Verlauf, Statistik und Jahresrückblick-Daten. Das geht nicht rückgängig.' : 'Deletes history, stats and recap data. This cannot be undone.'}>
                <button className="btn danger" onClick={async () => { if (!confirm(s.lang === 'de' ? 'Hörverlauf wirklich löschen? Das geht nicht rückgängig.' : 'Really delete your listening history? This cannot be undone.')) return; try { const r = await api('/history', { method: 'DELETE' }); toast(s.lang === 'de' ? `${r.deleted} Einträge gelöscht` : `${r.deleted} entries deleted`); } catch (e) { toast(e.message); } }}>{t('delete')}</button>
              </Row>
              <p className="muted">{s.lang === 'de' ? 'Andere sehen nur deine öffentlichen Playlists und dein Profilbild, und was du hörst nur, wenn du es oben anschaltest. Admins sehen nur Gesamtzahlen (zum Beispiel die meistgespielten Songs aller zusammen) und wann jemand zuletzt da war.' : 'Others only see your public playlists and your picture, not what you listen to. Admins only see overall numbers (for example the most played songs of everybody together) and when someone was last here.'}</p>
            </Section>

            <Section title={t('quickConnect')}><QuickApprove /></Section>
          </>)}

          {show('connect') && (<>
      <Section title={t('integrations')}>
        <DiscordSetup />
        <AppAutostart />
        <AlexaLink />
        <p className="muted">{t('carNote')}</p>
        <p className="muted">{t('pwaAutostart')}</p>
      </Section>
      <EchoAdmin Section={Section} Row={Row} />
          </>)}

          {tab === 'admin' && admin && <Admin />}
          {tab === 'activity' && admin && <ActivityBody />}

          {show('about') && (
            <Section title={t('about')}>
              <AboutRows s={s} />
              <Row label={user?.name}><button className="btn" onClick={logout}>{t('logout')}</button></Row>
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}

// real version information instead of a fixed "v0.1"
function AboutRows({ s }) {
  const [build, setBuild] = useState(null);
  useEffect(() => { fetch('/api/version', { cache: 'no-store' }).then((r) => r.json()).then((j) => setBuild(+j.build)).catch(() => {}); }, []);
  const ua = navigator.userAgent;
  const where = window.Capacitor?.isNativePlatform?.() ? 'Android-App' : /Electron/i.test(ua) ? 'Desktop-App' : window.matchMedia('(display-mode: standalone)').matches ? 'App (PWA)' : 'Browser';
  const de = s.lang === 'de';
  return (<>
    <Row label="Auralis"><span className="muted">NOVEX Labs</span></Row>
    <Row label={de ? 'Version' : 'Version'}><span className="muted">{build ? new Date(build).toLocaleString(de ? 'de-DE' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '–'}</span></Row>
    <Row label={de ? 'Läuft als' : 'Running as'}><span className="muted">{where}</span></Row>
  </>);
}

function AlexaLink() {
  const t = useT();
  const toast = useToast((x) => x.show);
  const [st, setSt] = useState(null);
  const [code, setCode] = useState('');
  const load = () => api('/alexa').then(setSt).catch(() => {});
  useEffect(() => { load(); }, []);
  return (
    <div className="setting col">
      <b>Alexa</b>
      <span className="muted">{t('alexaHow')}</span>
      {st && !st.ready && <span className="muted">{t('alexaNotReady')}</span>}
      {st?.devices.map((d) => (
        <Row key={d.id} label={`Alexa ${d.id.slice(0, 4)}`} sub={new Date(d.created).toLocaleDateString()}>
          <button className="btn danger" onClick={async () => { await api(`/alexa/${d.id}`, { method: 'DELETE' }); load(); }}>{t('delete')}</button>
        </Row>
      ))}
      <input inputMode="numeric" maxLength={7} placeholder="123 456" value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d ]/g, ''))} />
      <button className="btn primary" disabled={code.replace(/\s/g, '').length !== 6}
        onClick={async () => { try { await api('/alexa/link', { method: 'POST', body: { code } }); setCode(''); toast(t('alexaLinked')); load(); } catch (e) { toast(e.message); } }}>{t('alexaConnect')}</button>
    </div>
  );
}

// One switch: share the listening status, pair the Windows helper (browser asks to open it, the helper asks for consent) and let it start with Windows.
function DiscordSetup() {
  const t = useT();
  const toast = useToast((x) => x.show);
  const on = useApp((x) => x.settings.discord);
  const setSetting = useApp((x) => x.setSetting);
  const [st, setSt] = useState(null);
  const [info, setInfo] = useState(null);
  const [key, setKey] = useState('');

  useEffect(() => { api('/companion/info').then(setInfo).catch(() => {}); ensureMediaKey().then(setKey).catch(() => {}); }, []);
  useEffect(() => {
    if (!on) { setSt(null); return undefined; }
    let live = true;
    const load = () => api('/now-playing/status').then((d) => live && setSt(d)).catch(() => {});
    load();
    const id = setInterval(load, 3000);
    return () => { live = false; clearInterval(id); };
  }, [on]);

  const connect = async () => {
    try {
      const { code, discordConfigured } = await api('/companion/pair', { method: 'POST', body: {} });
      if (!discordConfigured) { toast(t('discordNoId')); return; }
      location.href = `auralis://pair?server=${encodeURIComponent(location.origin)}&code=${code}`;
    } catch (e) { toast(e.message); }
  };
  // a phone only reports what it plays; the Discord helper runs on the PC and shows it on the account
  const phone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const toggle = async (v) => {
    setSetting('discord', v);
    if (phone || usePhoneDiscord.getState().native) return;
    if (v) connect();
    else { await api('/companion', { method: 'DELETE' }).catch(() => {}); location.href = 'auralis://disable'; }
  };

  const jamAnon = useApp((s) => !!s.settings.jamAnon);
  const pd = usePhoneDiscord();
  return (
    <>
      <Row label={t('jamAnon')} sub={t('jamAnonSub')}><Toggle on={jamAnon} onChange={(v) => setSetting('jamAnon', v)} label={t('jamAnon')} /></Row>
      <Row label={t('discordStatus')} sub={t('discordSub')}><Toggle on={on} onChange={toggle} label={t('discordStatus')} /></Row>
      {on && (
        <>
          <Row label={t('discordShow')} sub={t('discordShowSub')}>
            <select value={useApp.getState().settings.discordShow} onChange={(e) => { setSetting('discordShow', e.target.value); }}>
              <option value="title">{t('showTitle')}</option><option value="artist">{t('showArtist')}</option><option value="app">{t('showApp')}</option>
            </select>
          </Row>
          <Row label={t('discordListen')} sub={t('discordListenSub')}><Toggle on={!!useApp.getState().settings.discordListen} onChange={(v) => setSetting('discordListen', v)} label={t('discordListen')} /></Row>
          {!pd.native && <ul className="checks">
            <li className={st?.bridges ? 'ok' : 'bad'}>{st?.bridges ? t('bridgeOn') : t('bridgeOff')}</li>
            <li className={st?.last ? 'ok' : 'bad'}>{st?.last ? t('sentLast', new Date(st.last).toLocaleTimeString()) : t('sentNone')}</li>
            <li className={st?.publicUrl ? 'ok' : 'bad'}>{st?.publicUrl ? t('coverOk') : t('coverNo')}</li>
          </ul>}
          {phone && <p className="muted" style={{ fontSize: 12 }}>Diagnose: Capacitor {window.Capacitor ? 'ja' : 'nein'} · native {String(window.Capacitor?.isNativePlatform?.())} · Plugins {Object.keys(window.Capacitor?.Plugins || {}).join(',') || '-'} · UA {navigator.userAgent.slice(-40)}</p>}
          {phone && !pd.native && <p className="muted">Im Browser am Handy wird nur gemeldet, was du hörst; angezeigt wird es über den Discord-Helfer auf deinem PC. Mit der Auralis-Android-App geht es direkt vom Handy.</p>}
          {pd.native && <ul className="checks"><li className={pd.state === 'ok' ? 'ok' : 'bad'}>{pd.state === 'ok' ? (pd.where === 'pc' ? 'Auralis sendet den Status an Discord' : 'Handy sendet den Status an Discord') : pd.state === 'error' ? 'Fehler: ' + pd.msg : 'Wartet auf einen laufenden Song (' + (pd.where === 'pc' ? 'Discord muss am PC geöffnet sein' : 'Discord-App muss auf dem Handy installiert und angemeldet sein') + ')'}</li></ul>}
          {st?.bridges > 0 && st.bridgeVersion < st.latestVersion && <p className="err">{t('companionOld')}</p>}
          {!phone && !pd.native && (!st?.bridges || st.bridgeVersion < st.latestVersion) && (
            <div className="setting col">
              <span className="muted">{t('companionHow')}</span>
              <div className="row-actions">
                <button className="btn primary" onClick={connect}>{t('companionConnect')}</button>
                {info?.available && key && <a className="btn" href={`/api/companion/download?k=${encodeURIComponent(key)}`} download>{t('companionDownload')}</a>}
              </div>
              <span className="muted">{t('companionSmartscreen')}</span>
            </div>
          )}
        </>
      )}
    </>
  );
}

// download card of the Windows desktop app (own window, taskbar buttons, tray); not shown inside the app itself or on phones
// Android app (APK): offered on every browser; on an Android phone it is the first thing in the list, whatever browser it is
function AndroidCard() {
  const [app, setApp] = useState(null);
  const inApp = !!window.Capacitor?.isNativePlatform?.();
  useEffect(() => { if (!inApp) { api('/desktop/info').then(setApp).catch(() => {}); } }, [inApp]);
  if (inApp || !app?.android) return null;
  const onPhone = /Android/i.test(navigator.userAgent);
  return (
    <div className="setting col android-card">
      <b>Auralis für Android</b>
      <span className="muted">Die App mit Sperrbildschirm-Steuerung, Auto-Modus und Discord-Status. {onPhone ? 'Nach dem Download die Datei öffnen und „Installation aus dieser Quelle“ erlauben.' : 'Öffne diese Seite auf dem Handy oder schick dir den Link.'}</span>
      <div className="row-actions"><a className="btn primary" href="/api/android/download" download="Auralis.apk">APK herunterladen ({Math.round(app.android.size / 1048576)} MB)</a></div>
    </div>
  );
}

function DesktopCard() {
  const [app, setApp] = useState(null);
  const [key, setKey] = useState('');
  const show = /Windows/i.test(navigator.userAgent) && !/Mobi|Android/i.test(navigator.userAgent) && !/AuralisDesktop/.test(navigator.userAgent);
  useEffect(() => { if (show) { api('/desktop/info').then(setApp).catch(() => {}); ensureMediaKey().then(setKey).catch(() => {}); } }, [show]);
  if (!show || !app?.available || !key) return null;
  return (
          <div className="setting col">
        <b>Auralis Desktop (Windows)</b>
        <span className="muted">Eigenes Fenster mit Zurück / Pause / Weiter unter der Taskleisten-Vorschau, Medientasten, Tray-Symbol und Start mit Windows. Beim ersten Start warnt SmartScreen („Weitere Informationen“, „Trotzdem ausführen“), weil das Programm nicht signiert ist.</span>
        <div className="row-actions"><a className="btn primary" href={`/api/desktop/download?k=${encodeURIComponent(key)}`} download>Desktop-App herunterladen ({Math.round(app.size / 1048576)} MB)</a></div>
      </div>
  );
}

// Windows desktop only: the Windows helper opens Auralis in its own window when the PC starts (phones do not do this)
function AppAutostart() {
  const t = useT();
  const on = useApp((x) => x.settings.autostartApp);
  const setSetting = useApp((x) => x.setSetting);
  const [info, setInfo] = useState(null);
  const [key, setKey] = useState('');
  const inApp = /AuralisDesktop/.test(navigator.userAgent);
  const desktop = /Windows/i.test(navigator.userAgent) && !/Mobi|Android/i.test(navigator.userAgent) && !inApp;
  useEffect(() => { if (desktop) { api('/companion/info').then(setInfo).catch(() => {}); ensureMediaKey().then(setKey).catch(() => {}); } }, [desktop]);
  if (!desktop) return null;
  const send = (v) => { location.href = `auralis://autostart?on=${v ? 1 : 0}&url=${encodeURIComponent(location.origin)}`; };
  return (
    <>
      <Row label={t('appAutostart')} sub={t('appAutostartSub')}>
        <Toggle on={on} onChange={(v) => { setSetting('autostartApp', v); send(v); }} label={t('appAutostart')} />
      </Row>
      {on && (
        <div className="setting col">
          <span className="muted">{t('appAutostartHelper')}</span>
          <div className="row-actions">
            <button className="btn" onClick={() => send(true)}>{t('appAutostartRetry')}</button>
            {info?.available && key && <a className="btn" href={`/api/companion/download?k=${encodeURIComponent(key)}`} download>{t('companionDownload')}</a>}
          </div>
        </div>
      )}
    </>
  );
}

// admin: the library service compares all wishes with both music folders and tracks per-song download progress

function QuickApprove() {
  const t = useT();
  const toast = useToast((x) => x.show);
  const [code, setCode] = useState('');
  return (
    <div className="setting col">
      <span className="muted">{t('quickApproveHow')}</span>
      <input inputMode="numeric" maxLength={7} placeholder="123 456" value={code} onChange={(e) => setCode(e.target.value.replace(/[^\d ]/g, ''))} />
      <button className="btn primary" disabled={code.replace(/\s/g, '').length !== 6}
        onClick={async () => { try { await api('/auth/quick/authorize', { method: 'POST', body: { code } }); setCode(''); toast(t('quickDone')); } catch (e) { toast(e.message); } }}>{t('quickAuthorize')}</button>
    </div>
  );
}

function Devices() {
  const t = useT();
  const [list, setList] = useState([]);
  const load = () => api('/offline/devices').then(setList).catch(() => {});
  useEffect(() => { load(); }, []);
  return (
    <>
      <h3>{t('devices')}</h3>
      {list.map((d) => (
        <Row key={d.id} label={`${(d.name || d.id).slice(0, 48)}${d.id === deviceId() ? ` (${t('thisDevice')})` : ''}`} sub={new Date(d.last).toLocaleString()}>
          {d.revoked ? <span className="muted">{t('revoked')}</span> : <button className="btn" onClick={async () => { await api(`/offline/devices/${d.id}/revoke`, { method: 'POST' }); load(); }}>{t('revoke')}</button>}
        </Row>
      ))}
    </>
  );
}

function Admin() {
  const t = useT();
  const [st, setSt] = useState(null);
  const [cfg, setCfg] = useState(null);
  const [users, setUsers] = useState([]);
  const [nu, setNu] = useState({ name: '', password: '', role: 'user' });
  const toast = useToast((x) => x.show);
  const lang = useApp((s) => s.settings.lang);
  const me = useApp((s) => s.user);

  const load = () => {
    api('/library/status').then(setSt).catch(() => {});
    // app ids that were typed into this browser before they became admin settings: offer them (press Save to store them for everyone)
    api('/admin/settings').then((c) => {
      try {
        const get = (k) => localStorage.getItem(k) || '';
        setCfg({ ...c, tidal_client_id: c.tidal_client_id || get('auralis.tidalClientId'), spotify_client_id: c.spotify_client_id || get('auralis.spotifyClientId'), tidal_scopes: get('auralis.tidalScope') || c.tidal_scopes });
      } catch { setCfg(c); }
    }).catch(() => {});
    api('/users').then(setUsers).catch(() => {});
  };
  useEffect(() => { load(); }, []);
  useEffect(() => { if (!st?.running) return; const id = setInterval(load, 2000); return () => clearInterval(id); }, [st?.running]);

  return (
    <>
      <Section title={t('library_admin')}>
        <Uploader />
        <Row label={t('coverRecheck')} sub={t('coverRecheckSub')}><button className="btn" onClick={async () => { await api('/library/recheck-covers', { method: 'POST' }); toast(t('saved')); }}>{t('coverRecheck')}</button></Row>
        <Row label={lang === 'de' ? 'Ausgegraute Songs prüfen' : 'Re-check greyed-out songs'} sub={lang === 'de' ? 'Sucht für alle Nutzer nochmal in der Bibliothek, ob ausgegraute Songs nicht doch da sind (auch bei leicht anderem Titel).' : 'Looks again in the library for every user whether greyed-out songs are there after all (also under a slightly different title).'}><button className="btn" onClick={async () => { const r = await api('/library/recheck-wanted', { method: 'POST' }); toast(lang === 'de' ? `${r.found} gefunden, ${r.stillOpen} fehlen noch` : `${r.found} found, ${r.stillOpen} still missing`); }}>{lang === 'de' ? 'Jetzt prüfen' : 'Check now'}</button></Row>
        <Row label={t('aiRescan')} sub={t('aiRescanSub')}><button className="btn" onClick={async () => { await api('/library/detect-ai', { method: 'POST' }); toast(t('saved')); }}>{t('aiRescan')}</button></Row>
        {st && <Row label={`${st.tracks} ${t('tracks')} · ${st.albums} ${t('albums')} · ${st.artists} ${t('artists')}`}
          sub={st.running ? `${t('scanning')} ${st.scanned}/${st.total}` : st.last ? `${t('lastScan')}: ${new Date(st.last).toLocaleString(lang)}` : st.musicDir}>
          <button className="btn primary" disabled={st.running} onClick={async () => { await api('/library/scan', { method: 'POST' }); setTimeout(load, 400); }}>{st.running ? t('scanning') : t('scanNow')}</button>
        </Row>}
        {st?.error && <p className="err">{t('scanFailed')}: {st.error}</p>}
        {cfg && (
          <>
            <Row label={t('scanEvery')}><input type="number" min="0" value={cfg.scan_minutes} onChange={(e) => setCfg({ ...cfg, scan_minutes: +e.target.value })} /></Row>
            <Row label="Spotify Client ID" sub={t('spotifyAdminHow', location.origin + '/api/import/spotify/callback')}><input placeholder="32 Zeichen" value={cfg.spotify_client_id || ''} onChange={(e) => setCfg({ ...cfg, spotify_client_id: e.target.value.trim() })} /></Row>
            <Row label="Spotify Client Secret" sub={lang === 'de' ? 'Optional: macht „Teilen“-Links zu genauen Spotify-Songlinks. ' + (cfg.spotify_secret_set ? 'Ist gesetzt – leer lassen zum Behalten.' : '') : 'Optional: makes "Share" links exact Spotify song links. ' + (cfg.spotify_secret_set ? 'Is set – leave empty to keep.' : '')}><input type="password" autoComplete="off" placeholder={cfg.spotify_secret_set ? '••••••••' : '32 Zeichen'} value={cfg.spotify_client_secret || ''} onChange={(e) => setCfg({ ...cfg, spotify_client_secret: e.target.value.trim() })} /></Row>
            <Row label="Tidal Client ID" sub={t('tidalAdminHow', location.origin + '/api/import/tidal/callback')}><input value={cfg.tidal_client_id || ''} onChange={(e) => setCfg({ ...cfg, tidal_client_id: e.target.value.trim() })} /></Row>
            <Row label={t('tidalScopes')}><input value={cfg.tidal_scopes || ''} onChange={(e) => setCfg({ ...cfg, tidal_scopes: e.target.value })} /></Row>
            <Row label={t('discordAppId')}><input placeholder="123456789012345678" value={cfg.discord_client_id || ''} onChange={(e) => setCfg({ ...cfg, discord_client_id: e.target.value.trim() })} /></Row>
            <Row label={t('diskWarn')}><input type="number" min="1" value={cfg.disk_warn_gb} onChange={(e) => setCfg({ ...cfg, disk_warn_gb: +e.target.value })} /></Row>
            <Row label={t('leaseDays')}><input type="number" min="1" max="365" value={cfg.lease_days} onChange={(e) => setCfg({ ...cfg, lease_days: +e.target.value })} /></Row>
            <Row label={t('save')}><button className="btn" onClick={async () => { await api('/admin/settings', { method: 'PUT', body: cfg }); toast('OK'); }}>{t('save')}</button></Row>
          </>
        )}
        <p className="muted">{t('lidarrHook')}</p>
      </Section>
      <Section title={t('users')}>
        {users.map((u) => (
          <Row key={u.id} label={u.name} sub={u.role}>
            <div className="row-actions">
              {u.id !== me?.id && <button className="btn sm" onClick={async () => { if (!confirm(t('resetConfirm', u.name))) return; try { const r = await api(`/users/${u.id}/reset-password`, { method: 'POST' }); prompt(t('resetShown', u.name), r.password); } catch (e) { toast(e.message); } }}>{t('resetPw')}</button>}
              {u.email_verified && <button className="btn sm" onClick={async () => { try { await api(`/users/${u.id}/send-reset`, { method: 'POST' }); toast(t('resetMailSent')); } catch (e) { toast(e.message); } }}>{t('sendResetMail')}</button>}
              {u.role !== 'admin' && <button className="btn danger sm" onClick={async () => { await api(`/users/${u.id}`, { method: 'DELETE' }); load(); }}>{t('delete')}</button>}
            </div>
          </Row>
        ))}
        <div className="setting col">
          <b>{t('addUser')}</b>
          <input placeholder={t('username')} value={nu.name} onChange={(e) => setNu({ ...nu, name: e.target.value })} />
          <input type="password" placeholder={t('passwordMin')} value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} />
          <select value={nu.role} onChange={(e) => setNu({ ...nu, role: e.target.value })}><option value="user">{t('user')}</option><option value="admin">{t('admin')}</option></select>
          <button className="btn primary" disabled={!nu.name || nu.password.length < 10}
            onClick={async () => { try { await api('/users', { method: 'POST', body: nu }); setNu({ name: '', password: '', role: 'user' }); load(); } catch (e) { toast(e.message); } }}>{t('create')}</button>
        </div>
      </Section>
    </>
  );
}
