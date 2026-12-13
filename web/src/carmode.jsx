import { useBackClose } from './back.js';
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { api } from './api.js';
import { usePlayer, useToast } from './store.js';
import { Cover, Icon, LikeBtn } from './components.jsx';
import { Seek, useCoverColor } from './player.jsx';
import { nativePlugin } from './native.js';

// Car mode: a calm screen with huge buttons. Switched on by hand (Outputs panel) or when the phone says it is connected to something that looks like a car.
export const useCar = create(() => ({ on: false, device: '', ask: null }));

const phone = () => /Android|iPhone|iPod/i.test(navigator.userAgent);
const CAR_RE = /\b(car|auto|bmw|audi|vw|volkswagen|mercedes|benz|ford|opel|seat|skoda|škoda|cupra|toyota|lexus|honda|kia|hyundai|mazda|nissan|renault|peugeot|citroen|fiat|volvo|tesla|porsche|mini|carplay|android ?auto|uconnect|sync|infotainment|head ?unit|pioneer|kenwood|alpine|jvc|sony xav)\b/i;
const rememberKey = 'auralis.carDevices';
const remembered = () => { try { return JSON.parse(localStorage.getItem(rememberKey) || '{}'); } catch { return {}; } };
const remember = (label, v) => { try { localStorage.setItem(rememberKey, JSON.stringify({ ...remembered(), [label]: v })); } catch { /* private mode */ } };

const geoOn = () => { try { return localStorage.getItem('auralis.carGeo') === '1'; } catch { return false; } };
export const useCarGeo = create(() => ({ on: geoOn() }));
export const setCarGeo = (v) => { try { localStorage.setItem('auralis.carGeo', v ? '1' : '0'); } catch { /* private mode */ } useCarGeo.setState({ on: v }); };
export const setCarMode = (on) => useCar.setState({ on });

// What the browser tells us about the sound output. Many phones hide this (then the name stays empty and only the manual switch works).
async function readOutput() {
  try {
    const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
    const named = list.filter((d) => d.label && !/^(default|standard|communications|kommunikation)\b/i.test(d.label));
    const pick = named.find((d) => /bluetooth|bt|car|auto/i.test(d.label)) || named[0];
    return pick ? pick.label.replace(/^(default|standard)\s*-\s*/i, '') : '';
  } catch { return ''; }
}

export function CarWatcher() {
  useEffect(() => {
    let last = '';
    const native = nativePlugin();
    const check = async () => {
      let label, isCar = false;
      if (native) { try { const o = await native.getOutput(); label = o.name || (o.type === 'bluetooth' ? 'Bluetooth' : ''); isCar = !!o.car; } catch { label = ''; } }
      else label = await readOutput();
      if (label === last) return;
      last = label;
      useCar.setState({ device: label });
      if (!label || !phone() || useCar.getState().on) return;
      const known = remembered()[label];
      if (known === 'yes') { useCar.setState({ on: true }); return; }
      if (known === 'no') return;
      if (isCar) { useCar.setState({ on: true }); return; } // the phone itself says: this is a car
      if (CAR_RE.test(label) || /bluetooth/i.test(label)) useCar.setState({ ask: label });
    };
    check();
    const sub = native?.addListener('output', check);
    navigator.mediaDevices?.addEventListener?.('devicechange', check);
    const id = setInterval(check, 15000);
    return () => { navigator.mediaDevices?.removeEventListener?.('devicechange', check); clearInterval(id); sub?.then?.((h) => h.remove()); };
  }, []);
  // second signal, because most phones do not tell the browser where the sound goes: driving speed (needs the location, switched on in the panel)
  const geo = useCarGeo((s) => s.on);
  useEffect(() => {
    if (!geo || !phone() || !navigator.geolocation) return undefined;
    let fastSince = 0;
    const id = navigator.geolocation.watchPosition((p) => {
      const v = p.coords.speed;
      if (v != null && v > 7 && usePlayer.getState().playing) { fastSince = fastSince || Date.now(); if (Date.now() - fastSince > 20000 && !useCar.getState().on && !useCar.getState().ask && remembered()['Fahrt erkannt'] !== 'no') useCar.setState({ ask: 'Fahrt erkannt' }); } else fastSince = 0;
    }, () => {}, { enableHighAccuracy: false, maximumAge: 10000 });
    return () => navigator.geolocation.clearWatch(id);
  }, [geo]);
  const { ask } = useCar();
  if (!ask) return null;
  const answer = (v, keep) => { if (keep) remember(ask, v ? 'yes' : 'no'); useCar.setState({ ask: null, on: v }); };
  return (
    <div className="car-ask" role="dialog">
      <b>{ask === 'Fahrt erkannt' ? 'Du scheinst zu fahren' : `Verbunden mit „${ask}“`}</b>
      <span>Auto-Modus einschalten?</span>
      <div className="row-actions">
        <button className="btn primary" onClick={() => answer(true, false)}>Ja</button>
        <button className="btn" onClick={() => answer(true, true)}>Immer bei diesem Gerät</button>
        <button className="btn" onClick={() => answer(false, false)}>Nein</button>
        <button className="btn" onClick={() => answer(false, true)}>Nie bei diesem Gerät</button>
      </div>
    </div>
  );
}

