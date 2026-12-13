// an admin deletes songs by hand: the file goes into a bin on the same drive (kept 7 days), the library entry goes at once, no scan needed
import fs from 'node:fs';
import path from 'node:path';
import { db, UPLOAD_DIR } from './db.js';

db.exec('CREATE TABLE IF NOT EXISTS ignored_files(path TEXT PRIMARY KEY)');
const BIN = path.join(UPLOAD_DIR, '.auralis-trash'); // a dot folder: neither the watcher nor the library check looks into it

export function toBin(file) {
  if (!fs.existsSync(file)) return true;
  try {
    fs.mkdirSync(BIN, { recursive: true });
    const dest = path.join(BIN, `${Date.now()}-${path.basename(file)}`);
    try { fs.renameSync(file, dest); } catch (e) {
      if (e.code !== 'EXDEV') throw e;
      fs.writeFileSync(dest, fs.readFileSync(file)); // the sandbox blocks copy_file, so plain read and write
      try { fs.unlinkSync(file); } catch (e2) { fs.rmSync(dest, { force: true }); throw e2; }
    }
    const now = new Date(); try { fs.utimesSync(dest, now, now); } catch { /* the 7 days then count from the file date */ }
    return true;
  } catch (e) { console.warn(JSON.stringify({ t: new Date().toISOString(), event: 'delete_file_failed', file, error: e.message })); return false; }
}

export function removeTracks(ids) {
  const get = db.prepare('SELECT id, path FROM tracks WHERE id=?');
  const res = { removed: 0, kept: 0 };
  for (const id of ids) {
    const t = get.get(id);
    if (!t) continue;
    // no right to remove the file: it disappears from the library all the same and the next check must not bring it back
    if (!toBin(t.path)) { db.prepare('INSERT OR IGNORE INTO ignored_files(path) VALUES(?)').run(t.path); res.kept++; }
    db.transaction(() => {
      db.prepare('DELETE FROM wanted WHERE track_id=?').run(t.id); // otherwise it would count as missing and be fetched again
      db.prepare('DELETE FROM tracks WHERE id=?').run(t.id);
    })();
    res.removed++;
  }
  db.prepare('DELETE FROM albums WHERE id NOT IN (SELECT DISTINCT album_id FROM tracks)').run();
  return res;
}

function purge() {
  try {
    const cut = Date.now() - 7 * 86400e3;
    for (const f of fs.readdirSync(BIN)) {
      const p = path.join(BIN, f);
      try { if (fs.statSync(p).mtimeMs < cut) fs.rmSync(p, { force: true }); } catch { /* next time */ }
    }
  } catch { /* no bin yet */ }
}
setTimeout(purge, 5 * 60e3).unref();
setInterval(purge, 24 * 3600e3).unref();
