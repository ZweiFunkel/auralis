import { useJam } from './jamstore.js';
import { useEffect, useState } from 'react';
import { useApp, usePlayer } from './store.js';
import { Icon } from './components.jsx';
import { useConnect, myDeviceId, chooseDevice } from './connect.js';

// "Play on": pick which device plays, like Spotify Connect. The normal player bar then controls the chosen device.
export function ConnectDevices() {
  const lang = useApp((s) => s.settings.lang);
  const L = (de, en) => (lang === 'de' ? de : en);
  const { devices, online, target } = useConnect();
  const playing = usePlayer((s) => s.playing);
  const cur = usePlayer((s) => s.queue[s.index]);
  const me = myDeviceId();
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(i); }, []);
  const raw = devices.filter((d) => d.id !== me);
  const count = {};
  const others = raw.map((d) => { count[d.name] = (count[d.name] || 0) + 1; return count[d.name] > 1 ? { ...d, name: `${d.name} (${count[d.name]})` } : d; });
  const icon = (kind) => (kind === 'phone' ? 'phone' : kind === 'echo' ? 'wave' : 'monitor');
  return (
    <div className="connect">
      <b>{L('Wiedergabe auf', 'Play on')}</b>
      {!online && <p className="muted">{L('Keine Verbindung zum Server.', 'Not connected to the server.')}</p>}
      <button className={`dev ${!target ? 'live' : ''}`} onClick={() => chooseDevice(null)}>
        <Icon n={/Android|iPhone|iPad/.test(navigator.userAgent) ? 'phone' : 'monitor'} size={20} />
        <div className="dev-text"><b>{L('Dieses Gerät', 'This device')}</b><small>{!target ? (playing && cur ? `▶ ${cur.title}` : L('aktiv', 'active')) : L('hierher wechseln', 'switch here')}</small></div>
      </button>
      {online && !others.length && <p className="muted">{L('Öffne Auralis auf einem anderen Gerät, dann erscheint es hier.', 'Open Auralis on another device and it shows up here.')}</p>}
      {others.map((d) => (
        <button className={`dev ${target === d.id ? 'live' : ''}`} key={d.id} onClick={() => chooseDevice(d.id)}>
          <Icon n={icon(d.kind)} size={20} />
          <div className="dev-text">
            <b>{d.name}</b>
            <small>{d.playing && d.track ? `▶ ${d.track.title} — ${d.track.artist}` : d.track ? `❚❚ ${d.track.title}` : d.kind === 'echo' ? L('Echo – hierher wechseln', 'Echo – switch there') : L('bereit – hierher wechseln', 'ready – switch there')}</small>
          </div>
        </button>
      ))}
    </div>
  );
}

// small label in the player bar while another device is being controlled
// who is steering: shown in the player bar of everybody in a Jam
export function JamLabel({ cls = 'jam-desk' }) {
  const jam = useJam();
  if (!jam.code) return null;
  const others = Math.max(0, jam.members.length - 1);
  return (
    <div className={`jam-label ${cls}`} title={jam.members.map((m) => m.name).join(', ')}>
      <span className="eq-dot" />
      <b>Jam {jam.code}</b>
      <span>{jam.host ? `Du steuerst · ${others} ${others === 1 ? 'hört' : 'hören'} mit` : `${jam.hostName} steuert · du hörst mit`}</span>
    </div>
  );
}

export function TargetLabel() {
  const lang = useApp((s) => s.settings.lang);
  const name = useConnect((s) => s.devices.find((d) => d.id === s.target)?.name);
  if (!name) return null;
  return <div className="target-label"><span className="eq-dot" />{lang === 'de' ? 'Läuft auf' : 'Playing on'} {name}</div>;
}
