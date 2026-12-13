// Fetching music videos is not part of the public release. Videos already in the table can still be played.
import { db } from './db.js';

try { db.exec(`CREATE TABLE IF NOT EXISTS videos(
  id INTEGER PRIMARY KEY, src TEXT UNIQUE NOT NULL, track_id INTEGER, out TEXT, status TEXT NOT NULL, dur REAL, w INTEGER, h INTEGER,
  vcodec TEXT, pix TEXT, note TEXT, added INTEGER NOT NULL)`); } catch { /* exists */ }
try { db.exec('CREATE INDEX IF NOT EXISTS videos_track ON videos(track_id)'); } catch { /* exists */ }
try { db.exec('CREATE TABLE IF NOT EXISTS video_req(key TEXT PRIMARY KEY, track_id INTEGER NOT NULL, title TEXT, ts INTEGER NOT NULL)'); } catch { /* exists */ }

export const startVideoWorker = () => {};
export const videoFor = () => null;
export const videoPath = () => null;
export const videoStats = () => [];
export const sabQueueCount = async () => 0;
export async function requestVideo() { throw Object.assign(new Error('not available'), { statusCode: 404 }); }
