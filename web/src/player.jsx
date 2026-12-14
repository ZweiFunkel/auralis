import { useSwipe } from './gestures.js';
import { useBackClose } from './back.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { nativePlugin } from './native.js';
import { Link, useLocation } from 'react-router-dom';
import { create } from 'zustand';
import { api, coverUrl, fmtTime, videoUrl } from './api.js';
import { useShare } from './share.jsx';
import { useApp, usePlayer, useT, getEngine, useToast, videoInfo, useVideoSrc, reloadHere, L, podRate, cyclePodRate } from './store.js';
import { Cover, Icon, LikeBtn, QualityBadge, genreOf, ReleaseInfo, TrackMenu } from './components.jsx';
import { createPortal } from 'react-dom';
import { ConnectDevices, TargetLabel, JamLabel } from './connectui.jsx';
import { JamPanel } from './jamui.jsx';
import { CarPanel, setCarMode, useCar } from './carmode.jsx';
import { useConnect, sendCmd } from './connect.js';

const panelPref = () => { try { return localStorage.getItem('auralis_panel') !== '0'; } catch { return true; } };
export const useUI = create((set) => ({ npOpen: false, queueOpen: false, outOpen: false, panelOpen: panelPref(), setUI: (p) => set(p) }));
export const togglePanel = () => { const v = !useUI.getState().panelOpen; useUI.setState({ panelOpen: v }); try { localStorage.setItem('auralis_panel', v ? '1' : '0'); } catch { /* private mode */ } };

export function Seek({ className = '' }) {
  const pos = usePlayer((s) => s.pos);
  const dur = usePlayer((s) => s.dur);
  const seek = usePlayer((s) => s.seek);
  const [drag, setDrag] = useState(null);
  const v = drag ?? pos;
  const pct = dur ? Math.min(100, (v / dur) * 100) : 0;
  return (
    <div className={`seek ${className}`}>
      <span>{fmtTime(v)}</span>
      <input type="range" min="0" max={dur || 1} step="0.1" value={v} style={{ '--pct': `${pct}%` }}
        onChange={(e) => setDrag(+e.target.value)} onPointerUp={() => { if (drag !== null) { seek(drag); setDrag(null); } }}
        onKeyUp={() => { if (drag !== null) { seek(drag); setDrag(null); } }} aria-label="seek" />
      <span>{fmtTime(dur)}</span>
    </div>
  );
}

function Controls({ big = false }) {
  const { playing, shuffle, repeat, toggle, next, prev, toggleShuffle, cycleRepeat } = usePlayer();
  const t = useT();
  const podcast = usePlayer((s) => !!s.queue[s.index]?.podcast);
  const [rate, setRate] = useState(podRate);
  const skip = (s) => usePlayer.getState().seek(usePlayer.getState().pos + s);
  if (podcast) { // spoken word: jump back and forth and pick the speed instead of shuffle and repeat
    return (
      <div className={`controls ${big ? 'big' : ''}`}>
        <button className="icon-btn pod-btn" onClick={() => setRate(cyclePodRate())} aria-label="Tempo">{rate}×</button>
        <button className="icon-btn pod-btn" onClick={() => skip(-15)} aria-label="15 Sekunden zurück">−15</button>
        <button className="play-big" onClick={() => toggle()} aria-label={playing ? 'pause' : 'play'}><Icon n={playing ? 'pause' : 'play'} size={big ? 30 : 22} /></button>
        <button className="icon-btn pod-btn" onClick={() => skip(30)} aria-label="30 Sekunden vor">+30</button>
        <button className="icon-btn" onClick={() => next()} aria-label="next"><Icon n="next" size={big ? 30 : 24} /></button>
      </div>
    );
  }
  return (
    <div className={`controls ${big ? 'big' : ''}`}>
      <button className={`icon-btn ${shuffle ? 'on' : ''}`} onClick={toggleShuffle} aria-label={t('shuffle')} aria-pressed={shuffle}><Icon n="shuffle" size={20} /></button>
      <button className="icon-btn" onClick={prev} aria-label="previous"><Icon n="prev" size={big ? 30 : 24} /></button>
      <button className="play-big" onClick={() => toggle()} aria-label={playing ? 'pause' : 'play'}><Icon n={playing ? 'pause' : 'play'} size={big ? 30 : 22} /></button>
      <button className="icon-btn" onClick={() => next()} aria-label="next"><Icon n="next" size={big ? 30 : 24} /></button>
      <button className={`icon-btn ${repeat !== 'off' ? 'on' : ''}`} onClick={cycleRepeat} aria-label={t('repeat')}>
        <Icon n="repeat" size={20} />{repeat === 'one' && <b className="badge">1</b>}
      </button>
    </div>
  );
}

let beforeMute = 0.9; // "sound on" brings back the level from before
function useVolume() {
  const target = useConnect((s) => s.target);
  const rvol = useConnect((s) => s.devices.find((d) => d.id === s.target)?.volume);
  const localVol = useApp((s) => s.settings.volume);
  const setLocal = useApp((s) => s.setSetting);
  const [drag, setDrag] = useState(null); // slider position while the finger / mouse is down (remote values arrive late)
  const timer = useRef(null);
  const shown = drag ?? (target ? (rvol ?? 0.5) : localVol);
  const set = (v) => {
    if (!target) { setLocal('volume', v); return; }
    setDrag(v); clearTimeout(timer.current);
    // one command per pause instead of one per slider step (an Echo takes each as a spoken command)
    timer.current = setTimeout(() => { sendCmd(target, 'volume', { volume: v }).catch(() => {}); setTimeout(() => setDrag(null), 1500); }, target.startsWith('echo:') ? 500 : 80);
  };
  useEffect(() => { setDrag(null); }, [target]);
  const mute = () => { if (shown > 0) { beforeMute = shown; set(0); } else set(beforeMute); };
  return [shown, set, target, mute];
}