// panel line: what the sound goes to + the switch
export function CarPanel() {
  const { device, on } = useCar();
  const geo = useCarGeo((s) => s.on);
  return (
    <div className="setting col">
      <span className="muted">{device ? `Du hörst über: ${device}` : 'Ausgabegerät: unbekannt (der Browser verrät es nicht)'}</span>
      <div className="row-actions"><button className={`btn ${on ? 'primary' : ''}`} onClick={() => setCarMode(!on)}>{on ? 'Auto-Modus beenden' : 'Auto-Modus einschalten'}</button></div>
      <label className="row-actions"><input type="checkbox" checked={geo} onChange={(e) => setCarGeo(e.target.checked)} /><span>Bei Fahrt vorschlagen (nutzt den Standort, nur solange Auralis offen ist)</span></label>
    </div>
  );
}

export function CarMode() {
  const { on, device } = useCar();
  const track = usePlayer((s) => s.queue[s.index]);
  const playing = usePlayer((s) => s.playing);
  const toast = useToast((s) => s.show);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState('play'); // play | queue | recent
  useBackClose(on, () => setCarMode(false));
  useBackClose(on && view !== 'play', () => setView('play'));
  const [dim, setDim] = useState(() => { try { return localStorage.getItem('auralis.carDim') === '1'; } catch { return false; } });
  const toggleDim = () => setDim((d) => { try { localStorage.setItem('auralis.carDim', d ? '0' : '1'); } catch { /* private mode */ } return !d; });
  const tint = useCoverColor(track?.album_id);
  const touch = useRef(null);
  const onTouchStart = (e) => { const t = e.touches[0]; touch.current = { x: t.clientX, y: t.clientY }; };
  const onTouchEnd = (e) => {
    const a = touch.current; touch.current = null;
    if (!a) return;
    const t = e.changedTouches[0], dx = t.clientX - a.x, dy = t.clientY - a.y;
    if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.5) return; // only clear sideways swipes
    if (dx < 0) usePlayer.getState().next(); else usePlayer.getState().prev();
  };

  useEffect(() => {
    if (!on) return undefined;
    let lock = null;
    const get = () => navigator.wakeLock?.request?.('screen').then((l) => { lock = l; }).catch(() => {});
    get();
    const vis = () => { if (!document.hidden) get(); };
    document.addEventListener('visibilitychange', vis);
    return () => { document.removeEventListener('visibilitychange', vis); lock?.release?.().catch(() => {}); };
  }, [on]);
  if (!on) return null;
  const p = usePlayer.getState();
  const playLikes = async () => {
    setBusy(true);
    try {
      const l = (await api('/likes')).filter((x) => x.id);
      if (!l.length) { toast('Keine Lieblingssongs'); setBusy(false); return; }
      for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
      p.playTracks(l, 0);
    } catch (e) { toast(e.message); }
    setBusy(false);
  };
  return (
    <div className={`car ${dim ? 'dim' : ''}`} role="dialog" aria-label="Auto-Modus" style={{ '--car': tint }} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <div className="car-top"><span className="muted">{device ? `Auto-Modus · ${device}` : 'Auto-Modus'}</span>
        <span className="car-top-btns"><button className={`car-exit ${dim ? 'on' : ''}`} onClick={toggleDim} aria-pressed={dim}>Nacht</button><button className="car-exit" onClick={() => setCarMode(false)}>Beenden</button></span>
      </div>
      {view !== 'play' && <CarList view={view} onClose={() => setView('play')} />}
      {track ? (
        <>
          <Cover albumId={track.album_id} size="min(40vh, 62vw)" className="car-cover" />
          <div className="car-meta">
            <div className="car-text"><div className="car-title">{track.title}</div><div className="car-artist">{track.artist}</div></div>
            <div className="car-like"><LikeBtn track={track} /></div>
          </div>
          <Seek className="car-seek" />
          <div className="car-ctrl">
            <button onClick={() => p.prev()} aria-label="zurück"><Icon n="prev" size={56} /></button>
            <button className="car-play" onClick={() => p.toggle()} aria-label={playing ? 'pause' : 'play'}><Icon n={playing ? 'pause' : 'play'} size={64} /></button>
            <button onClick={() => p.next()} aria-label="weiter"><Icon n="next" size={56} /></button>
          </div>
        </>
      ) : <div className="car-title">Nichts spielt gerade</div>}
      <div className="car-quick">
        <button className="car-wide" disabled={busy} onClick={playLikes}>Lieblinge mischen</button>
        <button className="car-wide" disabled={busy} onClick={() => p.startDj()}>DJ starten</button>
      </div>
      <div className="car-quick car-nav">
        <button className="car-wide" onClick={() => setView('queue')}>Warteschlange</button>
        <button className="car-wide" onClick={() => setView('recent')}>Zuletzt gehört</button>
      </div>
    </div>
  );
}

