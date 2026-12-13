// Account self-service: change name/password, e-mail for automatic reset, admin reset. Mail needs SMTP_URL + MAIL_FROM (optional).
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { db } from './db.js';
import { hashPw, checkPw, createSession } from './auth.js';

const PUBLIC = () => (process.env.PUBLIC_URL || '').replace(/\/$/, '');
export const mailReady = () => !!process.env.SMTP_URL && !!process.env.MAIL_FROM && !!PUBLIC();
const transporter = () => nodemailer.createTransport(process.env.SMTP_URL);
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

db.exec(`CREATE TABLE IF NOT EXISTS tokens(id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, exp INTEGER NOT NULL, data TEXT)`);
for (const [col, type] of [['email', 'TEXT'], ['email_verified', 'INTEGER NOT NULL DEFAULT 0'], ['must_change', 'INTEGER NOT NULL DEFAULT 0']]) {
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${type}`);
}
setInterval(() => db.prepare('DELETE FROM tokens WHERE exp < ?').run(Date.now()), 600e3).unref();

function makeToken(userId, kind, ttlMs, data = null) {
  const raw = crypto.randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM tokens WHERE user_id=? AND kind=?').run(userId, kind); // only the newest link works
  db.prepare('INSERT INTO tokens(id,user_id,kind,exp,data) VALUES(?,?,?,?,?)').run(sha(raw), userId, kind, Date.now() + ttlMs, data);
  return raw;
}
function useToken(raw, kind) { // single use
  const row = db.prepare('SELECT * FROM tokens WHERE id=? AND kind=?').get(sha(String(raw || '').slice(0, 100)), kind);
  if (!row) return null;
  db.prepare('DELETE FROM tokens WHERE id=?').run(row.id);
  return row.exp > Date.now() ? row : null;
}

async function send(to, subject, text) {
  await transporter().sendMail({ from: process.env.MAIL_FROM, to, subject, text });
}

const validName = (n) => typeof n === 'string' && n.trim().length >= 3 && n.trim().length <= 40 && n.trim() === n && !/[\u0000-\u001f<>]/.test(n);
const validPw = (p) => typeof p === 'string' && p.length >= 10 && p.length <= 200;
const tempPassword = () => crypto.randomBytes(12).toString('base64url').replace(/[-_]/g, 'x').slice(0, 16);

function setPassword(userId, pw, mustChange = 0) {
  const { salt, hash } = hashPw(pw);
  db.prepare('UPDATE users SET salt=?, hash=?, must_change=? WHERE id=?').run(salt, hash, mustChange, userId);
}

const asked = new Map(); // identifier -> timestamps (3 reset mails per hour)

// ---------------------------------------------------------------- public (not signed in)
export function publicAccountRoutes(app, audit) {
  app.post('/api/auth/forgot', async (req) => {
    const id = String(req.body?.identifier || '').trim().slice(0, 190).toLowerCase();
    const recent = (asked.get(id) || []).filter((t) => Date.now() - t < 3600e3);
    asked.set(id, [...recent, Date.now()]);
    if (id && recent.length < 3 && mailReady()) {
      const u = db.prepare('SELECT id, name, email FROM users WHERE email_verified=1 AND (lower(name)=? OR lower(email)=?)').get(id, id);
      if (u) {
        const token = makeToken(u.id, 'reset', 3600e3);
        audit('reset_mail', req, { user: u.name });
        send(u.email, 'Auralis: Passwort zurücksetzen / reset your password',
          `Hallo ${u.name},\n\nmit diesem Link legst du ein neues Passwort fest (1 Stunde gültig, einmal nutzbar):\n${PUBLIC()}/reset?token=${token}\n\nDu hast das nicht angefordert? Dann ignoriere diese Mail.\n\n---\nHi ${u.name}, use the link above to set a new password (valid for 1 hour, single use). If you did not ask for this, ignore this mail.`).catch(() => {});
      }
    }
    return { ok: true }; // always the same answer: no hint whether the account exists
  });

  app.post('/api/auth/reset', async (req, reply) => {
    const { token, password } = req.body || {};
    if (!validPw(password)) return reply.code(400).send({ error: 'password too short (min 10)' });
    const t = useToken(token, 'reset');
    if (!t) return reply.code(400).send({ error: 'link invalid or expired' });
    setPassword(t.user_id, password, 0);
    db.prepare('UPDATE users SET email_verified=1 WHERE id=? AND email IS NOT NULL').run(t.user_id); // reached the mailbox: it is theirs
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(t.user_id); // sign out everywhere
    audit('password_reset', req, { userId: t.user_id });
    return { ok: true };
  });

  app.get('/api/auth/verify-email', async (req, reply) => {
    const t = useToken(req.query.token, 'verify');
    if (t) db.prepare('UPDATE users SET email_verified=1 WHERE id=? AND lower(email)=?').run(t.user_id, String(t.data || '').toLowerCase());
    return reply.redirect(t ? '/settings?emailVerified=1' : '/settings?emailVerified=0');
  });
}

// ---------------------------------------------------------------- signed in
export function accountRoutes(api, { adminOnly, audit }) {
  api.get('/account', async (req) => {
    const u = db.prepare('SELECT name, email, email_verified, must_change FROM users WHERE id=?').get(req.user.id);
    return { name: u.name, email: u.email, emailVerified: !!u.email_verified, mustChange: !!u.must_change, mailReady: mailReady() };
  });

  api.post('/account/password', async (req, reply) => {
    const { current, password } = req.body || {};
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
    if (!u.must_change && !checkPw(String(current || ''), u.salt, u.hash)) return reply.code(403).send({ error: 'current password is wrong' }); // forced change after an admin reset needs no old password
    if (!validPw(password)) return reply.code(400).send({ error: 'password too short (min 10)' });
    setPassword(u.id, password, 0);
    db.prepare('DELETE FROM sessions WHERE user_id=? AND id != ?').run(u.id, req.user.session); // other devices must sign in again
    audit('password_changed', req, { user: u.name });
    return { ok: true };
  });

  api.post('/account/username', async (req, reply) => {
    const { name, password } = req.body || {};
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
    if (!checkPw(String(password || ''), u.salt, u.hash)) return reply.code(403).send({ error: 'password is wrong' });
    if (!validName(name)) return reply.code(400).send({ error: 'name must be 3-40 characters' });
    if (db.prepare('SELECT 1 FROM users WHERE lower(name)=lower(?) AND id != ?').get(name, u.id)) return reply.code(409).send({ error: 'name is taken' });
    db.prepare('UPDATE users SET name=? WHERE id=?').run(name, u.id);
    audit('username_changed', req, { from: u.name, to: name });
    return { ok: true, name };
  });

  api.post('/account/email', async (req, reply) => {
    const { email, password } = req.body || {};
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
    if (!checkPw(String(password || ''), u.salt, u.hash)) return reply.code(403).send({ error: 'password is wrong' });
    const mail = String(email || '').trim();
    if (!EMAIL.test(mail)) return reply.code(400).send({ error: 'invalid e-mail address' });
    if (db.prepare('SELECT 1 FROM users WHERE lower(email)=lower(?) AND id != ?').get(mail, u.id)) return reply.code(409).send({ error: 'e-mail already used' });
    db.prepare('UPDATE users SET email=?, email_verified=0 WHERE id=?').run(mail, u.id);
    let sent = false;
    if (mailReady()) {
      const token = makeToken(u.id, 'verify', 24 * 3600e3, mail);
      try { await send(mail, 'Auralis: E-Mail bestätigen / confirm your e-mail', `Bestätige deine E-Mail-Adresse:\n${PUBLIC()}/api/auth/verify-email?token=${token}\n\nConfirm your e-mail address with the link above.`); sent = true; } catch { /* shown below */ }
    }
    return { ok: true, verificationSent: sent, mailReady: mailReady() };
  });

  api.delete('/account/email', async (req) => { db.prepare('UPDATE users SET email=NULL, email_verified=0 WHERE id=?').run(req.user.id); return { ok: true }; });

  // ---- admin ----
  api.post('/users/:id/reset-password', { preHandler: adminOnly }, async (req, reply) => {
    const id = +req.params.id;
    if (id === req.user.id) return reply.code(400).send({ error: 'use "change password" for your own account' });
    const u = db.prepare('SELECT id, name FROM users WHERE id=?').get(id);
    if (!u) return reply.code(404).send({ error: 'not found' });
    const pw = tempPassword();
    setPassword(id, pw, 1); // must pick a new one at next sign-in
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
    audit('admin_reset_password', req, { by: req.user.name, user: u.name });
    return { password: pw };
  });

  api.post('/users/:id/send-reset', { preHandler: adminOnly }, async (req, reply) => {
    const u = db.prepare('SELECT id, name, email, email_verified FROM users WHERE id=?').get(+req.params.id);
    if (!u?.email || !u.email_verified) return reply.code(400).send({ error: 'user has no confirmed e-mail' });
    if (!mailReady()) return reply.code(503).send({ error: 'mail is not configured' });
    const token = makeToken(u.id, 'reset', 3600e3);
    try { await send(u.email, 'Auralis: Passwort zurücksetzen / reset your password', `Hallo ${u.name},\n\nein Admin hat dir einen Link zum Zurücksetzen geschickt (1 Stunde gültig):\n${PUBLIC()}/reset?token=${token}\n\nAn admin sent you a reset link (valid for 1 hour).`); } catch (e) { return reply.code(502).send({ error: `mail failed: ${e.message}` }); }
    audit('admin_send_reset', req, { by: req.user.name, user: u.name });
    return { ok: true };
  });
}
