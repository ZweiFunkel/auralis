import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from './api.js';
import { useApp, usePlayer } from './store.js';
import { ArtistPic, Cover, Icon } from './components.jsx';
import { openProfile } from './profile.jsx';

// Ctrl/Cmd+K: jump anywhere, search the library, flip common switches, without touching the mouse
export function Palette() {
  const nav = useNavigate();
  const lang = useApp((s) => s.settings.lang);
  const setSetting = useApp((s) => s.setSetting);
  const L = (de, en) => (lang === 'de' ? de : en);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [res, setRes] = useState(null);
  const inp = useRef(null);

  useEffect(() => {
    const h = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o); setQ(''); setSel(0); }
      else if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  useEffect(() => { if (open) setTimeout(() => inp.current?.focus(), 30); }, [open]);
  useEffect(() => {
    if (!open || q.trim().length < 2) { setRes(null); return undefined; }
    const id = setTimeout(() => api(`/search?q=${encodeURIComponent(q)}`).then(setRes).catch(() => {}), 180);
    return () => clearTimeout(id);
  }, [q, open]);

  const go = (to) => () => nav(to);
  const base = useMemo(() => [
    { g: L('Gehe zu', 'Go to'), t: L('Start', 'Home'), i: 'home', run: go('/') },
    { g: L('Gehe zu', 'Go to'), t: L('Suche', 'Search'), i: 'search', run: go('/search') },
    { g: L('Gehe zu', 'Go to'), t: L('Meine Musik', 'My music'), i: 'heart', run: go('/library/liked') },
    { g: L('Gehe zu', 'Go to'), t: L('Playlists', 'Playlists'), i: 'library', run: go('/library/playlists') },
    { g: L('Gehe zu', 'Go to'), t: L('Alben', 'Albums'), i: 'library', run: go('/library/albums') },
    { g: L('Gehe zu', 'Go to'), t: L('Künstler', 'Artists'), i: 'user', run: go('/library/artists') },
    { g: L('Gehe zu', 'Go to'), t: L('Downloads', 'Downloads'), i: 'down', run: go('/library/downloads') },
    { g: L('Gehe zu', 'Go to'), t: 'Genres', i: 'wave', run: go('/genres') },
    { g: L('Gehe zu', 'Go to'), t: L('Neu in Auralis', "What's new"), i: 'sparkle', run: go('/news') },
    { g: L('Gehe zu', 'Go to'), t: L('Benachrichtigungen', 'Notifications'), i: 'bell', run: go('/notifications') },
    { g: L('Gehe zu', 'Go to'), t: L('Mein Jahresrückblick', 'My year recap'), i: 'sparkle', run: go('/recap') },
    { g: L('Gehe zu', 'Go to'), t: L('Meine Statistik', 'My stats'), i: 'wave', run: go('/me') },
    { g: L('Gehe zu', 'Go to'), t: L('Import', 'Import'), i: 'down', run: go('/import') },
    { g: L('Gehe zu', 'Go to'), t: L('Podcasts & Hörbücher', 'Podcasts & audiobooks'), i: 'wave', run: go('/podcasts') },
    { g: L('Gehe zu', 'Go to'), t: L('Ideen & Fehler melden', 'Ideas & bug reports'), i: 'sparkle', run: () => nav(`/feedback?from=${encodeURIComponent(location.pathname)}`) },
    { g: L('Aktionen', 'Actions'), t: L('DJ starten', 'Start DJ'), i: 'wave', run: () => usePlayer.getState().startDj() },
    { g: L('Gehe zu', 'Go to'), t: L('Zuletzt gehört', 'Recently played'), i: 'sleep', run: () => nav('/history') },
    { g: L('Gehe zu', 'Go to'), t: L('Einstellungen', 'Settings'), i: 'settings', run: go('/settings') },
    { g: L('Aktion', 'Action'), t: L('Zufallswiedergabe umschalten', 'Toggle shuffle'), i: 'shuffle', run: () => usePlayer.getState().toggleShuffle?.() },
    { g: L('Aktion', 'Action'), t: L('Schlaf-Timer 30 Minuten', 'Sleep timer 30 minutes'), i: 'sleep', run: () => usePlayer.getState().setSleep?.(30) },
    { g: L('Aktion', 'Action'), t: L('Profil bearbeiten / Profilbild ändern', 'Edit profile / change picture'), i: 'user', run: openProfile },
    { g: L('Aussehen', 'Look'), t: L('Design: Dunkel', 'Theme: Dark'), i: 'settings', run: () => setSetting('theme', 'dark') },
    { g: L('Aussehen', 'Look'), t: L('Design: Hell', 'Theme: Light'), i: 'settings', run: () => setSetting('theme', 'light') },
    { g: L('Aussehen', 'Look'), t: L('Design: AMOLED schwarz', 'Theme: AMOLED black'), i: 'settings', run: () => setSetting('theme', 'amoled') },
    { g: L('Aussehen', 'Look'), t: L('Sprache: Deutsch / English wechseln', 'Language: switch Deutsch / English'), i: 'settings', run: () => setSetting('lang', lang === 'de' ? 'en' : 'de') },
  ], [lang]);

  const norm = (x) => String(x).toLowerCase();
  const items = useMemo(() => {
    const out = [];
    const w = norm(q).trim();
    if (res) {
      (res.tracks || []).slice(0, 5).forEach((t) => out.push({ g: L('Songs', 'Songs'), t: t.title, sub: t.artist, cover: t.album_id, run: () => usePlayer.getState().playTracks(res.tracks, res.tracks.indexOf(t)) }));
      (res.albums || []).slice(0, 4).forEach((a) => out.push({ g: L('Alben', 'Albums'), t: a.title, sub: a.artist, cover: a.has_cover ? a.id : null, run: go(`/album/${a.id}`) }));
      (res.artists || []).slice(0, 3).forEach((a) => out.push({ g: L('Künstler', 'Artists'), t: a.name, i: 'user', artist: a, run: go(`/artist/${a.id}`) }));
    }
    const rest = w ? base.filter((b) => norm(b.t).includes(w)) : base;
    return [...out, ...rest];
  }, [q, res, base]);

  useEffect(() => { setSel(0); }, [q]);
  useEffect(() => { document.querySelector('.pal-row.on')?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  if (!open) return null;
  const run = (it) => { setOpen(false); it?.run(); };
  const key = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); run(items[sel]); }
  };
  let last = '';
  return (
    <div className="pal-back" onMouseDown={() => setOpen(false)}>
      <div className="pal" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Command palette">
        <input ref={inp} className="pal-in" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={key} placeholder={L('Suchen oder Befehl eingeben …', 'Search or type a command …')} />
        <div className="pal-list">
          {items.map((it, n) => {
            const head = it.g !== last; last = it.g;
            return (
              <div key={n}>
                {head && <div className="pal-g">{it.g}</div>}
                <button className={`pal-row ${n === sel ? 'on' : ''}`} onMouseMove={() => setSel(n)} onClick={() => run(it)}>
                  {it.artist ? <ArtistPic id={it.artist.id} hasImage={it.artist.has_image} albumId={it.artist.cover_album} size={32} /> : it.cover ? <Cover albumId={it.cover} size={32} /> : <span className="pal-ico"><Icon n={it.i || 'wave'} size={18} /></span>}
                  <span className="pal-t">{it.t}{it.sub && <small>{it.sub}</small>}</span>
                </button>
              </div>
            );
          })}
          {!items.length && <p className="muted" style={{ padding: 16 }}>{L('Nichts gefunden', 'Nothing found')}</p>}
        </div>
        <div className="pal-foot"><span>↑↓ {L('wählen', 'select')}</span><span>↵ {L('öffnen', 'open')}</span><span>Esc {L('schließen', 'close')}</span></div>
      </div>
    </div>
  );
}

