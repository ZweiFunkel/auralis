import { useEffect, useState } from 'react';
import { api } from './api.js';
import { useApp } from './store.js';
import { PlayHero, Skeleton, TrackRow } from './components.jsx';

// everything the user listened to lately, grouped by day, every row plays from that point
export function History() {
  const lang = useApp((s) => s.settings.lang);
  const de = lang === 'de';
  const [rows, setRows] = useState(null);
  useEffect(() => { api('/history').then(setRows).catch(() => setRows([])); }, []);
  if (!rows) return <div className="page"><Skeleton kind="rows" n={10} /></div>;

  const day = (ts) => {
    const d = new Date(ts); const t0 = new Date(); t0.setHours(0, 0, 0, 0);
    const diff = Math.round((t0 - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
    if (diff <= 0) return de ? 'Heute' : 'Today';
    if (diff === 1) return de ? 'Gestern' : 'Yesterday';
    return d.toLocaleDateString(de ? 'de-DE' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  };
  const groups = [];
  rows.forEach((r, idx) => {
    const k = day(r.played_at);
    if (!groups.length || groups[groups.length - 1].k !== k) groups.push({ k, items: [] });
    groups[groups.length - 1].items.push({ r, idx });
  });
  return (
    <div className="page">
      <h1>{de ? 'Zuletzt gehört' : 'Recently played'}</h1>
      {!rows.length && <p className="muted">{de ? 'Noch nichts gehört. Spiel einen Song ab, dann taucht er hier auf.' : 'Nothing played yet. Play a song and it shows up here.'}</p>}
      {rows.length > 0 && <PlayHero tracks={rows} />}
      {groups.map((g) => (
        <section key={g.k} className="hist-day">
          <h2>{g.k}</h2>
          <div className="rows">
            {g.items.map(({ r, idx }) => (
              <div key={`${r.id}-${r.played_at}`} className="hist-row">
                <TrackRow track={r} i={idx} list={rows} />
                <span className="hist-time">{new Date(r.played_at).toLocaleTimeString(de ? 'de-DE' : 'en-GB', { hour: '2-digit', minute: '2-digit' })}</span>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
