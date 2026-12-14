// "Connect": all devices of one user see each other and can control / hand over playback (like Spotify Connect).
// Everything lives in memory: a device exists while its event stream is open.
import { echoViews, echoList, echoStart, echoCmd, echoHandoff, setEchoBroadcast, setEchoActive } from './echo.js';

const hubs = new Map(); // userId -> Map(deviceId -> device)

const clip = (s, n) => String(s ?? '').slice(0, n);
const publicView = (d) => ({ id: d.id, name: d.name, kind: d.kind, playing: d.playing, track: d.track, pos: d.pos, dur: d.dur, volume: d.volume, at: d.at, age: Date.now() - d.at });

// a device that lost its stream stays listed this long: a short drop (mobile network, proxy) must not make the others jump away
const GRACE = 12000;
function drop(uid, hub, dev, why) {
  if (hub.get(dev.id) !== dev || dev.gone) return;
  dev.gone = true;
  console.log(JSON.stringify({ event: 'connect_close', device: dev.id.slice(-8), name: dev.name, why, s: Math.round((Date.now() - dev.since) / 1000) }));
  setTimeout(() => {
    if (hub.get(dev.id) !== dev) return; // it came back
    hub.delete(dev.id);
    if (!hub.size) hubs.delete(uid); else broadcast(uid);
  }, GRACE).unref();
}

// a write to a stream that is gone (phone in a tunnel, laptop asleep) throws or is refused: stop talking to it
function put(uid, hub, dev, text) {
  try { if (dev.gone || dev.res.destroyed || dev.res.writableEnded) throw new Error('closed'); dev.res.write(text); return true; } catch {
    drop(uid, hub, dev, 'write');
    return false;
  }
}

function broadcast(uid) {
  if (uid == null) { for (const u of hubs.keys()) broadcast(u); return; }
  const hub = hubs.get(uid);
  if (!hub) return;
  const list = [...[...hub.values()].map(publicView), ...echoViews(uid)];
  const text = `event: devices
data: ${JSON.stringify(list)}

`;
  for (const d of [...hub.values()]) if (!d.gone) put(uid, hub, d, text);
}

// every device gets the full picture again every few seconds, so a lost event heals by itself
setInterval(() => { for (const u of [...hubs.keys()]) broadcast(u); }, 8000).unref();

