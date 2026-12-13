// Fetching from addresses that users type in (podcast feeds, episodes): web addresses only, never anything in the home network.
import dns from 'node:dns/promises';
import net from 'node:net';
import { Readable } from 'node:stream';

const privateIp = (ip) => {
  const v = ip.toLowerCase().replace(/^::ffff:/, '');
  if (net.isIPv4(v)) {
    const [a, b] = v.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || a >= 224;
  }
  return v === '::' || v === '::1' || /^f[cd]/.test(v) || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff');
};

async function allowed(url) {
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Nur http und https');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const found = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!found.length || found.some((f) => privateIp(f.address))) throw new Error('Adresse nicht erlaubt');
  return u;
}

// follows redirects itself so that every hop is checked
export async function safeFetch(url, { headers = {}, signal } = {}) {
  let next = url;
  for (let i = 0; i < 8; i++) {
    const u = await allowed(next);
    const res = await fetch(u, { headers: { 'User-Agent': 'Auralis/1.0 (podcast player)', ...headers }, redirect: 'manual', signal });
    if (res.status < 300 || res.status > 399 || res.status === 304) return res;
    const to = res.headers.get('location');
    res.body?.cancel().catch(() => {});
    if (!to) return res;
    next = new URL(to, u).href;
  }
  throw new Error('Zu viele Weiterleitungen');
}

// hand a remote (or local service) audio file through to the player, including seeking (Range)
export async function proxyMedia(req, reply, open) {
  const abort = new AbortController();
  reply.raw.on('close', () => abort.abort());
  const wait = setTimeout(() => abort.abort(), 20000); // only for the answer to begin, not for the whole file
  let res;
  try {
    res = await open(req.headers.range ? { Range: req.headers.range } : {}, abort.signal);
  } catch { return reply.code(502).send({ error: 'Quelle nicht erreichbar' }); } finally { clearTimeout(wait); }
  if (!res.ok || !res.body) return reply.code(res.status === 416 ? 416 : 502).send();
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (res.headers.get(h)) reply.header(h, res.headers.get(h));
  reply.header('Cache-Control', 'private, max-age=3600');
  return reply.code(res.status).send(Readable.fromWeb(res.body));
}
