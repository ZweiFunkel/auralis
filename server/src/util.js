// dependency-free helpers shared by db.js, scan.js and wanted.js
import fs from 'node:fs';
import path from 'node:path';

// music data is shared with the library service through the group media-users (GID 1003): folders 2770, files 0660.
// Only music paths go through here; the database, sessions and keys keep their private modes.
const MUSIC_GID = +process.env.MUSIC_GID || 1003;
export function shareMusic(p, dir = false) {
  try { fs.chmodSync(p, dir ? 0o2770 : 0o660); } catch { /* not ours / vanished */ }
  // no chown: the service's syscall filter blocks it (and kills the process); the setgid folders hand the group media-users down to new files
}
// make a folder and every parent below `root` shared (new release folders, _finder, _videos ...)
export function mkdirShared(dir, root) {
  const todo = [];
  for (let d = dir; d.startsWith(root) && !fs.existsSync(d); d = path.dirname(d)) todo.unshift(d);
  fs.mkdirSync(dir, { recursive: true });
  for (const d of todo) shareMusic(d, true);
}
// one pass over an existing tree: fix whatever has the wrong mode (cheap when everything is right)
export function shareTree(root, depth = 0) {
  let list;
  try { list = fs.readdirSync(root, { withFileTypes: true }); } catch { return 0; }
  let n = 0;
  for (const e of list) {
    const p = root + '/' + e.name;
    try {
      const st = fs.statSync(p);
      const want = e.isDirectory() ? 0o2770 : 0o660;
      if ((st.mode & 0o7777) !== want) { shareMusic(p, e.isDirectory()); n++; }
      if (e.isDirectory() && depth < 6) n += shareTree(p, depth + 1);
    } catch { /* gone */ }
  }
  return n;
}

// "Song (feat. X) - 2011 Remaster" -> "song"; "JAŸ-Z" / "Jay-Z" / "JAY Z" -> "jay z"
export function norm(s) {
  return String(s || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s[-–]\s(?:\d{4}\s)?(?:remaster(?:ed)?|mono|stereo|deluxe|bonus|single version|radio edit|album version).*$/i, '')
    .replace(/[([{][^)\]}]*[)\]}]/g, ' ')
    .replace(/\b(?:feat|ft|featuring)\b.*$/i, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// identity of an artist or album name: spelling, case and punctuation do not matter. Falls back to the lowercase name for symbol-only names ("!!!").
export const nameKey = (s) => norm(s) || String(s || '').trim().toLowerCase();

// a file that is still being written or unpacked can make a parser hang: give up after a while instead of blocking everything
export function withTimeout(promise, ms, what = 'operation') {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timeout after ${ms / 1000}s: ${what}`)), ms); })]).finally(() => clearTimeout(t));
}

// "Steve Aoki & Lil Jon", "Linkin Park x Steve Aoki", "JAY Z, Linkin Park" -> separate names. Word separators need spaces around them; "AC/DC" stays whole.
export const splitCredit = (name) => String(name || '').split(/\s*[,;]\s*|\s+(?:[\/+&]|x|and|und|feat\.?|ft\.?|featuring|with|vs\.?)\s+/i).map((p) => p.trim()).filter(Boolean);
