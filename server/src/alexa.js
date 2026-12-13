// Alexa custom skill ("Auralis"): voice control + AudioPlayer streaming from your own library.
// Pairing (no OAuth): saying "Alexa, open Auralis" the first time gives a 6-digit code, enter it in Auralis > Settings > Alexa.
// Requirements: public HTTPS URL with a trusted certificate (PUBLIC_URL), ALEXA_SKILL_ID, ffmpeg for non-MP3 files.
import crypto, { X509Certificate } from 'node:crypto';
import tls from 'node:tls';
import { db } from './db.js';
import { createSession, sessionIdOf, scopedKey } from './auth.js';
import { norm } from './wanted.js';
import { echoPlayerEvent, echoLearnDevice } from './echo.js';

db.exec(`CREATE TABLE IF NOT EXISTS alexa_links(
  alexa_user TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, session TEXT NOT NULL, created INTEGER NOT NULL)`);

const SKILL_ID = process.env.ALEXA_SKILL_ID || '';
const SKIP_VERIFY = process.env.ALEXA_SKIP_VERIFY === '1';
const PUBLIC = () => (process.env.PUBLIC_URL || '').replace(/\/$/, '');

const pairing = new Map(); // code -> { alexaUser, exp }
const queues = new Map(); // queueId -> { userId, ids: [], loop }

// ---------- request verification (Amazon's rules) ----------
const certCache = new Map(); // url -> { chain: X509Certificate[], at }
const roots = tls.rootCertificates.map((p) => { try { return new X509Certificate(p); } catch { return null; } }).filter(Boolean);

async function loadChain(urlStr) {
  const u = new URL(urlStr);
  if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== 's3.amazonaws.com' || !u.pathname.startsWith('/echo.api/') || (u.port && u.port !== '443')) throw new Error('bad cert url');
  const c = certCache.get(urlStr);
  if (c && Date.now() - c.at < 3600e3) return c.chain;
  const pem = await (await fetch(urlStr, { signal: AbortSignal.timeout(8000) })).text();
  const chain = (pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || []).map((p) => new X509Certificate(p));
  if (!chain.length) throw new Error('no certs');
  const now = Date.now();
  for (const x of chain) if (new Date(x.validFrom) > now || new Date(x.validTo) < now) throw new Error('cert expired');
  if (!chain[0].subjectAltName?.includes('echo-api.amazon.com')) throw new Error('bad SAN');
  for (let i = 0; i < chain.length - 1; i++) if (!chain[i].checkIssued(chain[i + 1]) || !chain[i].verify(chain[i + 1].publicKey)) throw new Error('bad chain');
  const last = chain[chain.length - 1];
  if (!roots.some((r) => (last.checkIssued(r) && last.verify(r.publicKey)) || last.fingerprint256 === r.fingerprint256)) throw new Error('untrusted root');
  certCache.set(urlStr, { chain, at: Date.now() });
  return chain;
}

// every rejected request leaves one line in the service log with the reason
const fail = (reason) => { console.warn(JSON.stringify({ t: new Date().toISOString(), event: 'alexa_rejected', reason })); return false; };

async function verify(req) {
  const body = req.body;
  const appId = body?.session?.application?.applicationId || body?.context?.System?.application?.applicationId;
  if (SKIP_VERIFY) return SKILL_ID ? appId === SKILL_ID : true;
  if (!SKILL_ID) return fail('ALEXA_SKILL_ID is not set on the server');
  if (appId !== SKILL_ID) return fail(`skill id mismatch (request carries ${appId})`);
  if (Math.abs(Date.now() - Date.parse(body?.request?.timestamp)) > 150e3) return fail('request timestamp is off by more than 150 s');
  const sig = req.headers['signature-256'];
  const url = req.headers.signaturecertchainurl;
  if (!sig || !url) return fail('signature headers missing (not sent by Amazon)');
  try {
    const chain = await loadChain(url);
    return crypto.createVerify('RSA-SHA256').update(req.rawBody).verify(chain[0].publicKey, sig, 'base64') || fail('signature does not match the request body');
  } catch (e) { return fail(`signature check failed: ${e.message}`); }
}

