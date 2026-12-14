import { useEffect } from 'react';
import { useApp, useT } from './store.js';
import { Icon } from './components.jsx';

// Newest first. Add a new entry at the top for every release; the id marks it as "unseen" for everybody until they open this page.
export const NEWS = [
  {
    id: 'public-2', date: '2026-12-14',
    de: { title: 'Alben speichern', items: ['Knopf „Speichern“ auf der Albumseite, zu finden unter Bibliothek, Alben.'] },
    en: { title: 'Save albums', items: ['The “Save” button on an album page, found under Library, Albums.'] },
  },
  {
    id: 'public-1', date: '2026-12-13',
    de: { title: 'Willkommen bei Auralis', items: ['Dein eigener Musikserver. Lade Musik hoch oder lege sie in den Musikordner, sie erscheint von selbst.'] },
    en: { title: 'Welcome to Auralis', items: ['Your own music server. Upload music or drop it into the music folder, it shows up by itself.'] },
  },
];

const SEEN_KEY = 'auralis.newsSeen';
export const latestNewsId = NEWS[0].id;
export const newsSeen = () => { try { return localStorage.getItem(SEEN_KEY); } catch { return null; } };

export function News() {
  const t = useT();
  const lang = useApp((s) => s.settings.lang);
  useEffect(() => {
    try { localStorage.setItem(SEEN_KEY, latestNewsId); } catch { /* ignore */ }
    useApp.setState({ newsUnseen: false });
  }, []);
  return (
    <div className="page">
      <h1>{t('whatsNew')}</h1>
      <div className="news">
        {NEWS.map((n) => {
          const c = n[lang] || n.en;
          return (
            <article key={n.id} className="news-item">
              <div className="news-date">{new Date(n.date).toLocaleDateString(lang, { day: 'numeric', month: 'long', year: 'numeric' })}</div>
              <h2>{c.title}</h2>
              <ul>{c.items.map((i) => <li key={i}><Icon n="check" size={16} /><span>{i}</span></li>)}</ul>
            </article>
          );
        })}
      </div>
    </div>
  );
}