function Volume() {
  const [shown, set, target, mute] = useVolume();
  return (
    <div className="vol">
      <button className="icon-btn" onClick={mute} aria-label="mute" title={shown > 0 ? L('Stumm', 'Mute') : L('Ton an', 'Sound on')}><Icon n={shown > 0 ? 'volume' : 'volumeOff'} size={20} /></button>
      <input type="range" min="0" max="1" step={target?.startsWith('echo:') ? 0.1 : 0.01} value={shown} style={{ '--pct': `${shown * 100}%` }} onChange={(ev) => set(+ev.target.value)} aria-label="volume" />
    </div>
  );
}

// phone: a button that opens an upright bar, silent at the bottom, full at the top
function VolumeBar() {
  const [shown, set, target, mute] = useVolume();
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open]);
  const step = target?.startsWith('echo:') ? 0.1 : 0.01;
  const put = (v) => set(Math.round(Math.max(0, Math.min(1, v)) / step) * step);
  const point = (e) => { const r = e.currentTarget.getBoundingClientRect(); put((r.bottom - e.clientY) / r.height); };
  // the finger on the bar must neither pull the player shut nor skip the song
  const keep = (e) => e.stopPropagation();
  return (
    <span className="vbar" ref={box} onTouchStart={keep} onTouchMove={keep} onTouchEnd={keep}>
      <button className={`icon-btn ${open ? 'on' : ''}`} onClick={() => setOpen((v) => !v)} aria-label={L('Lautstärke', 'Volume')} aria-expanded={open}><Icon n={shown > 0 ? 'volume' : 'volumeOff'} size={22} /></button>
      {open && (
        <span className="vbar-pop">
          <b>{Math.round(shown * 100)} %</b>
          <span className="vbar-track" role="slider" tabIndex={0} aria-label={L('Lautstärke', 'Volume')} aria-orientation="vertical" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(shown * 100)}
            onPointerDown={(e) => { try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* the finger is gone already */ } point(e); }}
            onPointerMove={(e) => { if (e.buttons) point(e); }}
            onKeyDown={(e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); put(shown + (e.key === 'ArrowUp' ? 0.05 : -0.05)); } }}>
            <span><i style={{ height: `${shown * 100}%` }} /></span>
          </span>
          <button className={`vbar-mute ${shown > 0 ? '' : 'on'}`} onClick={mute} aria-pressed={!(shown > 0)} aria-label={L('Stumm', 'Mute')}><Icon n="volumeOff" size={20} /></button>
        </span>
      )}
    </span>
  );
}

