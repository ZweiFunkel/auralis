// Shows what you hear in Auralis as a Discord activity ("Listening to Auralis").
// Runs on the PC where the Discord desktop app is open (Discord only accepts activities from a local client).
import fs from 'node:fs';
import { Client } from '@xhayper/discord-rpc';

const file = new URL('./config.json', import.meta.url);
const cfg = { ...(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}) };
const AURALIS_URL = (process.env.AURALIS_URL || cfg.url || '').replace(/\/$/, '');
const USER = process.env.AURALIS_USER || cfg.user;
const PASS = process.env.AURALIS_PASSWORD || cfg.password;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID || cfg.discordClientId;
if (!AURALIS_URL || !USER || !PASS || !CLIENT_ID) {
  console.error('Missing config. Copy config.example.json to config.json and fill it in (see README).');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let rpc = null;
let last = null;

async function connectDiscord() {
  for (;;) {
    try {
      const c = new Client({ clientId: CLIENT_ID });
      c.on('disconnected', () => { rpc = null; console.log('Discord disconnected, retrying…'); connectDiscord(); });
      await c.login();
      rpc = c;
      console.log('Discord connected');
      if (last) apply(last);
      return;
    } catch {
      await sleep(15000); // Discord not running yet
    }
  }
}

async function apply(s) {
  if (!rpc?.user) return;
  try {
    if (!s || !s.playing) { await rpc.user.clearActivity(); return; }
    const start = Math.round(s.at - s.position * 1000);
    await rpc.user.setActivity({
      type: 2, // Listening
      statusDisplayType: { app: 0, artist: 1, title: 2 }[s.display] ?? 1,
      details: s.title,
      state: s.artist || undefined,
      largeImageKey: s.cover || undefined,
      largeImageText: [s.album, s.quality].filter(Boolean).join(' · ') || 'Auralis',
      startTimestamp: start,
      endTimestamp: s.duration ? start + Math.round(s.duration * 1000) : undefined,
      instance: false,
    });
  } catch (e) {
    console.warn('setActivity failed:', e.message);
  }
}

async function login() {
  const r = await fetch(`${AURALIS_URL}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: USER, password: PASS, device: 'discord-bridge' }),
  });
  if (!r.ok) throw new Error(`login failed (${r.status})`);
  return (await r.json()).token;
}

async function follow() {
  for (;;) {
    try {
      const token = await login();
      const res = await fetch(`${AURALIS_URL}/api/now-playing/stream`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`stream ${res.status}`);
      console.log('Connected to Auralis');
      let buf = '';
      for await (const chunk of res.body) {
        buf += Buffer.from(chunk).toString('utf8');
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const line = buf.slice(0, i).split('\n').find((l) => l.startsWith('data: '));
          buf = buf.slice(i + 2);
          if (!line) continue;
          last = JSON.parse(line.slice(6));
          apply(last);
        }
      }
    } catch (e) {
      console.warn('Auralis connection lost:', e.message);
    }
    await sleep(5000);
  }
}

connectDiscord();
follow();
