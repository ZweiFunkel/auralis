import crypto from 'node:crypto';
import { db, SECRET } from './db.js';

export const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) => ({
  salt,
  hash: crypto.scryptSync(pw, salt, 64).toString('hex'),
});

export const checkPw = (pw, salt, hash) => {
  const a = Buffer.from(crypto.scryptSync(pw, salt, 64).toString('hex'));
  const b = Buffer.from(hash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const hmac = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
// session ids are already SHA-256 hex: the first 16 chars identify the session and can be looked up through the primary-key index
const sidOf = (sessionId) => String(sessionId).slice(0, 16);

// Tokens are random 256-bit values handed to the client once; the DB only stores their SHA-256, so a leaked DB cannot be replayed.
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const sessionIdOf = (rawToken) => sha(rawToken);
const IDLE_MS = 365 * 86400e3; // stay signed in; only sign out after a year without use
const MAX_MS = 3650 * 86400e3; // no hard limit (the idle limit and logging out are enough)

db.prepare('DELETE FROM sessions WHERE length(id) != 64').run(); // sessions from before token hashing

const COMPANION_PATHS = ['/api/now-playing/stream', '/api/now-playing/status', '/api/me'];

export function createSession(userId, device, scope = null) {
  const raw = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO sessions(id,user_id,device,created,last,scope) VALUES(?,?,?,?,?,?)').run(sha(raw), userId, device || '', now, now, scope);
  return raw;
}

// Short-lived media key so <audio>/<img> can load without headers. Bound to the session, expires.
export function mediaKey(sessionId, ttlMs = 6 * 3600e3) {
  // the expiry snaps to 6 h steps: the key (and so every cover URL) stays the same across reloads, and the browser can keep its image cache. Valid for at least ttlMs.
  const STEP = 6 * 3600e3;
  const exp = ttlMs >= 3600e3 ? (Math.floor((Date.now() + ttlMs) / STEP) + 1) * STEP : Date.now() + ttlMs;
  const sid = sidOf(sessionId);
  return `${sid}.${exp}.${hmac(`${sid}.${exp}`)}`;
}

export function verifyMediaKey(key) {
  if (!key) return null;
  const [sid, exp, sig] = String(key).split('.');
  if (!sig || +exp < Date.now()) return null;
  const good = hmac(`${sid}.${exp}`);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  if (!/^[0-9a-f]{16}$/.test(sid)) return null;
  return db.prepare('SELECT id, user_id FROM sessions WHERE id >= ? AND id < ? LIMIT 1').get(sid, sid + 'g') || null;
}

// A key that works for ONE thing only (kind 'c' = one cover, 's' = one song stream). These go into URLs that leave the server (Discord presence, Alexa),
// so whoever reads them cannot use them for the rest of the library. Still bound to the session: logging out or a password change revokes them.
export function scopedKey(kind, id, sessionId, ttlMs = 12 * 3600e3) {
  const STEP = 6 * 3600e3;
  const exp = (Math.floor((Date.now() + ttlMs) / STEP) + 1) * STEP;
  const sid = sidOf(sessionId);
  const what = `${kind}${+id}`;
  return `${what}.${sid}.${exp}.${hmac(`${what}.${sid}.${exp}`)}`;
}

export function verifyScopedKey(key, kind, id) {
  const [what, sid, exp, sig] = String(key || '').split('.');
  if (!sig || what !== `${kind}${+id}` || +exp < Date.now() || !/^[0-9a-f]{16}$/.test(sid)) return null;
  const good = hmac(`${what}.${sid}.${exp}`);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  return db.prepare('SELECT id, user_id FROM sessions WHERE id >= ? AND id < ? LIMIT 1').get(sid, sid + 'g') || null;
}

export function authHook(req, reply, done) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7, 200) : null;
  const s = token && db.prepare('SELECT s.id, s.user_id, s.created, s.last, s.scope, u.role, u.name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=?').get(sha(token));
  const now = Date.now();
  if (s && (now - s.last > IDLE_MS || now - s.created > MAX_MS)) { db.prepare('DELETE FROM sessions WHERE id=?').run(s.id); reply.code(401).send({ error: 'unauthorized' }); return; }
  if (!s) { reply.code(401).send({ error: 'unauthorized' }); return; }
  if (now - s.last > 10 * 60e3) db.prepare('UPDATE sessions SET last=? WHERE id=?').run(now, s.id);
  // a companion token may only read the listening status (so a stolen PC token cannot touch the library or accounts)
  if (s.scope === 'companion' && !COMPANION_PATHS.includes(req.url.split('?')[0])) { reply.code(403).send({ error: 'token scope' }); return; }
  req.user = { id: s.user_id, role: s.role, name: s.name, session: s.id, scope: s.scope };
  done();
}

export const adminOnly = (req, reply, done) => {
  if (req.user?.role !== 'admin') { reply.code(403).send({ error: 'forbidden' }); return; }
  done();
};

export const leaseSig = (userId, deviceId, exp) => hmac(`lease.${userId}.${deviceId}.${exp}`);