// ---------- speech / directives ----------
const say = (text, { end = true, reprompt, directives } = {}) => ({
  version: '1.0',
  response: {
    outputSpeech: text ? { type: 'SSML', ssml: `<speak>${text}</speak>` } : undefined,
    reprompt: reprompt ? { outputSpeech: { type: 'PlainText', text: reprompt } } : undefined,
    directives, shouldEndSession: end,
  },
});
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function trackInfo(id) {
  return db.prepare('SELECT t.id, t.title, t.path, t.album_id, ar.name AS artist FROM tracks t JOIN artists ar ON ar.id=t.artist_id WHERE t.id=?').get(id);
}

function streamItem(link, qid, idx, offsetMs = 0) {
  const t = trackInfo(queues.get(qid).ids[idx]);
  if (!t) return null;
  const isMp3 = t.path.toLowerCase().endsWith('.mp3');
  const base = isMp3 ? 0 : Math.max(0, Math.round(offsetMs / 1000)); // seconds the stream starts at (non-mp3)
  const k = encodeURIComponent(scopedKey('s', t.id, link.session)); // valid for this one song only (the URL goes to Amazon)
  const host = PUBLIC();
  return {
    track: t,
    item: {
      stream: {
        url: `${host}/api/stream/${t.id}?k=${k}${isMp3 ? '' : `&q=alexa${base ? `&ss=${base}` : ''}`}`,
        token: base ? `${qid}:${idx}:${base}` : `${qid}:${idx}`, offsetInMilliseconds: isMp3 ? offsetMs : 0,
      },
      metadata: { title: t.title, subtitle: t.artist, art: t.album_id ? { sources: [{ url: `${host}/api/cover/${t.album_id}?k=${k}` }] } : undefined },
    },
  };
}

function play(link, qid, idx, { behavior = 'REPLACE_ALL', offsetMs = 0, prevToken, speech = true } = {}) {
  const s = streamItem(link, qid, idx, offsetMs);
  if (!s) return say('Dieser Titel ist nicht mehr verfügbar.');
  const item = s.item;
  if (prevToken) item.stream.expectedPreviousToken = prevToken;
  return say(speech ? `Ich spiele ${esc(s.track.title)} von ${esc(s.track.artist)}.` : undefined, {
    directives: [{ type: 'AudioPlayer.Play', playBehavior: behavior, audioItem: item }],
  });
}

// ---------- finding something to play ----------
function resolveQuery(userId, raw) {
  const q = norm(raw);
  if (!q) return null;
  const rows = (sql, ...p) => db.prepare(sql).all(...p).map((r) => r.id);
  if (/\b(lieblings|favorit|favourite|favorite|liked|gefallt|gefällt)/.test(q) || /\bmy (liked|favorite|favourite)/.test(q)) {
    const ids = rows('SELECT COALESCE(l.track_id,w.track_id) AS id FROM likes l LEFT JOIN wanted w ON w.id=l.wanted_id WHERE l.user_id=? ORDER BY l.ts DESC', userId).filter(Boolean);
    return ids.length ? { name: 'deine Lieblingssongs', ids } : null;
  }
  if (/\b(zufall|zufallig|shuffle|random|alles|meine musik|my music)\b/.test(q)) {
    return { name: 'deine Musik', ids: rows('SELECT id FROM tracks ORDER BY RANDOM() LIMIT 100') };
  }
  const best = (list, field) => list.find((x) => norm(x[field]) === q) || list.find((x) => norm(x[field]).includes(q)) || list.find((x) => q.includes(norm(x[field])) && norm(x[field]).length > 3);
  const pl = best(db.prepare('SELECT id, name FROM playlists WHERE user_id=?').all(userId), 'name');
  if (pl) {
    const ids = rows('SELECT COALESCE(pt.track_id,w.track_id) AS id FROM playlist_tracks pt LEFT JOIN wanted w ON w.id=pt.wanted_id WHERE pt.playlist_id=? ORDER BY pt.pos', pl.id).filter(Boolean);
    if (ids.length) return { name: `die Playlist ${pl.name}`, ids };
  }
  const al = best(db.prepare('SELECT id, title FROM albums').all(), 'title');
  if (al) return { name: `das Album ${al.title}`, ids: rows('SELECT id FROM tracks WHERE album_id=? ORDER BY disc_no, track_no, title', al.id) };
  const ar = best(db.prepare('SELECT id, name FROM artists').all(), 'name');
  if (ar) return { name: ar.name, ids: rows('SELECT id FROM tracks WHERE artist_id=? ORDER BY RANDOM() LIMIT 100', ar.id) };
  const tr = best(db.prepare('SELECT id, title FROM tracks').all(), 'title');
  if (tr) return { name: db.prepare('SELECT title FROM tracks WHERE id=?').get(tr.id).title, ids: [tr.id] };
  return null;
}

