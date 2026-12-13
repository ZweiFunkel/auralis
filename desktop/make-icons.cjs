// Draws the four taskbar-button glyphs (white on transparent, 32x32) as PNG files; no image libraries needed.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const S = 32, SS = 4;
const inTri = (x, y, a, b, c) => {
  const d = (p, q, r) => (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1]);
  const p = [x, y], d1 = d(p, a, b), d2 = d(p, b, c), d3 = d(p, c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};
const rect = (x, y, x0, y0, x1, y1) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
const heart = (x, y, k) => { const u = (x - 16) / (12 * k), v = (14 - y) / (11.5 * k); return (u * u + v * v - 1) ** 3 - u * u * v ** 3 <= 0; };
const glyphs = {
  heartfill: (x, y) => heart(x, y, 1),
  heart: (x, y) => heart(x, y, 1) && !heart(x, y, 0.68),
  play: (x, y) => inTri(x, y, [10, 6], [10, 26], [26, 16]),
  pause: (x, y) => rect(x, y, 8, 6, 13, 26) || rect(x, y, 19, 6, 24, 26),
  prev: (x, y) => rect(x, y, 6, 6, 10, 26) || inTri(x, y, [26, 6], [26, 26], [11, 16]),
  next: (x, y) => rect(x, y, 22, 6, 26, 26) || inTri(x, y, [6, 6], [6, 26], [21, 16]),
};

function png(fn) {
  const raw = Buffer.alloc((S * 4 + 1) * S);
  for (let y = 0; y < S; y++) {
    raw[y * (S * 4 + 1)] = 0;
    for (let x = 0; x < S; x++) {
      let n = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) if (fn(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS)) n++;
      const o = y * (S * 4 + 1) + 1 + x * 4;
      raw[o] = raw[o + 1] = raw[o + 2] = 255;
      raw[o + 3] = Math.round((n / (SS * SS)) * 255);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

fs.mkdirSync(path.join(__dirname, 'icons'), { recursive: true });
for (const [name, fn] of Object.entries(glyphs)) fs.writeFileSync(path.join(__dirname, 'icons', `${name}.png`), png(fn));
console.log('icons ok');
