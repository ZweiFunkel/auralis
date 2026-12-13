// Not part of the public release. These stand-ins keep the rest of the server unchanged.
import { db } from './db.js';

try { db.exec('CREATE INDEX IF NOT EXISTS wanted_lower_name ON wanted(lower(artist), lower(title))'); } catch { /* exists */ }
try { db.exec('CREATE TABLE IF NOT EXISTS smartlib_map(wanted_id INTEGER PRIMARY KEY, wish_id INTEGER)'); } catch { /* exists */ }
try { db.exec('CREATE TABLE IF NOT EXISTS smartlib_sent(wanted_id INTEGER PRIMARY KEY, sig TEXT NOT NULL, seq INTEGER NOT NULL)'); } catch { /* exists */ }

export const smartlibConfigured = false;
export const smartlibState = { last: null, error: null, wishes: 0, listId: null };
export const statusCache = { dashboard: null, dashboardAt: null, dashboardError: null, releases: null, releasesAt: null, releasesError: null };
export async function syncSmartlib() {}
export async function smartlibSongs() { return { list: [], counts: {} }; }
export const smartlibDashboard = async () => null;
export const smartlibCheck = async () => {};
export function startSmartlib() {}
