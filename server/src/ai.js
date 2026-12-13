// "AI-made music" marking. HONEST LIMIT: there is no reliable way to hear whether a song is AI-made. This only finds files that SAY so:
// generators such as Suno, Udio or Mureka write their name into the tags (comment, encoder, copyright, label, custom frames).
// On top of that an admin can mark single songs or whole artists by hand.
import { parseFile } from 'music-metadata';
import { db } from './db.js';
import { withTimeout } from './util.js';

const WORDS = /\b(suno(?:\.com|\.ai)?|udio(?:\.com)?|mureka|soundraw|boomy|aiva|beatoven|loudly|musicgen|stable ?audio|riffusion|producer\.ai|ai[ -]?generated|ai[ -]?made|generated (?:by|with|using) ai|created (?:by|with|using) ai|made with ai|artificial intelligence)\b/i;

const strings = (v, out = []) => {
  if (v == null) return out;
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (typeof v === 'object') Object.values(v).forEach((x) => strings(x, out));
  return out;
};

// returns the matching phrase (the reason) or null
export function aiReason(meta) {
  const c = meta.common || {};
  const hay = [c.comment, c.description, c.copyright, c.label, c.encodersettings, c.encodedby, c.publisher, meta.format?.tool, c.software, c.subtitle]
    .flatMap((v) => strings(v));
  for (const frames of Object.values(meta.native || {})) {
    for (const f of frames) {
      // only free text frames: skip binary/picture data
      if (/^(APIC|PIC|GEOB|PRIV)$/.test(f.id)) continue;
      hay.push(f.id, ...strings(f.value));
    }
  }
  for (const h of hay) {
    const m = WORDS.exec(String(h).slice(0, 2000));
    if (m) return m[0].toLowerCase();
  }
  return null;
}

// existing library: look at every file once (ai IS NULL), a few at a time
let running = false;
export async function detectAiAll() {
  if (running) return 0;
  running = true;
  let n = 0;
  try {
    const rows = db.prepare('SELECT id, path FROM tracks WHERE ai IS NULL LIMIT 3000').all();
    const set = db.prepare('UPDATE tracks SET ai=?, ai_reason=? WHERE id=?');
    for (const r of rows) {
      try {
        const reason = aiReason(await withTimeout(parseFile(r.path, { duration: false, skipCovers: true }), 30000, r.path));
        set.run(reason ? 1 : 0, reason, r.id);
        if (reason) n++;
      } catch { set.run(0, null, r.id); }
    }
  } finally { running = false; }
  return n;
}
