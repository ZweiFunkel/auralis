import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, squareJpeg, last, remember } from './api.js';
import { Avatar, Loading, PlaylistCover, Shelf } from './components.jsx';
import { useApp, useT, useToast } from './store.js';
import { joinJam } from './jam.js';

const GB = 1024 ** 3;
const gb = (b) => (b == null ? '–' : (b / GB).toFixed(b / GB >= 100 ? 0 : 1) + ' GB');

function useText() {
  const lang = useApp((s) => s.settings.lang);
  return (de, en) => (lang === 'de' ? de : en);
}
const ago = (ts, L) => {
  if (!ts) return L('nie', 'never');
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 90) return L('gerade eben', 'just now');
  if (s < 3600) return L(`vor ${Math.round(s / 60)} Min.`, `${Math.round(s / 60)} min ago`);
  if (s < 86400) return L(`vor ${Math.round(s / 3600)} Std.`, `${Math.round(s / 3600)} h ago`);
  return L(`vor ${Math.round(s / 86400)} Tg.`, `${Math.round(s / 86400)} d ago`);
};
const when = (ts, lang) => (ts ? new Date(ts).toLocaleString(lang === 'de' ? 'de-DE' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' }) : '–');
const hours = (secs) => (secs >= 3600 ? (secs / 3600).toFixed(1) + ' h' : Math.round(secs / 60) + ' min');
const dur = (s, L) => {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? L(`${d} Tg. ${h} Std.`, `${d} d ${h} h`) : h ? `${h} h ${m} min` : `${m} min`;
};

function Stat({ label, value, sub }) {
  return <div className="stat"><span>{label}</span><b>{value}</b>{sub && <small>{sub}</small>}</div>;
}
function Bar({ pct, warn }) {
  return <div className="bar"><i style={{ width: `${Math.min(100, Math.max(0, pct))}%`, background: warn ? 'var(--danger, #ff5d5d)' : undefined }} /></div>;
}

function TopList({ items, render }) {
  if (!items?.length) return <p className="muted">–</p>;
  const max = Math.max(1, ...items.map((x) => x.n || 0));
  return <ol className="toplist">{items.map((x, i) => <li key={i} className={i < 3 ? `top${i + 1}` : ''}><i className="tl-bar" style={{ width: `${Math.max(6, ((x.n || 0) / max) * 100)}%` }} /><span className="rank">{i + 1}</span>{render(x)}<em>{x.n}×</em></li>)}</ol>;
}

function MyStats({ L }) {
  const [d, setD] = useState(null);
  const [range, setRange] = useState('week');
  useEffect(() => { api('/me/stats').then(setD).catch(() => {}); }, []);
  if (!d) return null;
  const r = d[range];
  return (
    <section>
      
      <div className="tabs">
        {[['week', L('7 Tage', '7 days')], ['month', L('30 Tage', '30 days')], ['all', L('Gesamt', 'All time')]].map(([k, l]) => <button key={k} className={`tab ${range === k ? 'on' : ''}`} onClick={() => setRange(k)}>{l}</button>)}
      </div>
      <div className="stats">
        <Stat label={L('Wiedergaben', 'Plays')} value={r.plays.c} />
        <Stat label={L('Hörzeit', 'Listening time')} value={hours(r.plays.secs)} />
        <Stat label={L('Gelikte Songs', 'Liked songs')} value={d.likes} />
        <Stat label="Playlists" value={d.playlists} />
      </div>
      <div className="cols2">
        <div><h3>{L('Top-Songs', 'Top songs')}</h3><TopList items={r.tracks} render={(x) => <Link to={`/album/${x.albumId}`}>{x.title} <small>{x.artist}</small></Link>} /></div>
        <div><h3>{L('Top-Künstler', 'Top artists')}</h3><TopList items={r.artists} render={(x) => <Link to={`/artist/${x.id}`}>{x.name}</Link>} /></div>
      </div>
      <h3 className="recent-head">{L('Zuletzt gehört', 'Recently played')} <Link to="/history">{L('Alle ansehen →', 'View all →')}</Link></h3>
      <ul className="recent">{d.recent.slice(0, 8).map((x, i) => <li key={i}><Link to={`/album/${x.albumId}`}>{x.title} <small>{x.artist}</small></Link><em>{ago(x.ts, L)}</em></li>)}</ul>
    </section>
  );
}

function People({ L, lang }) {
  const [list, setList] = useState(null);
  const [ov, setOv] = useState(null);
  useEffect(() => {
    const load = () => { api('/admin/people').then(setList).catch(() => {}); api('/admin/overview').then(setOv).catch(() => {}); };
    load();
    const i = setInterval(load, 30000);
    return () => clearInterval(i);
  }, []);
  if (!list) return null;
  const max = Math.max(1, ...(ov?.days || []).map((x) => x.plays));
  return (
    <section>
      <h2>{L('Benutzer', 'People')}</h2>
      <div className="people">
        {list.map((u) => (
          <div className="person" key={u.id}>
            <div className="p-head">
              <span className={`dot-state ${u.online ? 'on' : ''}`} />
              <b>{u.name}</b>{u.role === 'admin' && <span className="chip tiny">admin</span>}
              <small className="muted">{u.online ? L('online', 'online') : ago(u.lastSeen, L)}</small>
            </div>
            <div className="p-line muted">{L('Zuletzt da', 'Last seen')}: {when(u.lastSeen, lang)} · {L('Angelegt', 'Created')}: {when(u.created, lang)}</div>
            {u.devices.length > 0 && <div className="p-line muted">{L('Geräte', 'Devices')}: {u.devices.map((d) => `${d.name || '?'}${d.revoked ? ' ✕' : ''} (${ago(d.last, L)})`).join(' · ')}</div>}
          </div>
        ))}
      </div>
      {ov && (
        <>
          <h3>{L('Wiedergaben pro Tag', 'Plays per day')}</h3>
          <div className="spark">
            {ov.days.map((d) => <div key={d.day} title={`${new Date(d.day).toLocaleDateString()}: ${d.plays}`}><i style={{ height: `${(d.plays / max) * 100}%` }} /><small>{new Date(d.day).toLocaleDateString(lang === 'de' ? 'de-DE' : 'en-GB', { weekday: 'short' })}</small></div>)}
          </div>
        </>
      )}
    </section>
  );
}

function Power({ L, lang }) {
  const [p, setP] = useState(null);
  const [price, setPrice] = useState('');
  const toast = useToast((x) => x.show);
  const load = () => api('/admin/power').then((r) => { setP(r); setPrice((x) => x || String(r.price)); }).catch(() => {});
  useEffect(() => { load(); const i = setInterval(load, 60000); return () => clearInterval(i); }, []);
  if (!p) return null;
  const eur = (v) => `${v.toFixed(2)} €`;
  const names = { day: L('24 Stunden', '24 hours'), week: L('7 Tage', '7 days'), month: L('30 Tage', '30 days'), half: L('6 Monate', '6 months'), year: L('1 Jahr', '1 year'), all: L('Gesamt', 'Total') };
  const save = async () => { try { setP(await api('/admin/power', { method: 'POST', body: { price } })); toast(L('Gespeichert', 'Saved')); } catch (e) { toast(e.message); } };
  const mon = (m) => new Date(`${m}-01T12:00:00`).toLocaleDateString(lang === 'de' ? 'de-DE' : 'en-GB', { month: 'long', year: 'numeric' });
  return (
    <>
      <h3>{L('Stromkosten (geschätzt)', 'Power cost (estimated)')}</h3>
      <div className="setting">
        <span>{L('Strompreis pro kWh', 'Price per kWh')}</span>
        <span className="row-actions"><input className="input" style={{ width: 90 }} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} /> €<button className="btn" onClick={save}>{L('Speichern', 'Save')}</button></span>
      </div>
      <div className="stats">
        {p.periods.map((x) => <Stat key={x.key} label={names[x.key]} value={eur(x.cost)} sub={`${x.kwh.toFixed(2)} kWh${x.key !== 'all' && x.hours < ({ day: 24, week: 168, month: 720, half: 4368, year: 8760 })[x.key] ? ` · ${L('seit Messbeginn', 'since tracking began')}` : ''}`} />)}
        <Stat label={L('Hochrechnung Monat', 'Forecast month')} value={eur(p.forecast.month)} sub={L('nach bisherigem Schnitt', 'at the average so far')} />
        <Stat label={L('Hochrechnung Jahr', 'Forecast year')} value={eur(p.forecast.year)} sub={`${p.forecast.kwhYear.toFixed(0)} kWh`} />
      </div>
      {p.months.length > 0 && <div className="p-line muted">{p.months.map((m) => `${mon(m.month)}: ${eur(m.cost)} (${m.kwh.toFixed(2)} kWh)`).join(' · ')}</div>}
      <div className="p-line muted">{L('Messung seit', 'Tracking since')} {when(p.since, lang)} · {L('Schätzung aus der Auslastung (Pi 4 hat keinen Strommesser), nur das Board ohne USB-Platten.', 'estimated from the load (the Pi 4 has no power meter), board only, without USB drives.')}</div>
    </>
  );
}

// traffic lights: one glance tells whether the server side is healthy (this was missing when downloads silently stood still for days)
function Health({ s, L, lang }) {
  const now = Date.now();
  const sv = s.services || {};
  const items = [];
  const add = (name, level, text) => items.push({ name, level, text });
  add(L('Temperatur', 'Temperature'), s.temp == null ? 'ok' : s.temp > 80 ? 'bad' : s.temp > 70 ? 'warn' : 'ok', s.temp == null ? '–' : `${s.temp.toFixed(0)} °C${s.temp > 80 ? L(' – drosselt, besser kühlen', ' – throttling, cool it') : ''}`);
  if (s.undervolt != null) add(L('Netzteil', 'Power supply'), s.undervolt ? 'bad' : 'ok', s.undervolt ? L('Unterspannung', 'undervoltage') : 'OK');
  const load = s.load[0] / Math.max(1, s.cores);
  add(L('Last', 'Load'), load > 1.5 ? 'bad' : load > 1 ? 'warn' : 'ok', `${(load * 100).toFixed(0)} %`);
  if (sv.smartlib) add('Smart-Library', sv.smartlib.error ? 'bad' : sv.smartlib.last && now - sv.smartlib.last > 15 * 60e3 ? 'warn' : 'ok', sv.smartlib.error ? sv.smartlib.error : `${L('Sync', 'sync')} ${when(sv.smartlib.last, lang)}`);
  if (sv.sab) add('SABnzbd', sv.sab.error ? 'bad' : 'ok', sv.sab.error ? sv.sab.error : `${sv.sab.queue} ${L('in der Warteschlange', 'queued')}`);
  add('Lidarr', s.lidarr.error ? 'bad' : 'ok', s.lidarr.error ? s.lidarr.error : `${L('letzter Lauf', 'last run')} ${when(s.lidarr.last, lang)}`);
  if (sv.finder) add(L('Song-Sucher', 'Song finder'), sv.finder.last && now - sv.finder.last > 6 * 3600e3 ? 'warn' : 'ok', `${L('zuletzt', 'last')} ${when(sv.finder.last, lang)}`);
  const mem = (s.memTotal - s.memFree) / s.memTotal;
  add(L('Speicher', 'Memory'), mem > 0.95 ? 'warn' : 'ok', `${(mem * 100).toFixed(0)} %`);
  const bad = items.filter((x) => x.level === 'bad').length, warn = items.filter((x) => x.level === 'warn').length;
  return (
    <div className="health">
      <div className={`health-top ${bad ? 'bad' : warn ? 'warn' : 'ok'}`}>{bad ? L(`${bad} Problem(e)`, `${bad} problem(s)`) : warn ? L(`${warn} Warnung(en)`, `${warn} warning(s)`) : L('Alles in Ordnung', 'All good')}</div>
      {items.map((x) => <div key={x.name} className="health-row"><i className={x.level} /><b>{x.name}</b><span className="muted ellip">{x.text}</span></div>)}
    </div>
  );
}

function System({ L, lang }) {
  const [s, setS] = useState(null);
  useEffect(() => {
    const load = () => api('/admin/system').then(setS).catch(() => {});
    load();
    const i = setInterval(load, 10000);
    return () => clearInterval(i);
  }, []);
  if (!s) return null;
  const memUsed = s.memTotal - s.memFree;
  const musicPct = s.disk.musicTotal ? ((s.disk.musicTotal - s.disk.musicFree) / s.disk.musicTotal) * 100 : 0;
  const dataPct = s.disk.dataTotal ? ((s.disk.dataTotal - s.disk.dataFree) / s.disk.dataTotal) * 100 : 0;
  const loadPct = Math.min(100, (s.load[0] / Math.max(1, s.cores)) * 100);
  // the Pi 4 has no power meter: measured idle ≈ 2.7 W, full load ≈ 6.4 W (board only, without USB drives)
  const watts = 2.7 + 3.7 * (loadPct / 100);
  const w = s.wanted;
  return (
    <section>
      <h2>{L('Server (Raspberry Pi)', 'Server (Raspberry Pi)')}</h2>
      <Health s={s} L={L} lang={lang} />
      <div className="stats">
        <Stat label={L('Läuft seit', 'Uptime')} value={dur(s.uptime, L)} sub={`${L('App', 'App')}: ${dur(s.appUptime, L)}`} />
        <Stat label="CPU" value={`${s.load[0].toFixed(2)}`} sub={`${s.cores} ${L('Kerne', 'cores')} · ${s.load.map((x) => x.toFixed(1)).join(' / ')}`} />
        <Stat label={L('Temperatur', 'Temperature')} value={s.temp == null ? '–' : `${s.temp.toFixed(0)} °C`} sub={s.temp > 75 ? L('heiß!', 'hot!') : ''} />
        <Stat label={L('Strom (geschätzt)', 'Power (estimated)')} value={`≈ ${watts.toFixed(1)} W`} sub={s.undervolt ? L('⚠ Unterspannung! Netzteil prüfen', '⚠ Undervoltage! check the power supply') : `≈ ${(watts * 24 / 1000).toFixed(2)} kWh/${L('Tag', 'day')}`} />
        <Stat label={L('Arbeitsspeicher', 'Memory')} value={`${gb(memUsed)} / ${gb(s.memTotal)}`} sub={`Auralis ${(s.appRss / 1048576).toFixed(0)} MB`} />
      </div>
      <div className="setting col"><span>CPU {L('Auslastung', 'load')} <b>{loadPct.toFixed(0)}%</b></span><Bar pct={loadPct} warn={loadPct > 90} /></div>
      <div className="setting col"><span>{L('Musik-Laufwerk', 'Music drive')}: {gb(s.disk.musicFree)} {L('frei von', 'free of')} {gb(s.disk.musicTotal)}</span><Bar pct={musicPct} warn={musicPct > 90} /></div>
      <div className="setting col"><span>{L('System-Laufwerk', 'System drive')}: {gb(s.disk.dataFree)} {L('frei von', 'free of')} {gb(s.disk.dataTotal)}</span><Bar pct={dataPct} warn={dataPct > 90} /></div>
      <div className="stats">
        <Stat label={L('Songs', 'Tracks')} value={s.counts.tracks} />
        <Stat label="Alben" value={s.counts.albums} />
        <Stat label={L('Künstler', 'Artists')} value={s.counts.artists} />
        <Stat label={L('Datenbank', 'Database')} value={`${(s.dbSize / 1048576).toFixed(1)} MB`} />
        <Stat label={L('Benutzer', 'Users')} value={s.counts.users} sub={`${s.counts.sessions} ${L('Anmeldungen', 'sessions')}`} />
        <Stat label={L('Wiedergaben', 'Plays')} value={s.counts.plays} />
      </div>
      <Power L={L} lang={lang} />
      <h3>{L('Musik-Anfragen (Lidarr)', 'Music requests (Lidarr)')}</h3>
      <div className="stats">
        <Stat label={L('Wartet', 'Queued')} value={w.pending || 0} />
        <Stat label={L('Angefragt', 'Requested')} value={w.requested || 0} />
        <Stat label={L('Keine Quelle', 'No source')} value={(w.notfound || 0) + (w.failed || 0)} />
      </div>
      <div className="p-line muted">
        Lidarr: {s.lidarr.error ? `${L('Fehler', 'error')}: ${s.lidarr.error}` : 'OK'} · {L('letzter Lauf', 'last run')}: {when(s.lidarr.last, lang)} ·
        {' '}{L('Bibliotheks-Scan', 'Library scan')}: {s.scan.running ? `${s.scan.scanned}/${s.scan.total}` : `${L('fertig', 'idle')} (${when(s.scan.last, lang)})`}
      </div>
      <div className="p-line muted">{s.host} · {s.platform} · Node {s.node}</div>
    </section>
  );
}

function ProfileHead() {
  const t = useT();
  const toast = useToast((x) => x.show);
  const user = useApp((x) => x.user);
  const [pl] = useState(null);
  const pick = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try { const r = await api('/me/avatar', { method: 'POST', body: { data: await squareJpeg(f) } }); useApp.setState({ user: { ...user, avatar: r.avatar } }); toast(t('saved')); } catch (x) { toast(x.message); }
  };
  return (
    <div className="profile-head">
      <label className="profile-pic" title={t('changePhoto')}><Avatar user={user} size={160} /><span className="profile-pic-hint">{t('changePhoto')}</span><input type="file" accept="image/*" hidden onChange={pick} /></label>
      <div><span className="eyebrow">{t('profile')}</span><h1>{user?.name}</h1>
        {user?.avatar && <button className="chip" onClick={async () => { await api('/me/avatar', { method: 'DELETE' }); useApp.setState({ user: { ...user, avatar: null } }); }}>{t('removeImage')}</button>}</div>
    </div>
  );
}