export function PlayerBar() {
  const t = useT();
  const track = usePlayer((s) => s.queue[s.index]);
  const playing = usePlayer((s) => s.playing);
  const toggle = usePlayer((s) => s.toggle);
  const { setUI, queueOpen, outOpen, panelOpen } = useUI();
  const tint = useCoverColor(track?.album_id);
  const device = useCar((s) => s.device);
  // phone: up opens the full player, sideways changes the song
  const swipeBar = useSwipe({
    up: () => setUI({ npOpen: true }), left: () => usePlayer.getState().next(), right: () => usePlayer.getState().prev(),
    move: (bar, dir) => (dir === 'up' ? bar : bar.querySelector('.p-left')),
    icons: { up: 'up', left: 'next', right: 'prev' }, through: true,
    threshold: 60,
  });
  // nothing queued yet: keep the bar (disabled), like Spotify, so the window never ends in an empty strip
  if (!track) {
    return (
      <footer className="player idle">
        <div className="p-left"><JamLabel cls="jam-mobile" /><div className="p-text"><div className="p-title muted">{L('Nichts spielt gerade', 'Nothing is playing')}</div><span className="p-artist muted">{L('Wähle einen Song, eine Playlist oder ein Album', 'Pick a song, a playlist or an album')}</span></div></div>
        <div className="p-center"><div className="controls"><button className="play-big" disabled aria-label="play" style={{ opacity: 0.4 }}><Icon n="play" size={22} /></button></div></div>
        <div className="p-right">
          <button className={`icon-btn ${queueOpen ? 'on' : ''}`} onClick={() => setUI({ queueOpen: !queueOpen })} aria-label="queue"><Icon n="queue" size={20} /></button>
          <button className={`icon-btn ${outOpen ? 'on' : ''}`} onClick={() => setUI({ outOpen: !outOpen })} aria-label="output"><Icon n="cast" size={20} /></button>
          <Volume />
        </div>
      </footer>
    );
  }
  // a click on an empty spot of the bar opens the big view (not after dragging a slider out of its track)
  const busy = (e) => !!e.target.closest('button, a, input, label, select, [role="slider"]');
  return (
    <footer className="player" style={{ '--mini': tint }} {...swipeBar} onPointerDown={(e) => { e.currentTarget.dataset.free = busy(e) ? '' : '1'; }}
      onClick={(e) => { if (!busy(e) && e.currentTarget.dataset.free) setUI({ npOpen: true }); }}>
      <div className="p-left" onClick={() => setUI({ npOpen: true })}>
        <span className="p-art" key={`a${track.id}`}><Cover albumId={track.album_id} size={56} /></span>
        <div className="p-text" key={track.id}>
          <div className="p-title"><span className="ellip">{track.title}</span></div>
          <JamLabel cls="jam-mobile" />
          <div className="p-sub">{track.ai && <span className="aibadge" title={track.ai_reason || ''}>AI</span>}<QualityBadge track={track} /><Link className="p-artist" to={track.podcast ? '/podcasts' : `/artist/${track.artist_id}`} onClick={(e) => e.stopPropagation()}>{track.artist}</Link></div>
          <span className="p-dev">{device && <><Icon n="bt" size={13} /><span className="ellip">{device}</span></>}{track.ai && <span className="aibadge" title={track.ai_reason || ''}>AI</span>}<QualityBadge track={track} /></span>
        </div>
        <span className="desk-only"><LikeBtn track={track} /><PlayingMenu track={track} /></span>
      </div>
      <div className="p-center"><JamLabel /><TargetLabel /><Controls /><Seek /></div>
      <div className="p-right">
        <button className={`icon-btn desk-wide ${panelOpen ? 'on' : ''}`} onClick={togglePanel} aria-label={t('npView')} title={t('npView')}><Icon n="library" size={20} /></button>
        <button className={`icon-btn ${queueOpen ? 'on' : ''}`} onClick={() => setUI({ queueOpen: !queueOpen })} aria-label="queue"><Icon n="queue" size={20} /></button>
        <button className={`icon-btn ${outOpen ? 'on' : ''}`} onClick={() => setUI({ outOpen: !outOpen })} aria-label="output"><Icon n="cast" size={20} /></button>
        <Volume />
        <button className="icon-btn" onClick={() => setUI({ npOpen: true })} aria-label="full player" title={t('fullPlayer')}><Icon n="expand" size={20} /></button>
      </div>
      <div className="mini-right">
        <button className={`icon-btn ${outOpen ? 'on' : ''}`} onClick={() => setUI({ outOpen: !outOpen })} aria-label="output"><Icon n="cast" size={22} /></button>
        <LikeBtn track={track} />
        <button className="mini-play" onClick={(e) => { e.stopPropagation(); toggle(); }} aria-label="play/pause"><Icon n={playing ? 'pause' : 'play'} size={24} /></button>
      </div>
      <MiniProgress />
    </footer>
  );
}

function MiniProgress() {
  const pos = usePlayer((s) => s.pos);
  const dur = usePlayer((s) => s.dur);
  return <div className="mini-prog"><i style={{ width: `${dur ? (pos / dur) * 100 : 0}%` }} /></div>;
}

// does this song have a music video? (the server only knows ready ones)
// the three dots for the song that is playing (album, artist, playlist …), from the bar and from the big player
function PlayingMenu({ track, className = '' }) {
  const [open, setOpen] = useState(null);
  if (!(track.id > 0) || track.podcast) return null;
  const show = (e) => {
    e.stopPropagation();
    if (matchMedia('(max-width: 820px)').matches) { setOpen({}); return; } // the phone shows it as a sheet
    const r = e.currentTarget.getBoundingClientRect();
    const below = r.top < innerHeight / 2;
    setOpen({ anchor: { position: 'fixed', zIndex: 95, right: 'auto', overflowY: 'auto', left: Math.max(8, Math.min(innerWidth - 250, r.left - 100)),
      ...(below ? { top: r.bottom + 6, bottom: 'auto', maxHeight: innerHeight - r.bottom - 20 } : { bottom: innerHeight - r.top + 6, top: 'auto', maxHeight: r.top - 20 }) } });
  };
  // events in a portal still travel up through React: they must not open the player or count as a wipe
  const keep = (e) => e.stopPropagation();
  return (
    <>
      <button className={`icon-btn ${className}`} onClick={show} aria-label="more"><Icon n="more" size={20} /></button>
      {open && createPortal(<div className="playing-menu" onClick={keep} onPointerDown={keep} onTouchStart={keep} onTouchMove={keep} onTouchEnd={keep}><TrackMenu track={track} anchor={open.anchor} onClose={() => setOpen(null)} /></div>, document.body)}
    </>
  );
}

function useVideo(trackId) {
  const [v, setV] = useState(null);
  useEffect(() => {
    setV(null);
    if (!trackId) return;
    let live = true;
    videoInfo(trackId).then((r) => live && setV(r)).catch(() => {});
    return () => { live = false; };
  }, [trackId]);
  return v;
}

// the picture only: the sound keeps coming from the normal player, so queue, volume, Connect and offline all work as before
function NpVideo({ video }) {
  const ref = useRef(null);
  const playing = usePlayer((s) => s.playing);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const sync = () => {
      const t = getEngine().position || 0;
      if (Math.abs(el.currentTime - t) > 0.35) { try { el.currentTime = t; } catch { /* not loaded yet */ } }
      if (playing && el.paused) el.play().catch(() => {});
      if (!playing && !el.paused) el.pause();
    };
    sync();
    const id = setInterval(sync, 400);
    return () => clearInterval(id);
  }, [playing, video.id]);
  return <video ref={ref} className="np-video" src={videoUrl(video.id)} muted playsInline preload="auto" disablePictureInPicture controlsList="nodownload noremoteplayback" onContextMenu={(e) => e.preventDefault()} />;
}