const pending = new Map(); // auralis user -> { qid, idx, offsetMs, exp }: queue prepared by the app for the next "open Auralis" of an Echo
export const setPending = (userId, p) => pending.set(userId, p);

export function newQueue(userId, ids) {
  const qid = crypto.randomBytes(6).toString('hex');
  if (queues.size > 300) queues.delete(queues.keys().next().value);
  queues.set(qid, { userId, ids });
  return qid;
}

const parseToken = (tok) => { const [qid, i, base] = String(tok || '').split(':'); return { qid, idx: +i, base: +base || 0 }; };
export const queueIds = (qid) => queues.get(qid)?.ids || null;

// ---------- main handler ----------
export async function handleAlexa(req, reply) {
  if (!(await verify(req))) return reply.code(400).send({ error: 'invalid request' });
  if (!PUBLIC().startsWith('https://')) return say('Auralis braucht eine öffentliche https Adresse. Bitte PUBLIC URL am Server setzen.');
  const b = req.body;
  const alexaUser = b.context?.System?.user?.userId || b.session?.user?.userId;
  const r = b.request || {};
  const link = db.prepare('SELECT * FROM alexa_links WHERE alexa_user=?').get(alexaUser);

  if (r.type === 'SessionEndedRequest') return { version: '1.0', response: {} };

  // audio events from the player
  if (r.type?.startsWith('AudioPlayer.')) {
    if (link) echoPlayerEvent(link.user_id, r.type, r.token, r.offsetInMilliseconds, b.context?.System?.device?.deviceId);
    if (r.type === 'AudioPlayer.PlaybackNearlyFinished' && link) {
      const { qid, idx } = parseToken(r.token);
      const q = queues.get(qid);
      if (q && idx + 1 < q.ids.length) return play(link, qid, idx + 1, { behavior: 'ENQUEUE', prevToken: r.token, speech: false });
    }
    return { version: '1.0', response: {} };
  }
  if (r.type === 'PlaybackController.NextCommandIssued' || r.type === 'PlaybackController.PreviousCommandIssued') {
    // hardware/remote buttons arrive here
    r.type = 'IntentRequest'; r.intent = { name: r.type.startsWith('PlaybackController.Next') ? 'AMAZON.NextIntent' : 'AMAZON.PreviousIntent' };
  }
  if (r.type === 'PlaybackController.PlayCommandIssued' || r.type === 'PlaybackController.PauseCommandIssued') {
    r.type = 'IntentRequest'; r.intent = { name: 'AMAZON.PauseIntent' };
  }

  // not linked yet: hand out a pairing code
  if (!link) {
    for (const [c, v] of pairing) if (v.exp < Date.now()) pairing.delete(c);
    let code = [...pairing.entries()].find(([, v]) => v.alexaUser === alexaUser)?.[0];
    if (!code) { code = String(crypto.randomInt(0, 1e6)).padStart(6, '0'); pairing.set(code, { alexaUser, exp: Date.now() + 10 * 60e3 }); }
    const spoken = code.split('').join(' ');
    return say(`Willkommen bei Auralis. Öffne die Auralis App, gehe zu Einstellungen, Alexa, und gib diesen Code ein: <say-as interpret-as="digits">${code}</say-as>. Ich wiederhole: ${spoken}. Danach sag einfach: Alexa, öffne Auralis.`);
  }

  const cur = parseToken(b.context?.AudioPlayer?.token);
  const offset = b.context?.AudioPlayer?.offsetInMilliseconds || 0;
  const name = r.intent?.name;

  if (r.type === 'LaunchRequest') {
    const p = pending.get(link.user_id);
    pending.delete(link.user_id);
    if (p?.serial) echoLearnDevice(b.context?.System?.device?.deviceId, p.serial);
    if (p && p.exp > Date.now() && queues.get(p.qid)) return play(link, p.qid, p.idx, { speech: false, offsetMs: p.offsetMs });
  }
  if (r.type === 'LaunchRequest') return say('Was soll ich spielen?', { end: false, reprompt: 'Sag zum Beispiel: spiele meine Lieblingssongs.' });

  switch (name) {
    case 'PlayMusicIntent': {
      const found = resolveQuery(link.user_id, r.intent.slots?.query?.value);
      if (!found || !found.ids.length) return say(`Dazu habe ich in deiner Bibliothek nichts gefunden.`, { end: false, reprompt: 'Was soll ich spielen?' });
      const qid = newQueue(link.user_id, found.ids);
      const s = streamItem(link, qid, 0);
      if (!s) return say('Dieser Titel ist nicht verfügbar.');
      return say(`Ich spiele ${esc(found.name)}.`, { directives: [{ type: 'AudioPlayer.Play', playBehavior: 'REPLACE_ALL', audioItem: s.item }] });
    }
    case 'AMAZON.NextIntent': {
      const q = queues.get(cur.qid);
      return q && cur.idx + 1 < q.ids.length ? play(link, cur.qid, cur.idx + 1, { speech: false }) : say('Das war der letzte Titel.');
    }
    case 'AMAZON.PreviousIntent': {
      const q = queues.get(cur.qid);
      return q && cur.idx > 0 ? play(link, cur.qid, cur.idx - 1, { speech: false }) : say('Das ist der erste Titel.');
    }
    case 'AMAZON.PauseIntent':
    case 'AMAZON.StopIntent':
    case 'AMAZON.CancelIntent':
      return say(undefined, { directives: [{ type: 'AudioPlayer.Stop' }] });
    case 'AMAZON.ResumeIntent':
      return queues.get(cur.qid) ? play(link, cur.qid, cur.idx, { offsetMs: cur.base * 1000 + offset, speech: false }) : say('Sag mir, was ich spielen soll.', { end: false });
    case 'AMAZON.StartOverIntent':
      return queues.get(cur.qid) ? play(link, cur.qid, cur.idx, { speech: false }) : say('Es läuft nichts.');
    case 'AMAZON.ShuffleOnIntent': {
      const q = queues.get(cur.qid);
      if (!q) return say('Es läuft nichts.');
      const ids = [...q.ids].sort(() => Math.random() - 0.5);
      return play(link, newQueue(link.user_id, ids), 0, { speech: false });
    }
    case 'AMAZON.HelpIntent':
      return say('Sag zum Beispiel: spiele Linkin Park, spiele das Album Meteora, spiele die Playlist Sport, oder spiele meine Lieblingssongs.', { end: false, reprompt: 'Was soll ich spielen?' });
    default:
      console.log(JSON.stringify({ t: new Date().toISOString(), event: 'alexa_unhandled', type: r.type, intent: name || null, slots: r.intent?.slots ? Object.keys(r.intent.slots) : null }));
      return say('Das habe ich nicht verstanden. Sag zum Beispiel: spiele meine Lieblingssongs.', { end: false, reprompt: 'Was soll ich spielen?' });
  }
}

