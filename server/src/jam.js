// Jam: one person hosts, others join with a code and hear the same song at the same time. In memory only: a Jam lives while its host is around.
import crypto from 'node:crypto';
import { db } from './db.js';

db.exec('CREATE TABLE IF NOT EXISTS jams(code TEXT PRIMARY KEY, host INTEGER NOT NULL, host_name TEXT NOT NULL, state TEXT, at INTEGER NOT NULL)');
const jamSave = db.prepare('INSERT OR REPLACE INTO jams(code,host,host_name,state,at) VALUES(?,?,?,?,?)');
const jamDel = db.prepare('DELETE FROM jams WHERE code=?');

const jams = new Map(); // code -> { code, host, hostName, members: Map(userId -> { name, streams:Set(res) }), state, at, timer }

// after a restart the jam comes back (without members: they reconnect by themselves); it ends if the host stays away
db.prepare('DELETE FROM jams WHERE at < ?').run(Date.now() - 12 * 3600e3);
for (const r of db.prepare('SELECT * FROM jams').all()) {
  const j = { code: r.code, host: r.host, hostName: r.host_name, members: new Map([[r.host, { name: r.host_name, streams: new Set() }]]), state: r.state ? JSON.parse(r.state) : null, at: r.at, seq: 0, saved: 0, timer: null };
  j.timer = setTimeout(() => end(j, 'host-left'), 5 * 60e3);
  jams.set(r.code, j);
}

