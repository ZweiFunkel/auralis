import { useEffect } from 'react';
import { useApp, useT } from './store.js';
import { Icon } from './components.jsx';

// Newest first. Add a new entry at the top for every release; the id marks it as "unseen" for everybody until they open this page.
export const NEWS = [
  {
    id: 'public-9', date: '2026-12-14',
    de: { title: 'Lautstärke am Handy', items: [
      'Im großen Player öffnet das Lautsprecher-Zeichen einen senkrechten Balken: unten leise, oben laut. Darunter der Stumm-Knopf.',
    ] },
    en: { title: 'Volume on the phone', items: [
      'In the full player, the speaker button opens an upright bar: quiet at the bottom, loud at the top. The mute button sits below.',
    ] },
  },
  {
    id: 'public-8', date: '2026-12-14',
    de: { title: 'Video groß', items: [
      'Läuft ein Video, macht „Größer“ es bildschirmfüllend. Zurück mit dem X.',
    ] },
    en: { title: 'Big video', items: [
      'While a video runs, “Bigger” fills the screen with it. The X brings you back.',
    ] },
  },
  {
    id: 'public-7', date: '2026-12-14',
    de: { title: 'Handy quer', items: [
      'Quer gehalten passt der große Player jetzt auf den Bildschirm: Cover und Titel nebeneinander, alle Knöpfe erreichbar.',
      'Die Seitenleiste wird dabei schmal, damit mehr Platz bleibt.',
    ] },
    en: { title: 'Phone sideways', items: [
      'Held sideways, the full player now fits the screen: cover and title side by side, every button within reach.',
      'The side bar turns narrow, leaving more room.',
    ] },
  },
  {
    id: 'public-6', date: '2026-12-14',
    de: { title: 'Seiten sofort da', items: [
      'Seiten zeigen sofort den letzten Stand und frischen ihn im Hintergrund auf, auch nach einem Neustart der App.',
    ] },
    en: { title: 'Pages right away', items: [
      'Pages show their last state at once and refresh it in the background, also after restarting the app.',
    ] },
  },
  {
    id: 'public-5', date: '2026-12-14',
    de: { title: 'Songtext ausblenden', items: [
      'Im großen Player blendet „Songtext“ den Text auch am PC aus. Was beim Öffnen gilt, stellst du unter Einstellungen, „Wiedergabe“ ein.',
    ] },
    en: { title: 'Hide lyrics', items: [
      'In the full player, “Lyrics” now hides them on PC too. Choose what applies on opening under Settings, “Playback”.',
    ] },
  },
  {
    id: 'public-4', date: '2026-12-14',
    de: { title: 'Drei Punkte beim Player', items: [
      'Der laufende Song hat jetzt in der unteren Leiste und im großen Player ein Menü: zum Album, zum Künstler, Playlist und mehr.',
      'Behoben: In niedrigen Fenstern waren die unteren Knöpfe des großen Players nicht erreichbar.',
    ] },
    en: { title: 'Menu in the player', items: [
      'The playing song now has a menu in the bottom bar and the full player: go to album, artist, add to playlist and more.',
      'Fixed: in low windows the lower buttons of the full player could not be reached.',
    ] },
  },
  {
    id: 'public-3', date: '2026-12-14',
    de: { title: 'Wischen & Bewegung', items: [
      'Am Handy: Song nach rechts wischen legt ihn in die Warteschlange, die untere Leiste wechselt per Wisch den Song oder öffnet den großen Player, Menüs lassen sich wegwischen.',
      'Neue Animationen, abschaltbar unter Einstellungen, „Animationen“.',
      'Am PC: Ein Klick auf eine freie Stelle der unteren Leiste öffnet die große Ansicht.',
      'Android-App: Ausgabegeräte sehen und wechseln. Kurze Verbindungsabbrüche lassen Geräte nicht mehr verschwinden.',
      'Behoben: Den Song, der auf einem anderen Gerät läuft, kannst du mit dem Herz merken.',
    ] },
    en: { title: 'Swiping & motion', items: [
      'On phones: swipe a song right to queue it, swipe the bottom bar to change song or open the full player, swipe menus away.',
      'New animations, switch them off under Settings, “Animations”.',
      'On PC: a click on an empty spot of the bottom bar opens the big view.',
      'Android app: see and switch output devices. Short connection drops no longer make devices disappear.',
      'Fixed: you can like the song that plays on another device.',
    ] },
  },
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
