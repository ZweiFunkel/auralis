// Mashups are not part of the public release.
import { db } from './db.js';

try { db.exec(`CREATE TABLE IF NOT EXISTS mashups(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, tracks TEXT NOT NULL, title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued', note TEXT, track_id INTEGER, created INTEGER NOT NULL, updated INTEGER NOT NULL)`); } catch { /* exists */ }
try { db.exec('ALTER TABLE mashups ADD COLUMN worker INTEGER'); } catch { /* exists */ }

export function mashupRoutes() {}