// ---------- app side: link / unlink ----------
export function linkAlexa(userId, code) {
  const p = pairing.get(String(code).replace(/\s/g, ''));
  if (!p || p.exp < Date.now()) return false;
  pairing.delete(String(code).replace(/\s/g, ''));
  const session = sessionIdOf(createSession(userId, 'alexa')); // we only need the session id for media keys, never the token
  db.prepare('INSERT INTO alexa_links(alexa_user,user_id,session,created) VALUES(?,?,?,?) ON CONFLICT(alexa_user) DO UPDATE SET user_id=excluded.user_id, session=excluded.session, created=excluded.created')
    .run(p.alexaUser, userId, session, Date.now());
  return true;
}
export const listAlexa = (userId) => db.prepare('SELECT alexa_user AS id, created FROM alexa_links WHERE user_id=?').all(userId).map((r) => ({ id: crypto.createHash('sha256').update(r.id).digest('hex').slice(0, 10), created: r.created }));
export function unlinkAlexa(userId, shortId) {
  for (const r of db.prepare('SELECT alexa_user, session FROM alexa_links WHERE user_id=?').all(userId)) {
    if (crypto.createHash('sha256').update(r.alexa_user).digest('hex').slice(0, 10) === shortId) {
      db.prepare('DELETE FROM alexa_links WHERE alexa_user=?').run(r.alexa_user);
      db.prepare('DELETE FROM sessions WHERE id=?').run(r.session);
    }
  }
}
export const alexaReady = () => !!SKILL_ID && PUBLIC().startsWith('https://');
