import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, artistImageUrl, avatarUrl, coverUrl, ensureMediaKey, streamUrl } from './api.js';
import { usePlayer, useApp } from './store.js';
import { Avatar, ArtistPic, Cover } from './components.jsx';

const DE_MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SLIDE_MS = 7000;


const loadImg = (src) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src; });
const fitText = (c, text, max) => { let t = String(text); while (c.measureText(t).width > max && t.length > 4) t = t.slice(0, -2); return t === String(text) ? t : `${t}…`; };

// the shareable end card (1080 x 1920): picture + name on top, the year in numbers, Auralis logo as a watermark
async function drawCard(d, user, year, L) {
  await ensureMediaKey().catch(() => {});
  const W = 1080, H = 1920;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const c = cv.getContext('2d');
  const [logo, av, cover, artist] = await Promise.all([
    loadImg('/icon.svg'),
    user?.avatar ? loadImg(avatarUrl(user.id, user.avatar)) : null,
    d.topTracks[0] ? loadImg(coverUrl(d.topTracks[0].albumId)) : null,
    d.topArtists[0] ? loadImg(artistImageUrl(d.topArtists[0].id)) : null,
  ]);
  const g = c.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#3a1d8f'); g.addColorStop(0.5, '#6c2bd9'); g.addColorStop(1, '#0e7490');
  c.fillStyle = g; c.fillRect(0, 0, W, H);
  const glow = c.createRadialGradient(W * 0.2, 120, 0, W * 0.2, 120, 900); glow.addColorStop(0, '#ffffff30'); glow.addColorStop(1, '#ffffff00');
  c.fillStyle = glow; c.fillRect(0, 0, W, H);
  if (logo) { c.globalAlpha = 0.1; c.drawImage(logo, W - 720, H - 1100, 1000, 1000); c.globalAlpha = 1; }
  c.textBaseline = 'alphabetic'; c.fillStyle = '#fff';
  // header: avatar + name
  const ax = 90, ay = 90, ar = 56;
  c.save(); c.beginPath(); c.arc(ax + ar, ay + ar, ar, 0, Math.PI * 2); c.closePath(); c.clip();
  if (av) c.drawImage(av, ax, ay, ar * 2, ar * 2); else { c.fillStyle = '#ffffff30'; c.fillRect(ax, ay, ar * 2, ar * 2); c.fillStyle = '#fff'; c.font = '700 60px Inter, Segoe UI, sans-serif'; c.textAlign = 'center'; c.fillText((user?.name || '?')[0].toUpperCase(), ax + ar, ay + ar + 21); c.textAlign = 'left'; }
  c.restore();
  c.fillStyle = '#fff'; c.font = '800 54px Inter, Segoe UI, sans-serif'; c.fillText(fitText(c, user?.name || '', 700), ax + ar * 2 + 28, ay + ar + 6);
  c.font = '600 32px Inter, Segoe UI, sans-serif'; c.globalAlpha = 0.8; c.fillText(L('Mein Musikjahr', 'My year in music'), ax + ar * 2 + 28, ay + ar + 50); c.globalAlpha = 1;
  // headline number
  c.font = '900 300px Inter, Segoe UI, sans-serif'; c.fillText(String(year), 80, 520);
  c.font = '700 44px Inter, Segoe UI, sans-serif'; c.globalAlpha = 0.9;
  c.fillText(`${d.minutes.toLocaleString('de-DE')} ${L('Minuten', 'minutes')} · ${d.plays.toLocaleString('de-DE')} ${L('Wiedergaben', 'plays')}`, 90, 590); c.globalAlpha = 1;
  // top artist block
  const rr = (x, y, w, h, r) => { c.beginPath(); c.roundRect(x, y, w, h, r); };
  c.fillStyle = '#00000033'; rr(70, 650, 940, 300, 36); c.fill();
  if (artist) { c.save(); rr(100, 680, 240, 240, 120); c.clip(); c.drawImage(artist, 100, 680, 240, 240); c.restore(); }
  c.fillStyle = '#fff'; c.globalAlpha = 0.75; c.font = '700 30px Inter, Segoe UI, sans-serif'; c.fillText(L('KÜNSTLER DES JAHRES', 'TOP ARTIST').toUpperCase(), artist ? 380 : 110, 760); c.globalAlpha = 1;
  c.font = '900 72px Inter, Segoe UI, sans-serif'; c.fillText(fitText(c, d.topArtists[0]?.name || '', artist ? 600 : 860), artist ? 380 : 110, 850);
  c.font = '600 34px Inter, Segoe UI, sans-serif'; c.globalAlpha = 0.8; c.fillText(`${d.topArtists[0]?.n || 0} ${L('Wiedergaben', 'plays')}`, artist ? 380 : 110, 905); c.globalAlpha = 1;
  // top songs
  c.font = '800 44px Inter, Segoe UI, sans-serif'; c.fillText(L('Top-Songs', 'Top songs'), 90, 1060);
  d.topTracks.slice(0, 5).forEach((x, i) => {
    const y = 1100 + i * 118;
    c.fillStyle = '#ffffff1f'; rr(70, y, 940, 98, 24); c.fill();
    c.fillStyle = '#fff'; c.font = '900 46px Inter, Segoe UI, sans-serif'; c.fillText(String(i + 1), 110, y + 66);
    if (i === 0 && cover) { c.save(); rr(170, y + 9, 80, 80, 14); c.clip(); c.drawImage(cover, 170, y + 9, 80, 80); c.restore(); }
    const tx = i === 0 && cover ? 275 : 180;
    c.font = '700 38px Inter, Segoe UI, sans-serif'; c.fillText(fitText(c, x.title, 690 - (tx - 180)), tx, y + 45);
    c.font = '500 28px Inter, Segoe UI, sans-serif'; c.globalAlpha = 0.75; c.fillText(fitText(c, x.artist, 690 - (tx - 180)), tx, y + 82); c.globalAlpha = 1;
    c.font = '700 32px Inter, Segoe UI, sans-serif'; c.textAlign = 'right'; c.fillText(`${x.n}×`, 975, y + 62); c.textAlign = 'left';
  });
  // genre + streak chips
  const chips = [d.topGenres[0]?.name, `${d.streak} ${L('Tage Serie', 'day streak')}`, `${d.artists} ${L('Künstler', 'artists')}`].filter(Boolean);
  let cx = 90; c.font = '700 32px Inter, Segoe UI, sans-serif';
  for (const t of chips) { const w = c.measureText(t).width + 56; c.fillStyle = '#ffffff26'; rr(cx, 1730, w, 64, 32); c.fill(); c.fillStyle = '#fff'; c.fillText(t, cx + 28, 1772); cx += w + 16; }
  // footer: logo + name
  if (logo) c.drawImage(logo, 90, 1818, 70, 70);
  c.fillStyle = '#fff'; c.font = '900 52px Inter, Segoe UI, sans-serif'; c.fillText('Auralis', 180, 1872);
  c.font = '500 28px Inter, Segoe UI, sans-serif'; c.globalAlpha = 0.7; c.textAlign = 'right'; c.fillText(location.host, 990, 1870); c.textAlign = 'left'; c.globalAlpha = 1;
  return new Promise((ok) => cv.toBlob(ok, 'image/png'));
}

