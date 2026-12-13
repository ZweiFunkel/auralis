// When an album or single came out and who owns it (the lines Spotify shows under an album). From the file tags where they
// say so; otherwise looked up once: iTunes (has the ℗ line), then Deezer (release date and label). Slowly, in the background.
import { db } from './db.js';
import { nameKey } from './util.js';

const bare = (s) => nameKey(String(s || '').replace(/\s*-\s*(single|ep)$/i, ''));
const json = async (url) => { const r = await fetch(url, { signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error(`${r.status}`); return r.json(); };

async function lookup(artist, title) {
  const term = encodeURIComponent(`${artist} ${title}`);
  const it = await json(`https://itunes.apple.com/search?entity=album&limit=8&country=de&term=${term}`);
  const hit = it.results.find((r) => nameKey(r.artistName) === nameKey(artist) && bare(r.collectionName) === bare(title));
  if (hit) return { released: hit.releaseDate?.slice(0, 10), copyright: hit.copyright || null, label: null };
  const dz = await json(`https://api.deezer.com/search/album?limit=10&q=${term}`);
  const found = (dz.data || []).find((x) => nameKey(x.artist?.name) === nameKey(artist) && bare(x.title) === bare(title));
  if (!found) return null;
  const al = await json(`https://api.deezer.com/album/${found.id}`);
  return { released: al.release_date, copyright: null, label: al.label || null };
}

const one = db.prepare('SELECT al.id, al.title, al.year, al.released, al.copyright, al.label, al.info_tried, ar.name AS artist FROM albums al JOIN artists ar ON ar.id=al.artist_id WHERE al.id=?');

export async function releaseInfo(id) {
  const a = one.get(id);
  if (!a) return null;
  if (!a.info_tried) {
    let found = null;
    try {
      // YouTube singles get theirs when they are downloaded (youtube.js)
      if (!db.prepare("SELECT 1 FROM tracks WHERE album_id=? AND path LIKE '%/_youtube/%'").get(id)) found = await lookup(a.artist, a.title);
      else return { released: a.released, copyright: a.copyright, label: a.label, year: a.year };
    } catch { return { released: a.released, copyright: a.copyright, label: a.label, year: a.year }; } // no answer: ask again later
    db.prepare('UPDATE albums SET released=COALESCE(released,?), copyright=COALESCE(copyright,?), label=COALESCE(label,?), info_tried=? WHERE id=?')
      .run(found?.released || null, found?.copyright || null, found?.label || null, Date.now(), id);
    Object.assign(a, one.get(id));
  }
  return { released: a.released, copyright: a.copyright, label: a.label, year: a.year };
}

// albums of an artist somebody is looking at come first
const first = [];
export const wantReleases = (ids) => { first.unshift(...ids.filter((id) => !first.includes(id))); first.length = Math.min(first.length, 200); };

export function releaseRoutes(api) {
  api.get('/albums/:id/release', async (req, reply) => (await releaseInfo(+req.params.id)) || reply.code(404).send({ error: 'not found' }));
  let busy = false, later = [], filled = 0;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      let id = first.shift() ?? later.shift();
      while (id && one.get(id)?.info_tried) id = first.shift() ?? later.shift();
      if (!id && Date.now() - filled > 10 * 60e3) { // fetched in one go now and then, not searched for every time
        filled = Date.now();
        later = db.prepare('SELECT id FROM albums WHERE info_tried IS NULL ORDER BY added DESC LIMIT 200').pluck().all();
      }
      if (id) await releaseInfo(id);
    } finally { busy = false; }
  }, 6000);
}
