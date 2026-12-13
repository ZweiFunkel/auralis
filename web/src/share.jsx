import { useBackClose } from './back.js';
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { api } from './api.js';
import { useApp, useToast } from './store.js';
import { Icon } from './components.jsx';

export const useShare = create((set) => ({ target: null, open: (kind, id) => set({ target: { kind, id } }), close: () => set({ target: null }) }));

// Share: copies a link to a public streaming service (Spotify, Tidal, ...). It never links to Auralis itself.
export function ShareHost() {
  const { target, close } = useShare();
  useBackClose(!!target, close);
  const lang = useApp((s) => s.settings.lang);
  const toast = useToast((s) => s.show);
  const L = (de, en) => (lang === 'de' ? de : en);
  const [d, setD] = useState(null);
  useEffect(() => {
    setD(null);
    if (target) api(`/share/${target.kind}/${target.id}`).then(setD).catch((e) => { toast(e.message); close(); });
  }, [target?.kind, target?.id]);
  if (!target) return null;
  const copy = async (url, name) => {
    try { await navigator.clipboard.writeText(url); toast(L(`${name}: kopiert`, `${name}: copied`)); } catch { prompt(L('Link kopieren:', 'Copy link:'), url); }
  };
  const rows = d ? [['Spotify', d.spotify], ['Tidal', d.tidal], ['YouTube Music', d.youtube], ['Apple Music', d.apple], ['Deezer', d.deezer], ...(d.songlink ? [[L('Alle Plattformen (song.link)', 'All platforms (song.link)'), d.songlink]] : [])] : [];
  return (
    <div className="modal-back" onClick={close}>
      <div className="modal" role="dialog" aria-label="share" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head"><h2>{L('Teilen', 'Share')}</h2><button className="icon-btn" onClick={close} aria-label="close"><Icon n="close" size={20} /></button></div>
        {!d ? <p className="muted">…</p> : (
          <>
            <b>{d.text}</b>
            <p className="muted">{d.exact ? L('Genauer Link zu Spotify – kein Zugriff auf Auralis.', 'Link to the song on public services – no access to Auralis.') : d.precise ? L('Spotify öffnet genau diesen Song (Suche per ISRC). Kein Zugriff auf Auralis.', 'Spotify opens exactly this song (ISRC search). No access to Auralis.') : L('Die meisten Links öffnen die Suche beim jeweiligen Dienst (für genaue Spotify-Links fehlt das Client Secret in den Admin-Einstellungen). Kein Zugriff auf Auralis.', 'No exact match found: these links open the search on each service.')}</p>
            <div className="share-list">
              {rows.map(([name, url]) => (
                <div key={name} className="share-row">
                  <button className="chip on" onClick={() => copy(url, name)}>{L('Kopieren', 'Copy')}</button>
                  <a href={url} target="_blank" rel="noopener noreferrer">{name}</a>
                </div>
              ))}
              {target.kind === 'track' && <div className="share-row"><button className="chip on" onClick={async () => {
                try { const r = await api('/share/sample', { method: 'POST', body: { trackId: target.id } }); await copy(r.url, L('Hörprobe', 'Sample')); } catch (e) { toast(e.message); }
              }}>{L('Kopieren', 'Copy')}</button><span>{L('Hörprobe (30 s) – in Discord & Co. abspielbar, ohne Zugang zu Auralis', 'Sample (30 s) – plays in Discord & co., no access to Auralis')}</span></div>}
              <div className="share-row"><button className="chip" onClick={() => copy(d.text, 'Text')}>{L('Kopieren', 'Copy')}</button><span>{L('Nur Name (Text)', 'Name only (text)')}</span></div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export const ShareBtn = ({ kind, id, label }) => (
  <button className="chip" onClick={() => useShare.getState().open(kind, id)}>{label}</button>
);