const clip = (s, n) => String(s ?? '').slice(0, n);
const code = () => { for (;;) { const c = crypto.randomBytes(4).toString('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, 5).toUpperCase(); if (c.length === 5 && !jams.has(c)) return c; } };
const tr = (t) => (t && t.id ? { id: +t.id, title: clip(t.title, 128), artist: clip(t.artist, 128), artist_id: +t.artist_id || null, album_id: +t.album_id || null, album: clip(t.album, 128), duration: +t.duration || 0, format: clip(t.format, 12), bitrate: +t.bitrate || null, sample_rate: +t.sample_rate || null, bit_depth: +t.bit_depth || null, lossless: t.lossless ? 1 : 0 } : null);

const send = (res, ev, data) => { try { res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* closed */ } };
const each = (j, f) => { for (const m of j.members.values()) for (const r of m.streams) f(r); };
// anonymous guests are only visible to the host (and to themselves)
const memberList = (j, forId) => [...j.members.entries()].filter(([id, m]) => !m.anon || forId === j.host || id === forId).map(([id, m]) => ({ id, name: m.name, host: id === j.host, anon: !!m.anon }));
const view = (j, forId) => ({ code: j.code, host: j.host, hostName: j.hostName, members: memberList(j, forId) });

function end(j, why = 'ended') {
  each(j, (r) => { send(r, 'end', { why }); try { r.end(); } catch { /* closed */ } });
  clearTimeout(j.timer);
  jams.delete(j.code);
  jamDel.run(j.code);
}

// the jam this person is in (as host or guest), for the Discord status
// (an anonymous guest does not show up in Discord at all, and is not counted for others)
export const jamOf = (userId) => { for (const j of jams.values()) { const m = j.members.get(userId); if (m && !m.anon) return { code: j.code, hostName: j.hostName, size: [...j.members.values()].filter((x) => !x.anon).length, host: j.host === userId }; } return null; };

export function jamRoutes(api) {
  api.post('/jam/start', async (req) => {
    for (const j of jams.values()) if (j.host === req.user.id) end(j, 'restarted');
    const c = code();
    const j = { code: c, host: req.user.id, hostName: req.user.name, members: new Map([[req.user.id, { name: req.user.name, streams: new Set() }]]), state: null, at: Date.now(), seq: 0, saved: 0, timer: null };
    jams.set(c, j);
    jamSave.run(c, j.host, j.hostName, null, j.at);
    return view(j, req.user.id);
  });

  // who hosts a jam right now (so a profile can offer "listen along")
  api.get('/jam/of/:userId', async (req) => { for (const j of jams.values()) if (j.host === +req.params.userId) return { code: j.code }; return null; });
  api.get('/jam/:code', async (req, reply) => {
    const j = jams.get(String(req.params.code).toUpperCase());
    if (!j) return reply.code(404).send({ error: 'Diesen Jam gibt es nicht (mehr)' });
    return view(j, req.user.id);
  });

  // everybody (host included) listens here: 'state' = what the host plays, 'members', 'suggest' (only the host gets it), 'end'
  api.get('/jam/:code/stream', (req, reply) => {
    const j = jams.get(String(req.params.code).toUpperCase());
    if (!j) return reply.code(404).send({ error: 'Diesen Jam gibt es nicht (mehr)' });
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.uid = req.user.id;
    let m = j.members.get(req.user.id);
    if (!m) { m = { name: req.user.name, streams: new Set() }; j.members.set(req.user.id, m); }
    if (req.user.id !== j.host) m.anon = req.query.anon === '1';
    m.streams.add(res);
    clearTimeout(j.timer);
    send(res, 'members', memberList(j, req.user.id));
    if (j.state) send(res, 'state', { ...j.state, age: Date.now() - j.at });
    each(j, (r) => { if (r !== res) send(r, 'members', memberList(j, r.uid)); });
    const ka = setInterval(() => { try { res.write(': ka\n\n'); } catch { /* closed */ } }, 20000);
    res.on('close', () => {
      clearInterval(ka);
      m.streams.delete(res);
      if (!m.streams.size && req.user.id !== j.host) {
        setTimeout(() => { if (j.members.get(req.user.id) === m && !m.streams.size) { j.members.delete(req.user.id); each(j, (r) => send(r, 'members', memberList(j, r.uid))); } }, 15000);
      }
      if (req.user.id === j.host && !m.streams.size) j.timer = setTimeout(() => end(j, 'host-left'), 60000); // host may only be reconnecting
    });
  });

  // host: what is playing right now
  api.post('/jam/:code/state', async (req, reply) => {
    const j = jams.get(String(req.params.code).toUpperCase());
    if (!j) return reply.code(404).send({ error: 'gone' });
    if (j.host !== req.user.id) return reply.code(403).send({ error: 'only the host' });
    const b = req.body || {};
    if (+b.seq && +b.seq < j.seq) return { ok: true, stale: true }; // an older push that arrived late
    j.seq = Math.max(j.seq, +b.seq || 0);
    const queue = (Array.isArray(b.queue) ? b.queue : []).slice(0, 100).map(tr).filter(Boolean);
    j.state = { queue, index: Math.max(0, Math.min(queue.length - 1, +b.index || 0)), playing: !!b.playing, pos: Math.max(0, +b.pos || 0) };
    j.at = Date.now();
    each(j, (r) => send(r, 'state', { ...j.state, age: 0 }));
    if (Date.now() - j.saved > 10000 || j.savedId !== j.state.queue[j.state.index]?.id) { j.saved = Date.now(); j.savedId = j.state.queue[j.state.index]?.id; jamSave.run(j.code, j.host, j.hostName, JSON.stringify(j.state), j.at); }
    return { ok: true };
  });

  // guests may suggest a song; the host's player adds it to the queue
  api.post('/jam/:code/suggest', async (req, reply) => {
    const j = jams.get(String(req.params.code).toUpperCase());
    if (!j) return reply.code(404).send({ error: 'gone' });
    const t = tr(req.body?.track);
    if (!t) return reply.code(400).send({ error: 'track required' });
    j.members.get(j.host)?.streams.forEach((r) => send(r, 'suggest', { track: t, by: req.user.name }));
    return { ok: true };
  });

  api.post('/jam/:code/leave', async (req) => {
    const j = jams.get(String(req.params.code).toUpperCase());
    if (!j) return { ok: true };
    if (j.host === req.user.id) { end(j, 'ended'); return { ok: true }; }
    const m = j.members.get(req.user.id);
    if (m) { for (const r of m.streams) { try { r.end(); } catch { /* closed */ } } j.members.delete(req.user.id); each(j, (r) => send(r, 'members', memberList(j))); }
    return { ok: true };
  });
}
