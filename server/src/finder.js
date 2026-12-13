// Not part of the public release. These stand-ins keep the rest of the server unchanged.
import { db } from './db.js';

try { db.exec(`CREATE TABLE IF NOT EXISTS finder_try(wanted_id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, state TEXT NOT NULL, release TEXT)`); } catch { /* exists */ }
try { db.exec(`CREATE TABLE IF NOT EXISTS finder_req(key TEXT PRIMARY KEY, release TEXT, state TEXT NOT NULL, ts INTEGER NOT NULL)`); } catch { /* exists */ }
try { db.exec(`ALTER TABLE finder_req ADD COLUMN ${c} TEXT`); } catch { /* exists */ }
try { db.exec('CREATE TABLE IF NOT EXISTS finder_names(path TEXT PRIMARY KEY, artist TEXT NOT NULL, title TEXT NOT NULL, album TEXT)'); } catch { /* exists */ }
try { db.exec('CREATE TABLE IF NOT EXISTS upgrade_try(track_id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, state TEXT NOT NULL)'); } catch { /* exists */ }

export const finderStats = () => ({ last: null, ordered: 0, orders: [] });
export function startFinder() {}