function PersonCard({ u }) {
  return (
    <Link to={`/user/${u.id}`} className="person-card">
      <Avatar user={u} size={120} /><b className="ellip">{u.name}</b><span className="muted">{u.isMe ? 'Du' : 'Profil'}</span>
    </Link>
  );
}

function FollowBtn2({ u, onChange }) {
  const t = useT();
  if (u.isMe) return null;
  return <button className={`chip ${u.iFollow ? 'on' : ''}`} onClick={async () => { await api(`/people/${u.id}/follow`, { method: u.iFollow ? 'DELETE' : 'POST' }); onChange(); }}>{u.iFollow ? t('following') : t('follow')}</button>;
}

// public profile: picture, name, public playlists, followers / following (only what the person made public, never listening statistics)
export function UserProfile() {
  const t = useT();
  const toast = useToast((x) => x.show);
  const { id } = useParams();
  const [u, setU] = useState(() => last(`/people/${id}`));
  const [rev, setRev] = useState(0);
  useEffect(() => { setU(last(`/people/${id}`)); api(`/people/${id}`).then((d) => { remember(`/people/${id}`, d); setU(d); }).catch(() => setU((old) => old || false)); }, [id, rev]);
  const [live, setLive] = useState(null);
  useEffect(() => { const f = () => api(`/jam/of/${id}`).then(setLive).catch(() => {}); f(); const i = setInterval(f, 8000); return () => clearInterval(i); }, [id]);
  if (u === false) return <div className="page"><p className="muted">{t('notFound')}</p></div>;
  if (!u) return <div className="page"><Loading /></div>;
  return (
    <div className="page">
      <div className="profile-head">
        <div className="profile-pic static"><Avatar user={u} size={160} /></div>
        <div>
          <span className="eyebrow">{t('profile')}</span><h1>{u.name}</h1>
          <div className="muted">{u.playlists.length} {t('publicPlaylists')} · {u.followers} {t('followers')} · {u.following} {t('followingCount')}</div>
          <div className="chips"><FollowBtn2 u={u} onChange={() => setRev(rev + 1)} />{live && !u.isMe && <button className="chip active" onClick={() => joinJam(live.code).then(() => toast(`${t('jamWith')} ${u.name}`)).catch((e) => toast(e.message))}>▶ {t('jamJoin')}</button>}{u.isMe && <Link className="chip" to="/me">{t('myStats')}</Link>}</div>
        </div>
      </div>
      {u.playlists.length > 0 && <Shelf title={t('publicPlaylistsTitle')}>{u.playlists.map((p) => (
        <Link key={p.id} to={`/playlist/${p.id}`} className="card"><PlaylistCover pl={p} size="100%" className="card-cover" /><div className="card-title">{p.name}</div><div className="card-sub">{p.count} {t('tracks')}</div></Link>
      ))}</Shelf>}
      {u.followerList.length > 0 && <Shelf title={t('followers')}>{u.followerList.map((x) => <PersonCard key={x.id} u={x} />)}</Shelf>}
      {u.followingList.length > 0 && <Shelf title={t('followingTitle')}>{u.followingList.map((x) => <PersonCard key={x.id} u={x} />)}</Shelf>}
    </div>
  );
}

