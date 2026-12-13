// Echo speakers as "Play on" devices (unofficial): Auralis talks to Alexa's web API with each user's OWN Amazon cookie (everybody sees only their own speakers).
// It lists the Echo devices and sends them text commands as if spoken ("öffne auralis"); the Auralis skill then streams the queue
// that was prepared for that moment. Not an official Amazon API: it can break when Amazon changes things.
import crypto from 'node:crypto';
import { db, SECRET, getSetting, setSetting } from './db.js';
import { newQueue, setPending, queueIds } from './alexa.js';
import { nameKey } from './util.js';

const KEY = crypto.createHash('sha256').update(`echo|${SECRET}`).digest();
const enc = (s) => { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', KEY, iv); const e = Buffer.concat([c.update(s, 'utf8'), c.final()]); return [iv, c.getAuthTag(), e].map((b) => b.toString('base64')).join('.'); };
const dec = (s) => { try { const [iv, tag, e] = s.split('.').map((x) => Buffer.from(x, 'base64')); const d = crypto.createDecipheriv('aes-256-gcm', KEY, iv); d.setAuthTag(tag); return Buffer.concat([d.update(e), d.final()]).toString('utf8'); } catch { return null; } };

const LOCALE = { de: 'de-DE', fr: 'fr-FR', it: 'it-IT', es: 'es-ES', 'co.uk': 'en-GB', com: 'en-US' };
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

db.exec('CREATE TABLE IF NOT EXISTS echo_accounts(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, cookie TEXT NOT NULL, domain TEXT NOT NULL)');
// until now there was one global cookie (the admin's): it belongs to the first admin
{
  const old = getSetting('amazon_cookie', '');
  const admin = db.prepare("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1").get();
  if (old && admin && !db.prepare('SELECT 1 FROM echo_accounts LIMIT 1').get()) {
    db.prepare('INSERT INTO echo_accounts(user_id,cookie,domain) VALUES(?,?,?)').run(admin.id, old, getSetting('amazon_domain', 'amazon.de'));
    setSetting('amazon_cookie', '');
  }
}
const accts = new Map(); // userId -> { devCache, csrf, status }: in-memory state per account
const acct = (uid) => { let a = accts.get(uid); if (!a) { a = { devCache: { at: 0, list: [] }, csrf: null, status: { error: null, checked: 0 } }; accts.set(uid, a); } return a; };
const echoVol = new Map(); // serial -> last volume set from the app (0..1): Alexa does not report it back
export const echoState = new Map(); // serial -> { uid, qid, queue(tracks), index, playing, startedAt, pos0 }
let broadcastFn = () => {};
export const setEchoBroadcast = (fn) => { broadcastFn = fn; };

function creds(uid) {
  const row = uid != null && db.prepare('SELECT cookie, domain FROM echo_accounts WHERE user_id=?').get(uid);
  const cookie = row && dec(row.cookie);
  return cookie ? { cookie, domain: row.domain } : null;
}
const saveCreds = (uid, cookie, domain) => db.prepare('INSERT INTO echo_accounts(user_id,cookie,domain) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET cookie=excluded.cookie, domain=excluded.domain').run(uid, enc(cookie), domain);
const configured = (uid) => !!creds(uid);

// Amazon rotates the session tokens in its Set-Cookie headers. Keeping them is what makes the login last (the old copy expires).
function mergeCookies(cookie, headers) {
  const jar = new Map(cookie.split(/;\s*/).filter(Boolean).map((x) => { const i = x.indexOf('='); return [x.slice(0, i), x.slice(i + 1)]; }));
  let changed = false;
  for (const h of headers) {
    const [pair, ...attrs] = h.split(';').map((x) => x.trim());
    const i = pair.indexOf('=');
    if (i < 1) continue;
    const name = pair.slice(0, i), val = pair.slice(i + 1);
    const gone = !val || val === '""' || attrs.some((a) => /^max-age=0$/i.test(a) || (/^expires=/i.test(a) && Date.parse(a.slice(8)) < Date.now()));
    if (gone) continue; // Amazon clears cookies that way when it logs out: never trade a working copy for a blank one
    if (jar.get(name) !== val) { jar.set(name, val); changed = true; }
  }
  return changed ? [...jar].map(([k, v]) => `${k}=${v}`).join('; ') : null;
}

async function call(uid, path, { method = 'GET', body, c = creds(uid) } = {}) {
  if (!c) throw new Error('not configured');
  const A = acct(uid);
  let cookie = c.cookie;
  let csrf = /(?:^|;\s*)csrf=([^;]+)/.exec(cookie)?.[1] || A.csrf;
  if (!csrf) { // Amazon hands out the csrf cookie on the first API call
    const r = await fetch(`https://alexa.${c.domain}/api/language`, { headers: { Cookie: cookie, 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(10000), redirect: 'manual' });
    const got = (r.headers.getSetCookie?.() || []).map((x) => x.split(';')[0]).find((x) => x.startsWith('csrf='));
    csrf = got?.slice(5) || null;
    A.csrf = csrf;
  }
  if (csrf && !/(?:^|;\s*)csrf=/.test(cookie)) cookie += `; csrf=${csrf}`;
  const r = await fetch(`https://alexa.${c.domain}${path}`, {
    method, redirect: 'manual', signal: AbortSignal.timeout(12000),
    headers: { Cookie: cookie, 'User-Agent': UA, Accept: 'application/json', 'Content-Type': 'application/json; charset=UTF-8', Referer: `https://alexa.${c.domain}/spa/index.html`, Origin: `https://alexa.${c.domain}`, ...(csrf ? { csrf } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.ok) { // keep the refreshed session cookies (only for the stored login, not for a cookie that is just being tested)
    const fresh = mergeCookies(c.cookie, r.headers.getSetCookie?.() || []);
    if (fresh && c.cookie === creds(uid)?.cookie) saveCreds(uid, fresh, c.domain);
  }
  if (r.status >= 300 && r.status < 400) throw Object.assign(new Error('Amazon fragt nach dem Login: der Cookie ist abgelaufen oder falsch'), { status: 401 });
  if (r.status === 401 || r.status === 403) throw Object.assign(new Error('Amazon hat den Cookie abgelehnt (abgelaufen?)'), { status: 401 });
  if (!r.ok) throw new Error(`Amazon antwortet ${r.status}`);
  const t = await r.text();
  try { return JSON.parse(t); } catch { return t ? { raw: t.slice(0, 80) } : {}; }
}

export async function echoList(uid, force = false) {
  if (!configured(uid)) return [];
  const A = acct(uid);
  if (!force && Date.now() - A.devCache.at < 10 * 60e3) return A.devCache.list;
  try {
    const j = await call(uid, '/api/devices-v2/device?cached=false');
    const list = (j.devices || [])
      .filter((d) => (d.capabilities || []).includes('AUDIO_PLAYER') && d.deviceFamily !== 'UNKNOWN' && d.serialNumber)
      .map((d) => ({ serial: d.serialNumber, type: d.deviceType, name: d.accountName, family: d.deviceFamily, customer: d.deviceOwnerCustomerId, online: !!d.online }));
    A.devCache = { at: Date.now(), list };
    A.status.error = null; A.status.checked = Date.now();
    return list;
  } catch (err) {
    A.status.error = err.message; A.status.checked = Date.now();
    A.devCache = { at: Date.now() - 8 * 60e3, list: [] }; // retry in ~2 min
    return [];
  }
}

const find = async (uid, serial) => (await echoList(uid)).find((d) => d.serial === serial);

async function textCommand(uid, dev, text) {
  const c = creds(uid);
  const locale = LOCALE[c.domain.replace(/^amazon\./, '')] || 'de-DE';
  const seq = {
    '@type': 'com.amazon.alexa.behaviors.model.Sequence',
    startNode: {
      '@type': 'com.amazon.alexa.behaviors.model.OpaquePayloadOperationNode', type: 'Alexa.TextCommand', skillId: 'amzn1.ask.1p.tellalexa',
      operationPayload: { deviceType: dev.type, deviceSerialNumber: dev.serial, locale, customerId: dev.customer, text },
    },
  };
  await call(uid, '/api/behaviors/preview', { method: 'POST', body: { behaviorId: 'PREVIEW', sequenceJson: JSON.stringify(seq), status: 'ENABLED' } });
}

// ---------- what the Connect list shows ----------
export function echoViews(uid) {
  if (!configured(uid)) return [];
  return acct(uid).devCache.list.filter((d) => d.online).map((d) => {
    const st = echoState.get(d.serial);
    const t = st?.queue?.[st.index] || null;
    const pos = st ? (st.pos0 || 0) + (st.playing ? (Date.now() - st.startedAt) / 1000 : 0) : 0;
    return {
      id: `echo:${d.serial}`, name: d.family === 'WHA' ? `${d.name} (Gruppe: mehrere Lautsprecher)` : `${d.name} (Echo)`, kind: 'echo', playing: !!st?.playing, track: t ? { id: t.id, title: t.title, artist: t.artist, artist_id: t.artist_id, album_id: t.album_id, album: t.album, duration: t.duration, format: t.format, bitrate: t.bitrate, sample_rate: t.sample_rate, bit_depth: t.bit_depth, lossless: t.lossless } : null,
      pos, dur: t?.duration || 0, volume: echoVol.get(d.serial) ?? null, at: Date.now(),
    };
  });
}

// ---------- what an Echo is playing right now (asked from Amazon, so music started by voice shows up too) ----------
let activeUsers = () => [];
export const setEchoActive = (fn) => { activeUsers = fn; }; // -> ids of the users that have the app open
const trackByTitle = db.prepare('SELECT t.id, t.title, t.album_id, t.artist_id, t.duration, t.format, t.bitrate, t.sample_rate, t.bit_depth, t.lossless, ar.name AS artist, al.title AS album FROM tracks t JOIN artists ar ON ar.id=t.artist_id JOIN albums al ON al.id=t.album_id WHERE lower(t.title)=lower(?) LIMIT 30');

async function npInfo(uid, dev) {
  const j = await call(uid, `/api/np/player?deviceSerialNumber=${encodeURIComponent(dev.serial)}&deviceType=${encodeURIComponent(dev.type)}&screenWidth=1170`);
  return j.playerInfo || null;
}

function trackFromInfo(info) {
  const title = info.infoText?.title, artist = info.infoText?.subText1 || '';
  const cands = title ? trackByTitle.all(String(title)) : [];
  return cands.find((t) => nameKey(artist) && (nameKey(t.artist) === nameKey(artist) || nameKey(artist).includes(nameKey(t.artist)) || nameKey(t.artist).includes(nameKey(artist)))) || (cands.length === 1 ? cands[0] : null);
}

// true when something the app shows changed
function applyNp(uid, d, info) {
  let changed = false;
  const vol = info.volume?.volume;
  if (typeof vol === 'number') { const v = Math.round(vol) / 100; if (echoVol.get(d.serial) !== v) { echoVol.set(d.serial, v); changed = true; } }
  const st = echoState.get(d.serial);
  if (!info.state) return changed;
  const ours = /auralis/i.test(String(info.provider?.providerName || ''));
  const playing = info.state === 'PLAYING';
  if (!ours) { // something else (or nothing) plays: what we remembered is over
    if (st?.playing) { st.pos0 += (Date.now() - st.startedAt) / 1000; st.playing = false; changed = true; }
    return changed;
  }
  const title = info.infoText?.title, artist = info.infoText?.subText1 || '';
  const cands = title ? trackByTitle.all(String(title)) : [];
  const track = cands.find((t) => nameKey(artist) && (nameKey(t.artist) === nameKey(artist) || nameKey(artist).includes(nameKey(t.artist)) || nameKey(t.artist).includes(nameKey(artist)))) || (cands.length === 1 ? cands[0] : null);
  if (!track) return changed;
  const pos = +info.progress?.mediaProgress || 0;
  const cur = st?.queue?.[st.index];
  if (st && cur?.id === track.id) {
    const expect = st.pos0 + (st.playing ? (Date.now() - st.startedAt) / 1000 : 0);
    if (st.playing !== playing || Math.abs(expect - pos) > 4) { st.playing = playing; st.pos0 = pos; st.startedAt = Date.now(); changed = true; }
    return changed;
  }
  const at = st?.queue?.findIndex((t) => t.id === track.id) ?? -1;
  if (st && at >= 0) { st.index = at; } else { // started by voice (or the queue is not ours): show this track alone
    echoState.set(d.serial, { uid, qid: st?.qid || null, queue: [track], index: 0, playing, startedAt: Date.now(), pos0: pos });
    return true;
  }
  st.playing = playing; st.pos0 = pos; st.startedAt = Date.now();
  return true;
}

// raw answer of Amazon for every online Echo (diagnosis)
export async function echoNow(uid) {
  const out = [];
  for (const d of (await echoList(uid)).filter((x) => x.online)) out.push({ name: d.name, info: await npInfo(uid, d).catch((err) => ({ error: err.message })) });
  return out;
}

let polling = false;
export async function pollEchos() {
  if (polling) return;
  polling = true;
  try {
    for (const uid of activeUsers().filter(configured)) {
      let changed = false;
      for (const d of (await echoList(uid)).filter((x) => x.online)) {
        const info = await npInfo(uid, d).catch(() => null);
        if (info) changed = applyNp(uid, d, info) || changed;
      }
      if (changed) broadcastFn(uid);
    }
  } finally { polling = false; }
}

// ---------- actions from the app ----------
export async function echoStart(userId, serial, s) {
  const dev = await find(userId, serial);
  if (!dev) throw new Error('echo not found');
  const queue = s.queue.filter((t) => t && t.id);
  const qid = newQueue(userId, queue.map((t) => t.id));
  const index = Math.min(Math.max(+s.index || 0, 0), queue.length - 1);
  setPending(userId, { qid, idx: index, offsetMs: Math.round((+s.pos || 0) * 1000), exp: Date.now() + 90e3, serial });
  echoState.set(serial, { uid: userId, qid, queue, index, playing: true, startedAt: Date.now(), pos0: +s.pos || 0 });
  await textCommand(userId, dev, 'öffne auralis');
  broadcastFn(userId);
}

const WORDS = { pause: 'stopp', resume: 'weiter', next: 'nächster titel', prev: 'vorheriger titel' };
export async function echoCmd(userId, serial, cmd, data = {}) {
  const dev = await find(userId, serial);
  if (!dev) throw new Error('echo not found');
  const st = echoState.get(serial);
  let text = null;
  if (cmd === 'pause') text = WORDS.pause;
  else if (cmd === 'play') text = WORDS.resume;
  else if (cmd === 'toggle') text = st?.playing ? WORDS.pause : WORDS.resume;
  else if (cmd === 'next') text = WORDS.next;
  else if (cmd === 'prev') text = WORDS.prev;
  else if (cmd === 'volume') { const v = Math.min(1, Math.max(0, +data.volume || 0)); text = `lautstärke ${Math.round(v * 10)}`; echoVol.set(serial, Math.round(v * 10) / 10); }
  if (!text) return;
  await textCommand(userId, dev, text);
  if (cmd === 'volume') broadcastFn(userId);
  if (st) { // optimistic; the skill's player events correct it a moment later
    if (cmd === 'pause' || (cmd === 'toggle' && st.playing)) { st.pos0 += (Date.now() - st.startedAt) / 1000; st.playing = false; } else if (cmd === 'play' || cmd === 'toggle') { st.playing = true; st.startedAt = Date.now(); }
    broadcastFn(st.uid);
  }
}

// "play here": take the queue and the position from the Echo and stop it
export async function echoHandoff(userId, serial) {
  const dev = await find(userId, serial);
  let st = echoState.get(serial);
  const wasPlaying = !!st?.playing;
  const tick = st?.stopTick || 0;
  if (dev) await textCommand(userId, dev, WORDS.pause).catch(() => {}); // always stop the speaker (also when started by voice)
  // the Echo reports "stopped" with the exact position: wait a moment for that report
  for (let i = 0; i < 24 && st && (st.stopTick || 0) === tick; i++) await new Promise((r) => setTimeout(r, 150));
  st = echoState.get(serial) || st;
  let out = null;
  if (st?.queue?.length) {
    const exact = (st.stopTick || 0) > tick;
    const pos = exact ? st.pos0 : (st.pos0 || 0) + (st.playing ? (Date.now() - st.startedAt) / 1000 : 0);
    out = { queue: st.queue, index: st.index, pos, playing: wasPlaying || st.playing };
    st.playing = false; st.pos0 = pos;
  }
  console.log(JSON.stringify({ t: new Date().toISOString(), event: 'echo_handoff', tracked: !!st, adopted: !!out, wasPlaying, pos: out?.pos ?? null }));
  broadcastFn(userId);
  return out;
}

// Alexa's own device id (what the skill sees) -> serial number (what the device list has): learned when the app starts music on an Echo
const devMap = () => { try { return JSON.parse(getSetting('echo_devmap', '{}')); } catch { return {}; } };
export function echoLearnDevice(deviceId, serial) {
  if (!deviceId || !serial) return;
  const m = devMap();
  if (m[deviceId] !== serial) { m[deviceId] = serial; setSetting('echo_devmap', JSON.stringify(m)); }
}
const trackById = db.prepare('SELECT t.id, t.title, t.album_id, t.artist_id, t.duration, t.format, t.bitrate, t.sample_rate, t.bit_depth, t.lossless, ar.name AS artist, al.title AS album FROM tracks t JOIN artists ar ON ar.id=t.artist_id JOIN albums al ON al.id=t.album_id WHERE t.id=?');

// the skill reports what the Echo's player does (called from alexa.js)
export function echoPlayerEvent(userId, type, token, offsetMs, deviceId) {
  const [qid, i, baseSec] = String(token || '').split(':');
  const at = (+baseSec || 0) + (+offsetMs || 0) / 1000; // position in the song (non-mp3 streams start at 'base')
  let serial = [...echoState.entries()].find(([, x]) => x.uid === userId && x.qid === qid)?.[0];
  if (!serial && deviceId) { // started by voice on an Echo we know: show it as well
    const s = devMap()[deviceId], ids = queueIds(qid);
    if (s && ids) {
      const queue = ids.map((id) => trackById.get(id)).filter(Boolean);
      if (queue.length) { echoState.set(s, { uid: userId, qid, queue, index: Math.min(+i || 0, queue.length - 1), playing: false, startedAt: Date.now(), pos0: 0 }); serial = s; }
    }
  }
  const st = serial && echoState.get(serial);
  if (!st) return;
  if (type === 'AudioPlayer.PlaybackStarted') { st.index = Math.min(+i || 0, st.queue.length - 1); st.playing = true; st.startedAt = Date.now(); st.pos0 = at; }
  else if (type === 'AudioPlayer.PlaybackStopped' || type === 'AudioPlayer.PlaybackFailed') {
    st.pos0 = offsetMs != null ? at : st.pos0 + (st.playing ? (Date.now() - st.startedAt) / 1000 : 0);
    st.playing = false; st.stopTick = (st.stopTick || 0) + 1;
  } else if (type === 'AudioPlayer.PlaybackFinished' && +i >= st.queue.length - 1) { st.playing = false; st.stopTick = (st.stopTick || 0) + 1; }
  else return;
  broadcastFn(userId);
}

// ---------- every user connects their own Amazon account ----------
export function echoRoutes(api) {
  // a request every 30 minutes per account keeps the Amazon session alive and stores its refreshed cookies (also picks the Echos up after a restart)
  const all = () => db.prepare('SELECT user_id FROM echo_accounts').all().map((r) => r.user_id);
  setTimeout(() => all().forEach((u) => echoList(u, true).catch(() => {})), 20e3);
  setInterval(() => all().forEach((u) => echoList(u, true).catch(() => {})), 30 * 60e3);
  setInterval(() => pollEchos().catch(() => {}), 8e3); // only for users that have the app open
  api.get('/me/amazon/now', async (req) => echoNow(req.user.id));
  api.get('/me/amazon', async (req) => {
    const uid = req.user.id, c = creds(uid), A = acct(uid);
    if (c && !A.devCache.at) await echoList(uid);
    return { configured: !!c, domain: c?.domain || 'amazon.de', error: A.status.error, devices: A.devCache.list.map((d) => ({ name: d.name, online: d.online })) };
  });
  api.put('/me/amazon', async (req, reply) => {
    const uid = req.user.id;
    const domain = String(req.body?.domain || 'amazon.de').trim().toLowerCase();
    // accepts the bare value, a "cookie: ..." line, or a whole "Copy as cURL" command
    let cookie = String(req.body?.cookie || '').trim();
    const curl = /(?:-b|--cookie)\s+(['"])([\s\S]*?)\1/.exec(cookie) || /-H\s+(['"])\s*cookie:\s*([\s\S]*?)\1/i.exec(cookie);
    if (curl) cookie = curl[2];
    else if (/\t/.test(cookie)) { // rows copied from DevTools > Application > Cookies: name <tab> value <tab> domain ...
      const seen = new Map();
      for (const line of cookie.split(/\r?\n/)) {
        const [n, v, dom] = line.split('\t');
        if (!n || v === undefined || /^name$/i.test(n.trim())) continue;
        if (dom && !/amazon\./i.test(dom)) continue;
        seen.set(n.trim(), v.trim());
      }
      cookie = [...seen].map(([n, v]) => `${n}=${v}`).join('; ');
    }
    cookie = cookie.replace(/^\s*cookie:\s*/im, '').replace(/\s*[\r\n]+\s*/g, '').trim();
    if (!/^amazon\.[a-z.]{2,6}$/.test(domain)) return reply.code(400).send({ error: 'domain?' });
    if (cookie.length < 200 || /[^\x20-\x7e]/.test(cookie)) return reply.code(400).send({ error: 'Das sieht nicht wie ein vollständiger Cookie aus (er ist sehr lang).' });
    acct(uid).csrf = null;
    try {
      const j = await call(uid, '/api/devices-v2/device?cached=false', { c: { cookie, domain } });
      if (!Array.isArray(j.devices)) throw new Error('Amazon hat keine Geräteliste geliefert');
    } catch (err) { return reply.code(400).send({ error: err.message }); }
    saveCreds(uid, cookie, domain);
    const list = await echoList(uid, true);
    broadcastFn(uid);
    return { ok: true, devices: list.length };
  });
  api.delete('/me/amazon', async (req) => {
    const uid = req.user.id;
    db.prepare('DELETE FROM echo_accounts WHERE user_id=?').run(uid);
    accts.delete(uid);
    for (const [serial, st] of echoState) if (st.uid === uid) echoState.delete(serial);
    broadcastFn(uid);
    return { ok: true };
  });
}
