// Not part of the public release. These stand-ins keep the rest of the server unchanged.
import { db } from './db.js';

try { db.exec(`CREATE TABLE IF NOT EXISTS youtube_jobs(
  video_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, artist TEXT NOT NULL, title TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued', error TEXT, ts INTEGER NOT NULL)`); } catch { /* exists */ }
try { db.exec('CREATE TABLE IF NOT EXISTS youtube_artists(artist TEXT PRIMARY KEY, picture TEXT NOT NULL)'); } catch { /* exists */ }
try { db.exec('CREATE TABLE IF NOT EXISTS youtube_seen(artist TEXT NOT NULL, video_id TEXT NOT NULL, PRIMARY KEY(artist, video_id))'); } catch { /* exists */ }
try { db.exec('CREATE TABLE IF NOT EXISTS youtube_auto(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, artist TEXT NOT NULL, PRIMARY KEY(user_id, artist))'); } catch { /* exists */ }
try { db.exec(`ALTER TABLE youtube_artists ADD COLUMN ${col}`); } catch { /* exists */ }

export function youtubeRoutes() {}
