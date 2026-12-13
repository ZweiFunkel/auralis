// icons/app.png (512) -> icons/app.ico (PNG-in-ICO entries from 256 down to 16, which Windows reads natively); no image libraries needed.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function decode(buf) {
  let p = 8, w, h, bd, ct; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('ascii', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); bd = d[8]; ct = d[9]; if (d[12]) throw new Error('interlaced'); }
    else if (type === 'IDAT') idat.push(d);
    p += 12 + len;
  }
  if (bd !== 8 || (ct !== 6 && ct !== 2)) throw new Error('need 8-bit RGB(A)');
  const bpp = ct === 6 ? 4 : 3, stride = w * bpp, raw = zlib.inflateSync(Buffer.concat(idat)), out = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line[i] = v & 255;
    }
    for (let x = 0; x < w; x++) for (let k = 0; k < 4; k++) out[(y * w + x) * 4 + k] = k < 3 ? line[x * bpp + k] : bpp === 4 ? line[x * bpp + 3] : 255;
    prev = line;
  }
  return { w, h, px: out };
}
function encode(w, h, px) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; px.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(zlib.crc32(td) >>> 0); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function half(img) {
  const w = img.w >> 1, h = img.h >> 1, px = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 4; k++) {
    let s = 0; for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) s += img.px[((y * 2 + dy) * img.w + x * 2 + dx) * 4 + k];
    px[(y * w + x) * 4 + k] = Math.round(s / 4);
  }
  return { w, h, px };
}
let img = decode(fs.readFileSync(path.join(__dirname, 'icons', 'app.png')));
while (img.w > 256) img = half(img);
// every size Windows asks for, each as its own entry: the taskbar uses the small ones
const sizes = [img];
while (sizes[sizes.length - 1].w > 16) sizes.push(half(sizes[sizes.length - 1]));
const pngs = sizes.map((s) => encode(s.w, s.h, s.px));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
sizes.forEach((s, n) => {
  const e = 6 + 16 * n;
  head[e] = s.w >= 256 ? 0 : s.w; head[e + 1] = s.h >= 256 ? 0 : s.h; head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(pngs[n].length, e + 8); head.writeUInt32LE(offset, e + 12);
  offset += pngs[n].length;
});
fs.writeFileSync(path.join(__dirname, 'icons', 'app.ico'), Buffer.concat([head, ...pngs]));
console.log('ico ok', sizes.map((s) => s.w).join(' '));
