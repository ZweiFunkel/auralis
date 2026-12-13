// Podcasts and audiobooks, looking and playing like the rest of Auralis: covers, rows, and the normal player.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Cover, Icon } from './components.jsx';
import { api } from './api.js';
import { useListened, usePlayer, useToast } from './store.js';

const long = (s) => (s ? (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`) : '');
const day = (t) => (t ? new Date(t).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

// episode rows, like songs: tap plays, the rest of the list follows in the queue, the place is kept
function Episodes({ list, showFeed = false }) {
  const current = usePlayer((s) => s.queue[s.index]?.podcast);
  const playing = usePlayer((s) => s.playing);
  const play = (i) => {
    if (list[i].id === current) usePlayer.getState().toggle();
    else usePlayer.getState().playEpisodes(list, i);
  };
  return (
    <div className="rows">
      {list.map((e, i) => {
        const active = current === e.id;
        const part = !e.done && e.position > 30 && e.duration ? Math.min(1, e.position / e.duration) : 0;
        return (
          <button key={e.id} className={`ep-row ${active ? 'active' : ''}`} onClick={() => play(i)}>
            <span className="ep-art"><Cover albumId={e.image || null} size={48} /><i><Icon n={active && playing ? 'pause' : 'play'} size={18} /></i></span>
            <span className="ep-text">
              <b>{e.title}</b>
              <small>{[showFeed && e.feed, day(e.published), e.done ? 'gehört ✓' : part ? `noch ${long(e.duration - e.position)}` : ''].filter(Boolean).join(' · ')}</small>
              {part > 0 && <span className="ep-bar"><u style={{ width: `${part * 100}%` }} /></span>}
            </span>
            <span className="row-dur">{long(e.duration)}</span>
          </button>
        );
      })}
    </div>
  );
}

function Tile({ image, title, sub, onClick, children }) {
  return (
    <div className="card pod-card">
      <button className="pod-open" onClick={onClick} aria-label={title}>
        <Cover albumId={image || null} size="100%" className="card-cover" />
        <div className="card-title">{title}</div>
        <div className="card-sub">{sub}</div>
      </button>
      {children}
    </div>
  );
}

function Show({ feed, onBack }) {
  const toast = useToast((s) => s.show);
  const listened = useListened((s) => s.n);
  const [data, setData] = useState(null);
  const load = (offset = 0) => api(`/podcasts/${feed.id}/episodes?offset=${offset}`)
    .then((r) => setData((d) => ({ episodes: offset ? [...d.episodes, ...r.episodes] : r.episodes, more: r.more }))).catch((e) => toast(e.message));
  useEffect(() => { load(); }, [feed.id, listened]);
  // where "play" goes: the episode that was broken off, otherwise the newest one
  const next = data && Math.max(0, data.episodes.findIndex((e) => !e.done && e.position > 30));
  return (
    <>
      <div className="head">
        <Cover albumId={feed.image || null} size={220} className="head-cover" />
        <div className="head-text">
          <span className="eyebrow">Podcast</span>
          <h1>{feed.title}</h1>
          <div className="muted">{feed.author}</div>
        </div>
      </div>
      <div className="chips">
        {data?.episodes.length > 0 && <button className="play-big lg" onClick={() => usePlayer.getState().playEpisodes(data.episodes, next)} aria-label="abspielen"><Icon n="play" size={30} /></button>}
        <button className="chip" onClick={onBack}>Zurück</button>
        <button className="chip" onClick={async () => { try { await api(`/podcasts/${feed.id}`, { method: 'DELETE' }); onBack(); } catch (e) { toast(e.message); } }}>Abo beenden</button>
      </div>
      {!data ? <span className="muted">Lädt …</span> : <Episodes list={data.episodes} />}
      {data?.more && <button className="btn" onClick={() => load(data.episodes.length)}>Mehr Folgen</button>}
    </>
  );
}

function Podcasts() {
  const toast = useToast((s) => s.show);
  const listened = useListened((s) => s.n);
  const [data, setData] = useState({ feeds: [], latest: [] });
  const [q, setQ] = useState('');
  const [results, setResults] = useState(null);
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState('');
  const [top, setTop] = useState([]);
  const [all, setAll] = useState(false);
  const load = () => api('/podcasts').then(setData).catch(() => {});
  const loadTop = () => api('/podcasts/top').then((r) => setTop(r.results)).catch(() => {});
  useEffect(() => { load(); }, [listened]);
  useEffect(() => { loadTop(); }, []);
  const step = async (what, fn) => { setBusy(what); try { await fn(); } catch (e) { toast(e.message); } setBusy(''); };
  const isUrl = /^https?:\/\//i.test(q.trim());
  const subscribe = (url) => step(url, async () => { await api('/podcasts/subscribe', { method: 'POST', body: { url } }); setResults(null); setQ(''); toast('Abonniert.'); await load(); await loadTop(); });
  const submit = (ev) => {
    ev.preventDefault();
    if (isUrl) subscribe(q.trim());
    else if (q.trim().length >= 2) step('search', async () => setResults((await api(`/podcasts/search?q=${encodeURIComponent(q.trim())}`)).results));
  };
  const offer = (r) => (
    <Tile key={r.url} image={r.image} title={r.title} sub={r.author} onClick={() => subscribe(r.url)}>
      <button className="chip" disabled={!!busy} onClick={() => subscribe(r.url)}>{busy === r.url ? '…' : 'Abonnieren'}</button>
    </Tile>
  );

  if (open) return <Show feed={open} onBack={() => { setOpen(null); load(); loadTop(); }} />;
  return (
    <>
      <form className="row-actions pod-search" onSubmit={submit}>
        <input className="input" style={{ flex: 1 }} value={q} placeholder="Podcast suchen oder RSS-Adresse einfügen" onChange={(e) => setQ(e.target.value)} />
        <button className="btn primary" disabled={q.trim().length < 2 || !!busy}>{busy === 'search' ? '…' : isUrl ? 'Abonnieren' : 'Suchen'}</button>
      </form>
      {results && (
        <section>
          <h2>Gefunden</h2>
          {!results.length && <span className="muted">Nichts gefunden.</span>}
          <div className="grid">{results.map(offer)}</div>
        </section>
      )}
      {data.feeds.length > 0 && (
        <section>
          <h2>Deine Podcasts</h2>
          <div className="grid">{data.feeds.map((f) => <Tile key={f.id} image={f.image} title={f.title} sub={f.error ? 'Feed gerade nicht lesbar' : day(f.latest)} onClick={() => setOpen(f)} />)}</div>
        </section>
      )}
      {data.latest.length > 0 && (
        <section>
          <h2>Neue Folgen</h2>
          <Episodes list={data.latest} showFeed />
        </section>
      )}
      {top.length > 0 && (
        <section>
          <h2>Beliebt in Deutschland</h2>
          <div className="grid">{top.slice(0, all ? 50 : 12).map(offer)}</div>
          {!all && top.length > 12 && <button className="btn" onClick={() => setAll(true)}>Alle {top.length} zeigen</button>}
        </section>
      )}
    </>
  );
}

function Books() {
  const toast = useToast((s) => s.show);
  const playing = usePlayer((s) => s.playing);
  const [books, setBooks] = useState(null);
  const [q, setQ] = useState('');
  useEffect(() => { api('/hoerbuecher').then((d) => setBooks(d.books)).catch((e) => toast(e.message)); }, [playing]);
  if (!books) return <span className="muted">Lädt …</span>;
  const play = async (b) => {
    try {
      const [album, s] = await Promise.all([api(`/albums/${b.id}`), api(`/albums/${b.id}/spoken`)]);
      await usePlayer.getState().resumeAlbum(album.tracks, s.resume?.trackId ?? album.tracks[0]?.id, s.resume?.position || 0);
    } catch (e) { toast(e.message); }
  };
  const shown = books.filter((b) => !q || `${b.title} ${b.artist}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      {!books.length && <span className="muted">Noch nichts erkannt. Öffne ein Album und tippe unten auf „Das ist ein Hörbuch“.</span>}
      {books.length > 0 && <input className="input" value={q} placeholder="Hörbuch oder Hörspiel suchen" onChange={(e) => setQ(e.target.value)} />}
      <div className="grid">
        {shown.map((b) => (
          <div key={b.id} className="card pod-card">
            <Link className="pod-open" to={`/album/${b.id}`}>
              <Cover albumId={b.has_cover ? b.id : null} size="100%" className="card-cover" />
              <div className="card-title">{b.title}</div>
              <div className="card-sub">{[b.artist, b.done ? 'gehört ✓' : b.position > 30 ? `noch ${long(b.duration - b.position)}` : long(b.duration)].filter(Boolean).join(' · ')}</div>
            </Link>
            <button className="chip" onClick={() => play(b)}>{!b.done && b.position > 10 ? 'Weiter' : 'Abspielen'}</button>
          </div>
        ))}
      </div>
    </>
  );
}

export default function PodcastsPage() {
  const [tab, setTab] = useState(() => localStorage.getItem('auralis.spoken.tab') || 'podcasts');
  const pick = (t) => { setTab(t); localStorage.setItem('auralis.spoken.tab', t); };
  return (
    <div className="page">
      <h1>Podcasts &amp; Hörbücher</h1>
      <div className="chips">
        <button className={`chip${tab === 'podcasts' ? ' on' : ''}`} onClick={() => pick('podcasts')}>Podcasts</button>
        <button className={`chip${tab === 'books' ? ' on' : ''}`} onClick={() => pick('books')}>Hörbücher</button>
      </div>
      {tab === 'podcasts' ? <Podcasts /> : <Books />}
    </div>
  );
}