// big tap targets: what comes next, or what was played lately
function CarList({ view, onClose }) {
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const [recent, setRecent] = useState(null);
  useEffect(() => {
    if (view !== 'recent') return;
    api('/history').then((r) => {
      const seen = new Set();
      setRecent(r.filter((x) => x.id && !seen.has(x.id) && seen.add(x.id)).slice(0, 24));
    }).catch(() => setRecent([]));
  }, [view]);
  const p = usePlayer.getState();
  const items = view === 'queue' ? queue.slice(index, index + 40).map((t, k) => ({ t, k: index + k })) : (recent || []).map((t, k) => ({ t, k }));
  const pick = ({ t, k }) => { if (view === 'queue') p.jump(k); else p.playTracks(recent, k); onClose(); };
  return (
    <div className="car-list" role="dialog" aria-label={view === 'queue' ? 'Warteschlange' : 'Zuletzt gehört'}>
      <div className="car-list-top"><b>{view === 'queue' ? 'Als Nächstes' : 'Zuletzt gehört'}</b><button className="car-exit" onClick={onClose}>Zurück</button></div>
      <div className="car-list-rows">
        {view === 'recent' && !recent && <div className="muted">…</div>}
        {items.length === 0 && (view === 'queue' || recent) && <div className="muted">Nichts da.</div>}
        {items.map((it) => (
          <button key={`${it.t.id}-${it.k}`} className={`car-row ${view === 'queue' && it.k === index ? 'now' : ''}`} onClick={() => pick(it)}>
            <Cover albumId={it.t.album_id} size={64} />
            <span><b>{it.t.title}</b><small>{it.t.artist}</small></span>
          </button>
        ))}
      </div>
    </div>
  );
}