export function connectRoutes(api) {
  setEchoBroadcast(broadcast);
  setEchoActive(() => [...hubs.keys()]);
  api.get('/connect/stream', (req, reply) => {
    const uid = req.user.id;
    const id = clip(req.query.device, 64).replace(/[^\w-]/g, '');
    if (!id) return reply.code(400).send({ error: 'device required' });
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    if (!hubs.has(uid)) hubs.set(uid, new Map());
    const hub = hubs.get(uid);
    const old = hub.get(id); // same device reconnecting
    // a second window with the same id (duplicated tab) is told so and takes a new id, otherwise the two throw each other out forever
    if (old && !old.gone) { try { old.res.write('event: replaced\ndata: {}\n\n'); } catch { /* dead anyway */ } old.gone = true; old.res.end(); }
    const dev = { id, name: clip(req.query.name, 60) || 'Gerät', kind: req.query.kind === 'phone' ? 'phone' : 'desktop', res, playing: false, track: null, pos: 0, dur: 0, volume: null, at: Date.now() };
    dev.since = Date.now();
    if (old) Object.assign(dev, { playing: old.playing, track: old.track, pos: old.pos, dur: old.dur, volume: old.volume, at: old.at }); // nothing blinks on a reconnect
    hub.set(id, dev);
    console.log(JSON.stringify({ event: 'connect_open', device: id.slice(-8), name: dev.name, again: !!old, page: clip(req.query.p, 8), why: clip(req.query.why, 60) }));
    broadcast(uid);
    echoList(uid).then(() => broadcast(uid)).catch(() => {});
    const ka = setInterval(() => { if (!put(uid, hub, dev, ': ka\n\n')) clearInterval(ka); }, 10000);
    res.on('close', () => {
      clearInterval(ka);
      drop(uid, hub, dev, 'closed');
    });
  });

  // a device reports what it is doing
  api.post('/connect/state', async (req, reply) => {
    const dev = hubs.get(req.user.id)?.get(clip(req.body?.device, 64));
    if (!dev || dev.gone) return reply.code(404).send({ error: 'not connected' }); // the client reconnects on this
    const b = req.body || {};
    const t = b.track;
    const was = `${dev.playing}|${dev.track?.id}|${dev.track?.liked}`;
    const expected = dev.playing ? dev.pos + (Date.now() - dev.at) / 1000 : dev.pos;
    dev.playing = !!b.playing;
    dev.track = t && t.id ? { id: +t.id, liked: !!t.liked, title: clip(t.title, 128), artist: clip(t.artist, 128), artist_id: +t.artist_id || null, album_id: +t.album_id || null, album: clip(t.album, 128), duration: +t.duration || 0, format: clip(t.format, 12), bitrate: +t.bitrate || null, sample_rate: +t.sample_rate || null, bit_depth: +t.bit_depth || null, lossless: t.lossless ? 1 : 0 } : null;
    dev.pos = +b.pos || 0; dev.dur = +b.dur || 0; dev.volume = typeof b.volume === 'number' ? Math.min(1, Math.max(0, b.volume)) : dev.volume;
    dev.at = Date.now();
    if (b.force || was !== `${dev.playing}|${dev.track?.id}|${dev.track?.liked}` || Math.abs(dev.pos - expected) > 1.5) broadcast(req.user.id);
    return { ok: true };
  });

  // send a command to another device of the same user (play/pause/next/prev/seek/volume/handoff)
  api.post('/connect/cmd', async (req, reply) => {
    const hub = hubs.get(req.user.id);
    const cmd = clip(req.body?.cmd, 16);
    const toId = clip(req.body?.to, 80);
    if (toId.startsWith('echo:')) { // an Echo speaker, driven through Alexa
      if (!['play', 'pause', 'toggle', 'next', 'prev', 'volume', 'handoff'].includes(cmd)) return reply.code(404).send({ error: 'device not found' });
      try {
        if (cmd === 'handoff') {
          const toRaw = clip(req.body?.data?.to, 80);
          const st = await echoHandoff(req.user.id, toId.slice(5));
          if (toRaw.startsWith('echo:')) { // Echo -> another Echo
            if (st?.queue?.length) await echoStart(req.user.id, toRaw.slice(5), st);
            return { ok: true };
          }
          const target = hub?.get(toRaw.slice(0, 64));
          if (target && st) target.res.write(`event: adopt
data: ${JSON.stringify(st)}

`);
        } else await echoCmd(req.user.id, toId.slice(5), cmd, req.body?.data || {});
      } catch (e) { return reply.code(502).send({ error: e.message }); }
      return { ok: true };
    }
    const to = hub?.get(toId.slice(0, 64));
    if (!to || !['play', 'pause', 'toggle', 'next', 'prev', 'seek', 'volume', 'handoff', 'liked'].includes(cmd)) return reply.code(404).send({ error: 'device not found' });
    const data = req.body?.data && typeof req.body.data === 'object' ? req.body.data : {};
    if (!put(req.user.id, hub, to, `event: cmd\ndata: ${JSON.stringify({ cmd, data, from: clip(req.body?.from, 64) })}\n\n`)) { broadcast(req.user.id); return reply.code(404).send({ error: 'device not found' }); }
    return { ok: true };
  });

  // hand the whole queue + position over to another device ("play here" / "play there")
  api.post('/connect/transfer', { bodyLimit: 512 * 1024 }, async (req, reply) => {
    const toId = clip(req.body?.to, 80);
    const s = req.body?.state;
    if (toId.startsWith('echo:')) {
      if (!s || !Array.isArray(s.queue) || !s.queue.length) return reply.code(404).send({ error: 'device not found' });
      try { await echoStart(req.user.id, toId.slice(5), { ...s, queue: s.queue.slice(0, 300) }); } catch (e) { return reply.code(502).send({ error: e.message }); }
      return { ok: true };
    }
    const to = hubs.get(req.user.id)?.get(toId.slice(0, 64));
    if (!to || !s || !Array.isArray(s.queue) || !s.queue.length) return reply.code(404).send({ error: 'device not found' });
    const state = { queue: s.queue.slice(0, 300), index: Math.max(0, Math.min(+s.index || 0, 299)), pos: +s.pos || 0, playing: s.playing !== false };
    const hub2 = hubs.get(req.user.id);
    if (!put(req.user.id, hub2, to, `event: adopt\ndata: ${JSON.stringify(state)}\n\n`)) { broadcast(req.user.id); return reply.code(404).send({ error: 'device not found' }); }
    return { ok: true };
  });
}
