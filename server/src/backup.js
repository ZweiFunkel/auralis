// nightly consistent copy of the database (run by auralis-backup.timer); keeps the newest 14
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR } from './db.js';

const dir = path.join(DATA_DIR, 'backups');
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const file = path.join(dir, `auralis-${new Date().toISOString().slice(0, 10)}.db`);
await db.backup(file);
const old = fs.readdirSync(dir).filter((f) => f.startsWith('auralis-')).sort().slice(0, -14);
for (const f of old) fs.rmSync(path.join(dir, f));
console.log(`backup written: ${file} (removed ${old.length} old)`);
