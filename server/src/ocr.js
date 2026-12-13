// Reads the text of a picture (a concert programme, a track list on a poster or a record sleeve) with tesseract.
// The picture only lives in a temporary folder for the few seconds this takes and is deleted right after, whatever happens.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
let chain = Promise.resolve(); // one picture at a time: the Pi has to keep playing music

export function ocrImage(buffer) {
  const job = chain.then(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auralis-ocr-'));
    try {
      const raw = path.join(dir, 'in');
      const big = path.join(dir, 'big.png');
      fs.writeFileSync(raw, buffer);
      // grey, big enough for small print, a little contrast
      await exec('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-vf', "scale='if(lt(iw,2200),2200,iw)':-2:flags=lanczos,format=gray,eq=contrast=1.25", big], { timeout: 60000 });
      const { stdout } = await exec('tesseract', [big, '-', '-l', 'deu+eng', '--psm', '4'], { timeout: 90000, maxBuffer: 4 * 1024 * 1024 });
      return String(stdout);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  chain = job.catch(() => {});
  return job;
}

const JUNK = /^(setlist|programm?|tracklist|track ?list|titel|lieder|songs|pause|zugabe|encore|intro|outro)\b[:\s]*$/i;

// one line of the picture -> { title, artist? } ; numbers, times and bullets in front or behind are dropped
export function tracksFromText(text, { artist = '', order = 'artist-title' } = {}) {
  const out = [];
  for (let l of String(text).replace(/\r/g, '').split('\n')) {
    l = l.replace(/[|_~•·●■□▪►»«]+/g, ' ').replace(/\s+/g, ' ').trim();
    l = l.replace(/^(zugabe|encore|bonus|intro|outro)\s*\d*\s*[:\-–]\s*/i, '').trim();
    l = l.replace(/^\(?\d{1,3}\)?\s*[.):\-–]?\s+/, '')                // "1. ", "02) ", "(3) "
      .replace(/^\d{1,2}[:.]\d{2}\s*(uhr|h)?\s*[-–:]?\s*/i, '')          // "20:15 Uhr - "
      .replace(/\s+\(?\d{1,2}:\d{2}\)?$/, '')                             // " 3:45"
      .trim();
    if (l.length < 3 || !/\p{L}{2}/u.test(l) || JUNK.test(l)) continue;
    const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(l);
    if (m) out.push(order === 'artist-title' ? { artist: m[1].trim(), title: m[2].trim() } : { title: m[1].trim(), artist: m[2].trim() });
    else if (artist) out.push({ artist, title: l });
    else out.push({ artist: '', title: l });
  }
  return out;
}