// the video over the whole screen; a sheet that may, also goes into the system's full screen
function useBigVideo(sheet, shown) {
  const [on, setOn] = useState(false);
  const big = on && shown;
  useBackClose(big, () => setOn(false));
  useEffect(() => {
    if (!big) return undefined;
    sheet.current?.requestFullscreen?.().catch(() => {});
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOn(false); } };
    const left = () => { if (!document.fullscreenElement) setOn(false); };
    window.addEventListener('keydown', key, true);
    document.addEventListener('fullscreenchange', left);
    return () => {
      window.removeEventListener('keydown', key, true);
      document.removeEventListener('fullscreenchange', left);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, [big]);
  return [big, setOn];
}

export function NowPlaying() {
  const { npOpen, setUI } = useUI();
  useBackClose(npOpen, () => setUI({ npOpen: false }));
  const track = usePlayer((s) => s.queue[s.index]);
  const playing = usePlayer((s) => s.playing);
  const t = useT();
  const sleepAt = usePlayer((s) => s.sleepAt);
  const sleepEnd = usePlayer((s) => s.sleepEnd);
  const [sleepMenu, setSleepMenu] = useState(false);
  const de = useApp((s) => s.settings.lang) === 'de';
  const setSleep = usePlayer((s) => s.setSleep);
  const phone = () => matchMedia('(max-width: 820px), (max-height: 520px)').matches; // turned sideways is still a phone
  // lyrics at opening: as set; "auto" means beside the cover on a PC and one tap away on a phone
  const lyricsView = useApp((s) => s.settings.lyricsView);
  const first = () => (lyricsView === 'on' || (lyricsView !== 'off' && !phone()) ? 'lyrics' : 'cover');
  const [tab, setTab] = useState(first);
  useEffect(() => { if (npOpen) setTab(first()); }, [npOpen, lyricsView]);
  const color = useCoverColor(track?.album_id);
  // going to another page (from the menu) leaves the big view
  const { pathname } = useLocation();
  const seen = useRef(pathname);
  useEffect(() => { if (seen.current !== pathname) { seen.current = pathname; setUI({ npOpen: false }); } }, [pathname]);
  const video = useVideo(track?.id);
  const videoOn = useApp((s) => !!s.settings.videoOn);
  const videoSrc = useVideoSrc((s) => s.id);
  const setSetting = useApp((s) => s.setSetting);
  useEffect(() => {
    if (!npOpen) return;
    const h = (e) => e.key === 'Escape' && setUI({ npOpen: false });
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [npOpen]);
  // swipe left = next song, right = previous (like Spotify); sliders and buttons keep their own touches
  // the cover + title follow the finger; past the threshold they slide out, the next song slides in from the other side
  const touch = useRef(null);
  const slide = useRef(null);
  const move = (x, ms) => { const el = slide.current; if (!el) return; el.style.transition = ms ? `transform ${ms}ms cubic-bezier(.2,.8,.2,1), opacity ${ms}ms` : 'none'; el.style.transform = `translateX(${x}px) rotate(${x / 40}deg)`; el.style.opacity = String(Math.max(0.25, 1 - Math.abs(x) / 500)); };
  const sheet = useRef(null);
  const drag = useRef(null);
  const down = {
    start: (e) => { const t = e.touches[0]; drag.current = e.target.closest('input, button, a, .np-right, .np-tabs') || !phone() ? null : { x: t.clientX, y: t.clientY, on: false }; },
    move: (e) => {
      const d = drag.current; if (!d) return;
      const t = e.touches[0], dx = t.clientX - d.x, dy = t.clientY - d.y;
      if (!d.on) { if (dy > 14 && dy > Math.abs(dx) * 1.4) d.on = true; else if (Math.abs(dx) > 14 || dy < -14) { drag.current = null; return; } else return; }
      const el = sheet.current; if (!el) return;
      el.style.transition = 'none'; el.style.transform = `translateY(${Math.max(0, dy)}px) scale(${1 - Math.min(0.08, dy / 4000)})`; el.style.borderRadius = '24px';
    },
    end: (e) => {
      const d = drag.current; drag.current = null;
      const el = sheet.current; if (!d || !d.on || !el) return;
      const dy = e.changedTouches[0].clientY - d.y;
      el.style.transition = 'transform .22s cubic-bezier(.2,.8,.2,1)';
      if (dy > 120) { el.style.transform = 'translateY(100vh)'; setTimeout(() => { setUI({ npOpen: false }); }, 200); } else { el.style.transform = ''; el.style.borderRadius = ''; }
    },
  };
  const swipe = {
    start: (e) => { const t = e.touches[0]; touch.current = !phone() || e.target.closest('input, button, a') ? null : { x: t.clientX, y: t.clientY, lock: false }; },
    move: (e) => {
      const s = touch.current; if (!s) return;
      const t = e.touches[0], dx = t.clientX - s.x, dy = t.clientY - s.y;
      if (!s.lock) { if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { touch.current = null; return; } if (Math.abs(dx) > 10) s.lock = true; else return; }
      move(dx * 0.9, 0);
    },
    end: (e) => {
      const s = touch.current; touch.current = null;
      if (!s || !s.lock) return;
      const dx = e.changedTouches[0].clientX - s.x;
      if (Math.abs(dx) < 80) { move(0, 220); return; }
      const dir = dx < 0 ? -1 : 1, w = window.innerWidth;
      move(dir * w, 180);
      setTimeout(() => {
        const p = usePlayer.getState();
        if (dir < 0) p.next(); else p.prev();
        move(-dir * w * 0.6, 0);
        requestAnimationFrame(() => requestAnimationFrame(() => move(0, 280)));
      }, 170);
    },
  };
  const [bigVideo, setBigVideo] = useBigVideo(sheet, !!(npOpen && track) && !!(video && videoOn && videoSrc === video.id));
  if (!npOpen || !track) return null;
  return (
    <div className={`np tab-${tab} ${playing ? 'is-playing' : 'is-paused'} ${bigVideo ? 'vid-big' : ''}`} ref={sheet} role="dialog" aria-label={t('nowPlaying')} style={{ '--np': color }} onTouchStart={down.start} onTouchMove={down.move} onTouchEnd={down.end} onTouchCancel={down.end}>
      <div className="np-bg" key={track.album_id} style={{ backgroundImage: `url(${coverUrl(track.album_id)})` }} />
      <div className="np-top">
        <button className="icon-btn" onClick={() => setUI({ npOpen: false })} aria-label="close"><Icon n="chevron" size={26} /></button>
        <span className="eyebrow">{t('nowPlaying')}</span>
        <div className="np-tabs">
          <button className={tab === 'lyrics' ? 'on' : ''} onClick={() => setTab(tab === 'lyrics' ? 'cover' : 'lyrics')}>{track.podcast ? L('Beschreibung', 'About') : t('lyrics')}</button>
          <button className={tab === 'queue' ? 'on' : ''} onClick={() => setTab(tab === 'queue' ? 'cover' : 'queue')}>{t('nextUp')}</button>
        </div>
      </div>
      {bigVideo && <button className="vid-close" onClick={() => setBigVideo(false)} aria-label={L('Video verkleinern', 'Shrink video')}><Icon n="close" size={20} /></button>}
      <div className="np-body">
        <div className="np-left" onTouchStart={swipe.start} onTouchMove={swipe.move} onTouchEnd={swipe.end} onTouchCancel={swipe.end}>
          <div className="np-slide" ref={slide}>
          {video && videoOn && videoSrc === video.id ? <NpVideo key={video.id} video={video} /> : <Cover albumId={track.album_id} size="var(--np-cover)" className="np-cover" />}
          <div className="np-info">
            <div className="np-meta">
              <div className="np-title">{track.title}</div>
              <Link className="np-artist" to={track.podcast ? '/podcasts' : `/artist/${track.artist_id}`} onClick={() => setUI({ npOpen: false })}>{track.artist}</Link>
              <div className="np-album">{!track.podcast && track.album}{genreOf(track) && <> · <Link className="np-genre" to={`/genre/${encodeURIComponent(genreOf(track))}`} onClick={() => setUI({ npOpen: false })}>{genreOf(track)}</Link></>}</div>
            </div>
            <LikeBtn track={track} />
            <PlayingMenu track={track} />
          </div>
          </div>
          {!track.podcast && <ReleaseInfo albumId={track.album_id} />}
          <div className="np-quality">{!!(video && videoOn && videoSrc === video.id) && <button className="np-yt" onClick={() => setBigVideo(true)}><Icon n="expand" size={15} /> {L('Größer', 'Bigger')}</button>}{track.ai && <span className="aibadge" title={track.ai_reason || ''}>AI</span>}<QualityBadge track={track} long /></div>
          <Seek className="np-seek" />
          <Controls big />
          <div className="np-bottom">
            {video && <button className={`icon-btn ${videoOn ? 'on' : ''}`} onClick={() => { setSetting('videoOn', !videoOn); setTimeout(reloadHere, 60); }} aria-label="video" title={videoOn ? 'Nur Musik / Audio only' : 'Video'}><Icon n="video" size={22} /></button>}
            <button className="icon-btn" onClick={() => { setUI({ npOpen: false }); setCarMode(true); }} aria-label={L('Auto-Modus', 'Car mode')} title={L('Auto-Modus', 'Car mode')}><b style={{ fontSize: 13 }}>AUTO</b></button>
            <button className="icon-btn" onClick={() => setUI({ outOpen: true })} aria-label="output"><Icon n="cast" size={22} /></button>
            <span className="sleep-wrap">
              <button className={`icon-btn ${sleepAt || sleepEnd ? 'on' : ''}`} onClick={() => setSleepMenu((v) => !v)} aria-label={t('sleepTimer')} title={t('sleepTimer')}><Icon n="sleep" size={22} />{sleepAt && <b className="badge">{Math.max(1, Math.ceil((sleepAt - Date.now()) / 60e3))}</b>}{sleepEnd && <b className="badge">1</b>}</button>
              {sleepMenu && (
                <div className="sleep-menu" onMouseLeave={() => setSleepMenu(false)}>
                  {[15, 30, 45, 60].map((m) => <button key={m} onClick={() => { setSleep(m); setSleepMenu(false); }}>{m} min</button>)}
                  <button onClick={() => { setSleep('end'); setSleepMenu(false); }}>{de ? 'Ende des Titels' : 'End of song'}</button>
                  {(sleepAt || sleepEnd) && <button className="off" onClick={() => { setSleep(0); setSleepMenu(false); }}>{de ? 'Ausschalten' : 'Turn off'}</button>}
                </div>
              )}
            </span>
            <button className="icon-btn" onClick={() => setTab(tab === 'queue' ? 'cover' : 'queue')} aria-label={t('nextUp')} title={t('nextUp')}><Icon n="queue" size={22} /></button>
            {!track.podcast && <button className="icon-btn" onClick={() => useShare.getState().open('track', track.id)} aria-label="share" title="Share"><Icon n="share" size={22} /></button>}
            <span className="np-vol"><Volume /></span>
            <VolumeBar />
          </div>
        </div>
        <div className="np-right">
          {tab === 'queue' ? <NpQueue /> : (track.podcast ? <p className="pod-summary">{track.summary}</p> : <Lyrics track={track} />)}
        </div>
      </div>
    </div>
  );
}

// desktop right-hand panel like Spotify's "Now playing view": big cover, title, artist, what comes next
// first lines of the lyrics, like Spotify's "Lyrics preview"
function LyricsPreview({ track }) {
  const t = useT();
  const [l, setL] = useState(undefined);
  useEffect(() => { setL(undefined); api(`/tracks/${track.id}/lyrics`).then((x) => setL(x || null)).catch(() => setL(null)); }, [track.id]);
  const lines = l ? (l.plain || l.synced || '').split('\n').map((x) => x.replace(/^\[[^\]]*\]\s*/, '').trim()).filter(Boolean).slice(0, 4) : [];
  if (!lines.length) return null;
  return (
    <button className="np-lyrics" onClick={() => useUI.setState({ npOpen: true })}>
      <b>{t('lyricsPreview')}</b>
      {lines.map((x, i) => <span key={i}>{x}</span>)}
    </button>
  );
}