export function PeoplePage() {
  const t = useT();
  const [list, setList] = useState(() => last('/people'));
  const [rev, setRev] = useState(0);
  useEffect(() => { api("/people").then((d) => { remember('/people', d); setList(d); }).catch(() => setList((old) => old || [])); }, [rev]);
  if (!list) return <div className="page"><Loading /></div>;
  return (
    <div className="page">
      <h1>{t('people')}</h1>
      <div className="people-grid">{list.map((u) => <div key={u.id} className="person-tile"><PersonCard u={u} /><FollowBtn2 u={u} onChange={() => setRev(rev + 1)} /></div>)}</div>
    </div>
  );
}

export function MyStatsPage() {
  const L = useText();
  const now = new Date();
  const recapOpen = now >= new Date(now.getFullYear(), 10, 30);
  return (
    <div className="page activity">
      <ProfileHead />
      <p className="muted">{L('Diese Statistik siehst nur du.', 'Only you can see these statistics.')}</p>
      <h2>{L('Meine Statistik', 'My stats')}</h2>
      {recapOpen && <Link to="/recap" className="recap-banner"><b>{L(`Dein Jahresrückblick ${now.getFullYear()}`, `Your ${now.getFullYear()} recap`)}</b><span>{L('Ansehen', 'View')} →</span></Link>}
      <MyStats L={L} />
    </div>
  );
}

export function ActivityBody() {
  const L = useText();
  const lang = useApp((s) => s.settings.lang);
  return (
    <div className="activity">
      <People L={L} lang={lang} />
      <System L={L} lang={lang} />
    </div>
  );
}
