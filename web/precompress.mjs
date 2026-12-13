// after `vite build`: write .br and .gz next to every text asset so the server can send them as they are (no CPU on the Pi per request)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.resolve('dist');
const TEXT = /\.(js|css|html|svg|json|webmanifest|map)$/i;
let saved = 0;
(function walk(dir) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) { walk(p); continue; }
    if (!TEXT.test(f.name) || f.name.endsWith('.map')) continue;
    const buf = fs.readFileSync(p);
    if (buf.length < 800) continue;
    const br = zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } });
    fs.writeFileSync(p + '.br', br);
    fs.writeFileSync(p + '.gz', zlib.gzipSync(buf, { level: 9 }));
    saved += buf.length - br.length;
  }
})(root);
console.log(`precompress: ${(saved / 1024).toFixed(0)} KiB saved (brotli)`);