function VideoMates({ track }) {
  const t = useT();
  const [list, setList] = useState([]);
  useEffect(() => { api(`/tracks/${track.id}/video-mates`).then(setList).catch(() => setList([])); }, [track.id]);
  if (!list.length) return null;
  return (
    <div className="np-panel-next">
      <h3>{t('similarVideos')}</h3>
      <div className="np-vgrid">
        {list.slice(0, 4).map((v) => (
          <button key={v.id} className="np-vtile" onClick={() => usePlayer.getState().playTracks(list, list.indexOf(v))}>
            <Cover albumId={v.album_id} size="100%" /><span className="ellip">{v.title}</span><span className="muted ellip">{v.artist}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function NowPanel() {
  const t = useT();
  const open = useUI((s) => s.panelOpen);
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const track = queue[index];
  if (!open || !track) return null;
  const next = queue.slice(index + 1, index + 5);
  return (
    <aside className="np-panel" aria-label={t('npView')}>
      <div className="np-panel-head"><b>{track.album}</b><button className="icon-btn" onClick={togglePanel} aria-label={t('close')}><Icon n="close" size={18} /></button></div>
      <Link to={track.podcast ? '/podcasts' : `/album/${track.album_id}`}><Cover albumId={track.album_id} size="100%" className="np-panel-cover" /></Link>
      <div className="np-panel-title"><Link to={track.podcast ? '/podcasts' : `/album/${track.album_id}`} className="ellip">{track.title}</Link></div>
      <Link className="muted np-panel-artist" to={track.podcast ? '/podcasts' : `/artist/${track.artist_id}`}>{track.artist}</Link>
      {track.podcast ? <p className="pod-summary">{track.summary}</p> : <><LyricsPreview track={track} />
      <VideoMates track={track} /></>}
      {next.length > 0 && (
        <div className="np-panel-next">
          <h3>{t('nextUp')}</h3>
          {next.map((q, i) => (
            <button key={q.id + ':' + i} className="np-next-row" onClick={() => usePlayer.getState().jump(index + 1 + i)}>
              <Cover albumId={q.album_id} size={40} /><span className="row-text"><span className="ellip">{q.title}</span><span className="muted ellip">{q.artist}</span></span>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}

// average colour of the cover, for the background glow
export function useCoverColor(albumId) {
  const [c, setC] = useState('#2a2a40');
  useEffect(() => {
    if (!albumId) return;
    let live = true;
    const img = new Image();
    img.onload = () => {
      try {
        const cv = document.createElement('canvas');
        cv.width = cv.height = 8;
        const ctx = cv.getContext('2d');
        ctx.drawImage(img, 0, 0, 8, 8);
        const d = ctx.getImageData(0, 0, 8, 8).data;
        let r = 0, g = 0, b = 0;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
        const n = d.length / 4;
        if (live) setC(`rgb(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})`);
      } catch { /* tainted canvas: keep default */ }
    };
    img.src = coverUrl(albumId);
    return () => { live = false; };
  }, [albumId]);
  return c;
}

function parseLrc(text) {
  const out = [];
  for (const line of text.split('\n')) {
    const m = /^\[(\d+):(\d+(?:\.\d+)?)\](.*)$/.exec(line.trim());
    if (m) out.push({ t: +m[1] * 60 + +m[2], text: m[3].trim() });
  }
  return out;
}

function Lyrics({ track }) {
  const t = useT();
  const pos = usePlayer((s) => s.pos);
  const seek = usePlayer((s) => s.seek);
  const [data, setData] = useState(null);
  const box = useRef();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setData(null);
    api(`/tracks/${track.id}/lyrics${retry ? '?force=1' : ''}`).then((d) => live && setData(d)).catch(() => live && setData({}));
    return () => { live = false; };
  }, [track.id, retry]);
  useEffect(() => setRetry(0), [track.id]);
  const lines = data?.synced ? parseLrc(data.synced) : [];
  let active = -1;
  for (let i = 0; i < lines.length; i++) if (lines[i].t <= pos + 0.25) active = i; else break;
  useEffect(() => {
    box.current?.querySelector('.lrc.active')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [active]);
  if (!data) return <div className="lyrics-skel" aria-busy="true">{[70, 90, 55, 80, 65, 85, 50].map((w, i) => <i key={i} style={{ width: `${w}%`, animationDelay: `${i * 0.12}s` }} />)}</div>;
  if (lines.length) {
    return (
      <div className="lyrics" ref={box}>
        {lines.map((l, i) => <p key={i} className={`lrc ${i === active ? 'active' : i < active ? 'past' : ''}`} onClick={() => seek(l.t)}>{l.text || '♪'}</p>)}
      </div>
    );
  }
  if (data.plain) return <div className="lyrics plain">{data.plain.split('\n').map((l, i) => <p key={i} className="lrc">{l || ' '}</p>)}</div>;
  return (
    <div className="np-empty">
      {data.unavailable ? t('lyricsDown') : t('noLyrics')}
      <button className="btn lyrics-retry" onClick={() => setRetry((n) => n + 1)}>{t('lyricsRetry')}</button>
    </div>
  );
}

function NpQueue() {
  const { queue, index, jump } = usePlayer();
  const t = useT();
  return (
    <div className="np-queue">
      <h3>{t('nextUp')}</h3>
      {queue.slice(index + 1, index + 40).map((x, i) => (
        <div key={x.id + ':' + i} className="q-item" onClick={() => jump(index + 1 + i)}>
          <Cover albumId={x.album_id} size={44} />
          <div className="row-text"><div className="row-title"><span className="ellip">{x.title}</span></div><div className="row-sub">{x.artist}</div></div>
        </div>
      ))}
      {index + 1 >= queue.length && <div className="np-empty">{t('empty')}</div>}
    </div>
  );
}

export function QueuePanel() {
  const swipeQueue = useSwipe({ down: () => useUI.getState().setUI({ queueOpen: false }), move: (head) => head.closest('.panel') });
  const { queueOpen, setUI } = useUI();
  useBackClose(queueOpen, () => setUI({ queueOpen: false }));
  const { queue, index, jump, removeFromQueue, clearQueue, radioLoading } = usePlayer();
  const t = useT();
  const de = useApp((s) => s.settings.lang) === 'de';
  const [showPast, setShowPast] = useState(false);
  const toast = useToast((x) => x.show);
  if (!queueOpen) return null;
  const now = queue[index];
  const upcoming = queue.slice(index + 1);
  const left = upcoming.reduce((n, x) => n + (x.duration || 0), 0);
  const saveAsPlaylist = async () => {
    const ids = [...new Set(queue.map((x) => x.id).filter(Boolean))];
    const name = prompt(de ? `Name der Playlist (${ids.length} Titel)` : `Playlist name (${ids.length} songs)`, `${de ? 'Warteschlange' : 'Queue'} ${new Date().toLocaleDateString(de ? 'de-DE' : 'en-GB')}`);
    if (!name || !name.trim()) return;
    try {
      const { id } = await api('/playlists', { method: 'POST', body: { name: name.trim() } });
      await api(`/playlists/${id}/tracks`, { method: 'POST', body: { trackIds: ids } });
      toast(de ? `Playlist „${name.trim()}“ gespeichert` : `Playlist "${name.trim()}" saved`);
    } catch (e) { toast(e.message); }
  };
  const row = (x, i, cls = '') => (
    <div key={x.id + ':' + i} className={`q-item ${cls}`} onClick={() => jump(i)}>
      <Cover albumId={x.album_id} size={40} />
      <div className="row-text"><div className="row-title">{x.title}</div><div className="row-sub">{x.artist}</div></div>
      {cls !== 'active' && <button className="icon-btn" onClick={(e) => { e.stopPropagation(); removeFromQueue(i); }} aria-label="remove"><Icon n="close" size={16} /></button>}
    </div>
  );
  return (
    <aside className="panel" aria-label={t('queue')}>
      <div className="panel-head" {...swipeQueue}><h2>{t('queue')}</h2>
        {queue.length > 1 && <button className="chip" onClick={saveAsPlaylist} title={de ? 'Warteschlange als Playlist speichern' : 'Save queue as playlist'}>{de ? 'Sichern' : 'Save'}</button>}
        <button className="chip" onClick={clearQueue}>{t('clear')}</button><button className="icon-btn" onClick={() => setUI({ queueOpen: false })} aria-label="close"><Icon n="close" size={20} /></button></div>
      <div className="panel-body">
        {index > 0 && (
          <button className="q-past-toggle" onClick={() => setShowPast((v) => !v)}>
            {showPast ? (de ? 'Gespielte ausblenden' : 'Hide played') : (de ? `Zuvor gespielt (${index})` : `Played before (${index})`)}
          </button>
        )}
        {showPast && queue.slice(0, index).map((x, i) => row(x, i, 'past'))}
        {now && <><div className="q-head">{de ? 'Jetzt läuft' : 'Now playing'}</div>{row(now, index, 'active')}</>}
        {upcoming.length > 0 && <div className="q-head">{de ? 'Als Nächstes' : 'Next up'}<small>{upcoming.length} {de ? 'Titel' : 'songs'}{left ? ` · ${Math.max(1, Math.round(left / 60))} min` : ''}</small></div>}
        {upcoming.map((x, k) => row(x, index + 1 + k))}
        {!upcoming.length && now && <p className="muted q-end">{de ? 'Danach ist nichts mehr geplant. Autoplay macht automatisch weiter, wenn es an ist.' : 'Nothing planned after this. Autoplay continues by itself when it is on.'}</p>}
        {radioLoading && <p className="muted">…</p>}
      </div>
    </aside>
  );
}

export function OutputPanel() {
  const swipeOut = useSwipe({ down: () => useUI.getState().setUI({ outOpen: false }), move: (head) => head.closest('.panel') });
  const { outOpen, setUI } = useUI();
  useBackClose(outOpen, () => setUI({ outOpen: false }));
  const t = useT();
  if (!outOpen) return null;
  return (
    <aside className="panel" aria-label={t('outputs')}>
      <div className="panel-head" {...swipeOut}><h2>{t('outputs')}</h2><button className="icon-btn" onClick={() => setUI({ outOpen: false })} aria-label="close"><Icon n="close" size={20} /></button></div>
      <div className="panel-body pad"><Outputs /></div>
    </aside>
  );
}

// Android app: what the phone can play on. Android only lets the user move the sound, so a tap opens its chooser.
function PhoneOutputs() {
  const t = useT();
  const [list, setList] = useState(null);
  const native = useMemo(() => nativePlugin(), []);
  useEffect(() => {
    if (!native) return undefined;
    // an older app does not know the call and never answers it: then nothing is shown
    const look = () => native.getOutputs().then((r) => setList(r.devices)).catch(() => {});
    look();
    const id = setInterval(look, 2000);
    return () => clearInterval(id);
  }, [native]);
  if (!list?.length) return null;
  const open = () => native.openOutputPicker().catch(() => {});
  return (
    <div className="connect">
      <b>{t('phoneOutput')}</b>
      {list.map((d) => (
        <button className={`dev ${d.active ? 'live' : ''}`} key={`${d.type}|${d.name}`} onClick={open}>
          <Icon n={d.type === 'speaker' ? 'phone' : d.type === 'other' ? 'monitor' : 'headphones'} size={20} />
          <div className="dev-text"><b>{d.type === 'speaker' ? t('phoneSpeaker') : d.name || t('phoneHeadphones')}</b><small>{d.active ? t('phoneActive') : t('phoneSwitch')}</small></div>
        </button>
      ))}
    </div>
  );
}

// Output routing: local sink (Bluetooth speakers, Echo-as-Bluetooth, USB, HDMI...) + Remote Playback (Chromecast / AirPlay).
export function Outputs() {
  const t = useT();
  const outputId = useApp((s) => s.settings.outputId);
  const setSetting = useApp((s) => s.setSetting);
  const toast = useToast((s) => s.show);
  const [devices, setDevices] = useState([]);
  const supportsSink = 'setSinkId' in HTMLMediaElement.prototype || (window.AudioContext && 'setSinkId' in AudioContext.prototype);
  const supportsRemote = 'remote' in HTMLMediaElement.prototype;

  const list = async () => {
    try { setDevices((await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput')); } catch { /* denied */ }
  };
  useEffect(() => { list(); navigator.mediaDevices?.addEventListener?.('devicechange', list); return () => navigator.mediaDevices?.removeEventListener?.('devicechange', list); }, []);

  const pick = async () => {
    try {
      const d = await navigator.mediaDevices.selectAudioOutput();
      setSetting('outputId', d.deviceId);
      list();
    } catch { /* user cancelled */ }
  };
  const cast = async () => {
    try { await getEngine().el.remote.prompt(); } catch (e) { if (e.name !== 'NotAllowedError' && e.name !== 'NotFoundError') toast(e.message); }
  };

  return (
    <div className="outputs">
      <PhoneOutputs />
      <JamPanel />
      <CarPanel />
      <ConnectDevices />
      {supportsRemote ? (
        <div className="setting">
          <div><b>{t('castTitle')}</b><div className="muted">{t('castNote')}</div></div>
          <button className="btn primary" onClick={cast}><Icon n="cast" size={18} /> {t('castBtn')}</button>
        </div>
      ) : <p className="muted">{t('castNA')}</p>}
      {supportsSink && (
        <div className="setting col">
          <b>{t('outputDevice')}</b>
          <select value={outputId} onChange={(e) => setSetting('outputId', e.target.value)}>
            <option value="">{t('outputDefault')}</option>
            {devices.filter((d) => d.deviceId && d.deviceId !== 'default').map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || d.deviceId.slice(0, 8)}</option>)}
          </select>
          {navigator.mediaDevices?.selectAudioOutput && <button className="btn" onClick={pick}>{t('pickOutput')}</button>}
        </div>
      )}
    </div>
  );
}
