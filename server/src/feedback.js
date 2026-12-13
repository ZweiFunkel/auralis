// Ideas and bug reports from users. Everyone can write and sees their own entries with the status; admins see all, answer and set the status.
import { db } from './db.js';
import { notify } from './notify.js';

db.exec(`CREATE TABLE IF NOT EXISTS feedback(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, page TEXT, ua TEXT,
  status TEXT NOT NULL DEFAULT 'open', reply TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS feedback_user ON feedback(user_id, created);`);

const KINDS = new Set(['idea', 'bug', 'other']);
const STATUS = new Set(['open', 'planned', 'done', 'declined']);
const LABEL = { open: 'offen', planned: 'geplant', done: 'erledigt', declined: 'abgelehnt' };

export function feedbackRoutes(api, { adminOnly }) {
  api.post('/feedback', async (req, reply) => {
    const b = req.body || {};
    const kind = KINDS.has(b.kind) ? b.kind : 'idea';
    const text = String(b.text || '').trim().slice(0, 2000);
    if (text.length < 5) return reply.code(400).send({ error: 'Bitte etwas mehr schreiben' });
    const today = db.prepare('SELECT COUNT(*) c FROM feedback WHERE user_id=? AND created>?').get(req.user.id, Date.now() - 864e5).c;
    if (today >= 20) return reply.code(429).send({ error: 'Heute schon viel geschickt, morgen gern wieder' });
    const now = Date.now();
    const id = db.prepare('INSERT INTO feedback(user_id,kind,text,page,ua,created,updated) VALUES(?,?,?,?,?,?,?)')
      .run(req.user.id, kind, text, String(b.page || '').slice(0, 200), String(req.headers['user-agent'] || '').slice(0, 200), now, now).lastInsertRowid;
    const who = db.prepare('SELECT name FROM users WHERE id=?').get(req.user.id)?.name || '?';
    for (const a of db.prepare("SELECT id FROM users WHERE role='admin' AND id<>?").all(req.user.id)) {
      notify(a.id, { type: 'feedback', title: `${kind === 'bug' ? 'Fehler' : kind === 'idea' ? 'Idee' : 'Feedback'} von ${who}`, body: text.slice(0, 140), link: '/feedback' });
    }
    return { ok: true, id };
  });
  api.get('/feedback/mine', async (req) => db.prepare('SELECT id, kind, text, status, reply, created FROM feedback WHERE user_id=? ORDER BY created DESC LIMIT 100').all(req.user.id));
  api.get('/feedback', { preHandler: adminOnly }, async () => db.prepare(
    'SELECT f.id, f.kind, f.text, f.page, f.ua, f.status, f.reply, f.created, u.name AS user FROM feedback f JOIN users u ON u.id=f.user_id ORDER BY (f.status=\'open\') DESC, f.created DESC LIMIT 300').all());
  api.put('/feedback/:id', { preHandler: adminOnly }, async (req, reply) => {
    const f = db.prepare('SELECT * FROM feedback WHERE id=?').get(+req.params.id);
    if (!f) return reply.code(404).send({ error: 'not found' });
    const status = STATUS.has(req.body?.status) ? req.body.status : f.status;
    const rep = req.body?.reply !== undefined ? String(req.body.reply).trim().slice(0, 1000) : f.reply;
    db.prepare('UPDATE feedback SET status=?, reply=?, updated=? WHERE id=?').run(status, rep || null, Date.now(), f.id);
    if (status !== f.status || (rep || null) !== f.reply) {
      notify(f.user_id, { type: 'feedback', title: `Dein ${f.kind === 'bug' ? 'Fehlerbericht' : 'Vorschlag'}: ${LABEL[status]}`, body: rep || f.text.slice(0, 100), link: '/feedback' });
    }
    return { ok: true };
  });
  api.delete('/feedback/:id', { preHandler: adminOnly }, async (req) => { db.prepare('DELETE FROM feedback WHERE id=?').run(+req.params.id); return { ok: true }; });
}