function SummaryCard({ d, user, year, L }) {
  const [blob, setBlob] = useState(null);
  const [url, setUrl] = useState('');
  useEffect(() => {
    let live = true, u = '';
    drawCard(d, user, year, L).then((b) => { if (!live || !b) return; u = URL.createObjectURL(b); setBlob(b); setUrl(u); });
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, []);
  const file = `auralis-${year}.png`;
  const save = () => { const a = document.createElement('a'); a.href = url; a.download = file; a.click(); };
  const share = async () => {
    try { const f = new File([blob], file, { type: 'image/png' }); if (navigator.canShare?.({ files: [f] })) await navigator.share({ files: [f], title: `Auralis ${year}` }); else save(); } catch { /* cancelled */ }
  };
  return (
    <div className="rcard" style={{ pointerEvents: 'auto' }}>
      {url ? <img src={url} alt="" /> : <div className="rcard-ph">…</div>}
      <div className="rchips"><button className="btn primary" disabled={!blob} onClick={save}>{L('Als Bild speichern', 'Save as image')}</button>{navigator.canShare && <button className="btn" disabled={!blob} onClick={share}>{L('Teilen', 'Share')}</button>}</div>
    </div>
  );
}

// the top song plays quietly in the background while the story runs (the normal player is paused meanwhile)
function useStoryMusic(trackId, on) {
  const au = useRef(null);
  const [muted, setMuted] = useState(false);
  useEffect(() => {
    if (!trackId || !on) return undefined;
    let dead = false;
    try { usePlayer.getState().toggle(false); } catch { /* nothing playing */ }
    (async () => {
      await ensureMediaKey().catch(() => {});
      if (dead) return;
      const a = new Audio(streamUrl(trackId));
      a.loop = true; a.volume = 0;
      a.addEventListener('loadedmetadata', () => { if (a.duration > 100) a.currentTime = Math.min(40, a.duration * 0.25); }, { once: true });
      au.current = a;
      a.play().then(() => { let v = 0; const id = setInterval(() => { v = Math.min(0.55, v + 0.05); a.volume = v; if (v >= 0.55) clearInterval(id); }, 120); }).catch(() => {});
    })();
    return () => { dead = true; au.current?.pause(); au.current = null; };
  }, [trackId, on]);
  useEffect(() => { if (au.current) au.current.muted = muted; }, [muted]);
  return [muted, setMuted];
}

// numbers count up when their slide appears
function Count({ to, active, dur = 1400 }) {
  const [v, setV] = useState(0);
  useEffect(() => {
    if (!active) { setV(0); return undefined; }
    let raf; const t0 = performance.now();
    const step = (t) => { const p = Math.min(1, (t - t0) / dur); setV(Math.round(to * (1 - (1 - p) ** 4))); if (p < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to, active, dur]);
  return <>{v.toLocaleString('de-DE')}</>;
}

const Rank = ({ items, active, to, first }) => (
  <ol className="rk">
    {items.map((x, i) => (
      <li key={x.key} style={{ '--i': i }} className={active ? 'in' : ''}>
        <i>{i + 1}</i>
        <Link to={to(x)}><b>{x.name}</b>{x.sub && <span>{x.sub}</span>}</Link>
        <em>{x.n}×</em>
      </li>
    ))}
  </ol>
);

// "Wrapped" style story: full screen, tap through, bars on top, auto-advance
export function Recap() {
  const lang = useApp((s) => s.settings.lang);
  const admin = useApp((s) => s.user?.role === 'admin');
  const user = useApp((s) => s.user);
  const nav = useNavigate();
  const L = (de, en) => (lang === 'de' ? de : en);
  const [d, setD] = useState(null);
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const year = new Date().getFullYear();
  const preview = admin && new URLSearchParams(location.search).get('preview') === '1';
  useEffect(() => { api(`/me/recap?year=${year}${preview ? '&preview=1' : ''}`).then(setD).catch(() => setD({ available: false })); }, []);

  const [muted, setMuted] = useStoryMusic(d?.topTracks?.[0]?.id, !!d?.available && !d?.empty);
  const slides = useMemo(() => {
    if (!d?.available || d.empty) return [];
    const months = lang === 'de' ? DE_MONTHS : EN_MONTHS;
    const max = Math.max(1, ...d.perMonth);
    const day = new Date(d.bestDay.date).toLocaleDateString(lang === 'de' ? 'de-DE' : 'en-GB', { day: 'numeric', month: 'long' });
    const days = Math.floor(d.minutes / 1440), hrs = Math.floor((d.minutes % 1440) / 60);
    const part = d.hour < 5 ? L('Nachteule', 'Night owl') : d.hour < 11 ? L('Frühaufsteher', 'Early bird') : d.hour < 17 ? L('Tagesmensch', 'Daytime listener') : d.hour < 22 ? L('Abendhörer', 'Evening listener') : L('Nachteule', 'Night owl');
    const s = [];
    s.push({ k: 'intro', hue: 265, node: () => (
      <><div className="rhello"><Avatar user={user} size={84} /><b>{user?.name}</b></div><small>{L('Dein', 'Your')}</small><div className="rbig sm">{year}</div><h2>{L('in Musik', 'in music')}</h2><p>{L('Tippe, um weiterzugehen', 'Tap to continue')}</p></>) });
    s.push({ k: 'min', hue: 300, node: (a) => (
      <><small>{L('Du hast gehört', 'You listened for')}</small><div className="rbig"><Count to={d.minutes} active={a} /></div><h2>{L('Minuten', 'minutes')}</h2>
        <p>{days > 0 ? L(`Das sind ${days} Tage und ${hrs} Stunden am Stück.`, `That is ${days} days and ${hrs} hours non-stop.`) : L(`Das sind ${hrs} Stunden.`, `That is ${hrs} hours.`)}</p>
        <div className="rchips"><span><b>{d.plays}</b> {L('Wiedergaben', 'plays')}</span><span><b>{d.tracks}</b> {L('Songs', 'songs')}</span><span><b>{d.artists}</b> {L('Künstler', 'artists')}</span></div></>) });
    s.push({ k: 'perday', hue: 250, node: (a) => (
      <><small>{L('An Tagen mit Musik', 'On days with music')}</small><div className="rbig"><Count to={Math.round(d.minutes / Math.max(1, d.activeDays))} active={a} /></div><h2>{L('Minuten im Schnitt', 'minutes on average')}</h2>
        <p>{d.activeDays} {L('Tage waren bei dir musikalisch', 'days of music this year')}. {d.activeDays > 250 ? L('Fast jeden Tag!', 'Almost every day!') : d.activeDays > 120 ? L('Ziemlich oft.', 'Pretty often.') : L('Genau richtig dosiert.', 'Just the right dose.')}</p></>) });
    if (d.topArtists.length) s.push({ k: 'artist0', hue: 320, node: () => (
      <><small>{L('Dein Künstler des Jahres', 'Your top artist')}</small>
        <div className="rhero"><ArtistPic id={d.topArtists[0].id} albumId={null} size="min(52vw, 40vh, 340px)" className="rhero-img" /></div>
        <div className="rbig name"><Link to={`/artist/${d.topArtists[0].id}`}>{d.topArtists[0].name}</Link></div>
        <p>{d.topArtists[0].n} {L('Wiedergaben', 'plays')} · {Math.round(d.topArtists[0].secs / 3600)} h</p></>) });
    if (d.topArtists.length > 1) s.push({ k: 'artist', hue: 335, node: (a) => (
      <><small>{L('Deine Top-Künstler', 'Your top artists')}</small>
        <Rank active={a} first items={d.topArtists.map((x) => ({ key: x.id, id: x.id, name: x.name, n: x.n }))} to={(x) => `/artist/${x.id}`} /></>) });
    if (d.topTracks.length) s.push({ k: 'song0', hue: 10, node: () => (
      <><small>{L('Dein Song des Jahres', 'Your song of the year')}</small>
        <div className="rhero"><Cover albumId={d.topTracks[0].albumId} size="min(60vw, 42vh, 360px)" className="rhero-img sq" /></div>
        <div className="rbig name"><Link to={`/album/${d.topTracks[0].albumId}`}>{d.topTracks[0].title}</Link></div>
        <p>{d.topTracks[0].artist} · {d.topTracks[0].n} {L('mal gehört', 'plays')}</p></>) });
    if (d.topTracks.length > 1) s.push({ k: 'songs', hue: 20, node: (a) => (
      <><small>{L('Deine Top-Songs', 'Your top songs')}</small><h2>{L('Diese Songs liefen auf Dauerschleife', 'These ran on repeat')}</h2>
        <Rank active={a} items={d.topTracks.map((x) => ({ key: x.id, albumId: x.albumId, name: x.title, sub: x.artist, n: x.n }))} to={(x) => `/album/${x.albumId}`} /></>) });
    if (d.topAlbums.length) s.push({ k: 'albums', hue: 190, node: (a) => (
      <><small>{L('Deine Top-Alben', 'Your top albums')}</small>
        <Rank active={a} items={d.topAlbums.map((x) => ({ key: x.id, id: x.id, name: x.title, sub: x.artist, n: x.n }))} to={(x) => `/album/${x.id}`} /></>) });
    if (d.topGenres.length) s.push({ k: 'genre', hue: 140, node: (a) => (
      <><small>{L('Dein Sound', 'Your sound')}</small><div className="rbig name">{d.topGenres[0].name}</div>
        <div className="rchips">{d.topGenres.slice(1).map((g) => <span key={g.name}>{g.name}</span>)}</div>{a && null}</>) });
    s.push({ k: 'disc', hue: 170, node: (a) => (
      <><small>{L('Entdeckungen', 'Discoveries')}</small><div className="rbig"><Count to={d.newArtists} active={a} /></div><h2>{L('neue Künstler', 'new artists')}</h2>
        <p>{L(`Insgesamt hast du ${d.artists} verschiedene Künstler und ${d.tracks} Songs gehört.`, `In total you heard ${d.artists} different artists and ${d.tracks} songs.`)}</p></>) });
    s.push({ k: 'streak', hue: 25, node: (a) => (
      <><small>{L('Deine Serie', 'Your streak')}</small><div className="rbig"><Count to={d.streak} active={a} /></div><h2>{L('Tage am Stück Musik', 'days in a row')}</h2>
        <p>{d.streak >= 30 ? L('Wahnsinn, ein ganzer Monat ohne Pause.', 'Wow, a whole month without a break.') : d.streak >= 7 ? L('Eine ganze Woche und mehr.', 'A full week and more.') : L('Da ist noch Luft nach oben.', 'Room to grow.')}</p></>) });
    s.push({ k: 'time', hue: 225, node: () => (
      <><small>{L('Dein Typ', 'Your type')}</small><div className="rbig sm">{part}</div><h2>{L(`Am meisten um ${d.hour} Uhr`, `Mostly around ${d.hour}:00`)}</h2>
        <p>{d.activeDays} {L('Tage mit Musik', 'days with music')} · {L('längste Serie', 'longest streak')} {d.streak} {L('Tage', 'days')}</p></>) });
    s.push({ k: 'year', hue: 45, node: (a) => (
      <><small>{L('Dein Jahr', 'Your year')}</small><h2>{L(`Stärkster Tag: ${day}`, `Biggest day: ${day}`)} · {d.bestDay.plays} {L('Songs', 'songs')}</h2>
        <div className="rmonths">{d.perMonth.map((n, m) => <div key={m} title={`${months[m]}: ${n}`} className={m === d.bestMonth ? 'top' : ''} style={{ height: a ? `${Math.max(4, (n / max) * 100)}%` : '4%', transitionDelay: `${m * 40}ms` }}><span>{months[m].slice(0, 1)}</span></div>)}</div>
        <p>{L(`Dein Monat: ${months[d.bestMonth]}`, `Your month: ${months[d.bestMonth]}`)}{d.newArtists > 0 ? ` · ${d.newArtists} ${L('neue Künstler entdeckt', 'new artists discovered')}` : ''}</p></>) });
    s.push({ k: 'end', hue: 270, card: true, node: () => (
      <><SummaryCard d={d} user={user} year={year} L={L} />
        <div className="rchips"><button className="btn" onClick={() => nav('/library/playlists')}>{L('Zur Playlist', 'Open playlist')}</button><button className="btn" onClick={() => setI(0)}>{L('Nochmal', 'Replay')}</button><button className="btn" onClick={() => nav('/')}>{L('Schließen', 'Close')}</button></div></>) });
    return s;
  }, [d, lang]);

  const next = useCallback(() => setI((x) => Math.min(slides.length - 1, x + 1)), [slides.length]);
  const prev = useCallback(() => setI((x) => Math.max(0, x - 1)), []);
  const tick = useRef(0);
  useEffect(() => {
    if (!slides.length || paused || i >= slides.length - 1) return undefined;
    const id = setTimeout(next, SLIDE_MS);
    return () => clearTimeout(id);
  }, [i, paused, slides.length, next]);
  useEffect(() => {
    const k = (e) => { if (e.key === 'ArrowRight' || e.key === ' ') next(); else if (e.key === 'ArrowLeft') prev(); else if (e.key === 'Escape') nav('/'); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [next, prev, nav]);

  if (!d) return null;
  if (!d.available) return <div className="page"><h1>{L('Dein Jahresrückblick', 'Your year recap')}</h1><p className="muted">{L('Kommt am 30. November.', 'Arrives on 30 November.')}</p></div>;
  if (d.empty) return <div className="page"><h1>{year}</h1><p className="muted">{L('Dieses Jahr hast du noch nichts gehört.', 'You have not listened to anything this year.')}</p></div>;
  const cur = slides[i];
  return (
    <div className="story" style={{ '--h': cur.hue }}
      onPointerDown={() => setPaused(true)} onPointerUp={() => setPaused(false)} onPointerLeave={() => setPaused(false)}>
      <div className="story-bars">{slides.map((s, n) => <i key={s.k} className={n < i ? 'done' : n === i ? 'cur' : ''}><b style={n === i ? { animationDuration: `${SLIDE_MS}ms`, animationPlayState: paused ? 'paused' : 'running' } : undefined} /></i>)}</div>
      <div className="story-user"><Avatar user={user} size={30} /><b>{user?.name}</b></div>
      <button className="story-x" onClick={() => nav('/')} aria-label="Close">✕</button>
      <button className="story-mute" onClick={() => setMuted((m) => !m)} aria-label="Sound">{muted ? '🔇' : '🔊'}</button>
      <button className="story-tap l" onClick={prev} aria-label="Back" />
      <button className="story-tap r" onClick={next} aria-label="Next" />
      <div className="story-body" key={cur.k}>{cur.node(true)}</div>
      <span ref={tick} hidden />
    </div>
  );
}
