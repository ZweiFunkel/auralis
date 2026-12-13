// Same loudness for every song: ffmpeg measures each file once (EBU R128) and the player applies the stored gain.
// Runs quietly in the background (one file at a time, low priority, pauses when the machine gets hot); songs somebody is about to hear go first.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { db } from './db.js';

const TARGET = -18; // LUFS, the ReplayGain 2.0 reference
const WARM = 78000, HOT = 84000; // millidegrees: slower above WARM, no background work above HOT

const urgent = new Set();
let wake = null;

const one = db.prepare('SELECT id, path, duration, mtime, rg_mtime FROM tracks WHERE id=?');
// liked and recently heard songs before the rest, then newest first
const nextPlain = db.prepare(`SELECT id, path, duration, mtime, rg_mtime FROM tracks WHERE rg_mtime IS NULL OR rg_mtime != COALESCE(mtime,0)
  ORDER BY (id IN (SELECT track_id FROM likes WHERE track_id IS NOT NULL) OR id IN (SELECT track_id FROM plays ORDER BY ts DESC LIMIT 3000)) DESC, added DESC LIMIT 1`);
const save = db.prepare('UPDATE tracks SET rg_calc=?, rg_mtime=? WHERE id=?');
const stale = (t) => t && (t.rg_mtime === null || t.rg_mtime !== (t.mtime || 0));

// long songs are judged by 90 seconds from the inside: nearly the same result for a fraction of the work
function measure(file, duration) {
  const part = duration > 150 ? ['-ss', '30', '-t', '90'] : [];
  return new Promise((resolve) => {
    const p = spawn('ffmpeg', ['-nostdin', '-hide_banner', '-nostats', '-threads', '1', ...part, '-i', file, '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=verbose', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let out = '';
    p.stderr.on('data', (d) => { out = (out + d).slice(-4000); });
    const kill = setTimeout(() => p.kill('SIGKILL'), 20 * 60e3);
    p.on('error', () => { clearTimeout(kill); resolve(null); });
    p.on('close', (code) => {
      clearTimeout(kill);
      if (code !== 0) console.warn(JSON.stringify({ event: 'loudness_failed', file, code, signal: p.signalCode, error: out.slice(-200) }));
      const sum = out.slice(out.lastIndexOf('Summary:'));
      const i = parseFloat(/\bI:\s+(-?[\d.]+) LUFS/.exec(sum)?.[1]);
      const peak = parseFloat(/\bPeak:\s+(-?[\d.]+) dBFS/.exec(sum)?.[1]);
      if (code !== 0 || !isFinite(i) || i <= -69) return resolve(null); // unreadable or silent
      let gain = TARGET - i;
      if (gain > 0 && isFinite(peak)) gain = Math.min(gain, Math.max(0, -1 - peak)); // never boost into clipping
      resolve(Math.round(gain * 100) / 100);
    });
  });
}

const temperature = () => { try { return +fs.readFileSync('/sys/class/thermal/thermal_zone0/temp', 'utf8'); } catch { return 0; } };
const pause = (ms) => new Promise((r) => { const t = setTimeout(r, ms); wake = () => { clearTimeout(t); r(); }; });

async function worker() {
  for (;;) {
    try {
      let t = null, wanted = false;
      for (const id of urgent) { urgent.delete(id); const x = one.get(id); if (stale(x)) { t = x; wanted = true; break; } }
      if (!t) {
        if (temperature() > HOT) { await pause(60e3); continue; }
        t = nextPlain.get();
      }
      if (!t) { await pause(10 * 60e3); continue; }
      if (!fs.existsSync(t.path)) { save.run(null, t.mtime || 0, t.id); continue; }
      const start = Date.now();
      save.run(await measure(t.path, t.duration), t.mtime || 0, t.id);
      // at least half the time idle (a full minute when warm), so the Pi stays cool
      if (!wanted && !urgent.size) await pause(temperature() > WARM ? 60e3 : Math.min(30e3, Date.now() - start));
    } catch (e) { console.error('loudness', e.message); await pause(60e3); }
  }
}

export function startLoudness() { setTimeout(worker, 120e3); }

export function loudnessRoutes(api) {
  // the player asks for the next songs of its queue: known gains come back, unknown ones are measured first
  api.post('/loudness', async (req) => {
    const ids = [].concat(req.body?.ids ?? []).map(Number).filter(Boolean).slice(0, 12);
    const gains = {};
    for (const id of ids) {
      const t = db.prepare('SELECT id, mtime, rg_mtime, COALESCE(rg_calc, rg_gain) AS gain FROM tracks WHERE id=?').get(id);
      if (!t) continue;
      if (t.gain !== null) gains[id] = t.gain;
      if (stale(t)) urgent.add(id);
    }
    if (urgent.size) wake?.();
    return { gains };
  });
}