// "?" shows the keyboard shortcuts, "/" jumps into the search field
export function ShortcutHelp() {
  const lang = useApp((s) => s.settings.lang);
  const L = (de, en) => (lang === 'de' ? de : en);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const h = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '?') { e.preventDefault(); setOpen((o) => !o); }
      else if (e.key === '/') { const i = document.querySelector('.searchbar input'); if (i) { e.preventDefault(); i.focus(); } }
      else if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  if (!open) return null;
  const rows = [
    ['Strg + K', L('Schnellsuche und Befehle', 'Quick search and commands')],
    ['/', L('Suche öffnen', 'Focus search')],
    ['Leertaste', L('Abspielen / Pause', 'Play / pause')],
    ['← →', L('5 Sekunden zurück / vor', 'Back / forward 5 seconds')],
    ['Umschalt + ← →', L('Vorheriger / nächster Song', 'Previous / next song')],
    ['?', L('Diese Hilfe', 'This help')],
  ];
  return (
    <div className="pal-back" onMouseDown={() => setOpen(false)}>
      <div className="pal keys" onMouseDown={(e) => e.stopPropagation()} role="dialog">
        <h2>{L('Tastenkürzel', 'Keyboard shortcuts')}</h2>
        {rows.map(([k, d]) => <div key={k} className="key-row"><kbd>{k}</kbd><span>{d}</span></div>)}
      </div>
    </div>
  );
}
