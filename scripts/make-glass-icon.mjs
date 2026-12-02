/**
 * Generates crisp multi-resolution PNG + Windows ICO assets for the new
 * Xiaohulu 2.0 emblem: ② 晨光琉璃 (Liquid Glass Gourd).
 *
 * Pure Node (zero external dependencies) with 6x supersampled anti-aliasing.
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'src-tauri', 'icons');
fs.mkdirSync(outDir, { recursive: true });

// Smooth union (polynomial smin) for a sleek organic gourd silhouette
function smin(a, b, k) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function sdCircle(x, y, cx, cy, r) {
  return Math.hypot(x - cx, y - cy) - r;
}

// Normalized coordinates in [0..48] matching GourdIcon.tsx
function gourdSdf(x, y) {
  const topBulb = sdCircle(x, y, 24, 15.8, 7.6);
  const botBelly = sdCircle(x, y, 24, 32.8, 13.0);
  return smin(topBulb, botBelly, 5.2);
}

function dewSdf(x, y) {
  return sdCircle(x, y, 24, 5.4, 2.35);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function sampleColor(x, y) {
  const dDew = dewSdf(x, y);
  if (dDew < 0) {
    return [255, 213, 128, 1];
  }

  const dBody = gourdSdf(x, y);
  if (dBody >= 0) return [0, 0, 0, 0];

  // Diagonal Liquid Glass gradient: #ffd580 -> #f28c52 -> #5d6be8
  const t = Math.max(0, Math.min(1, ((x - 10) * 0.42 + (y - 8) * 0.78) / 36));
  let r, g, b;
  if (t < 0.48) {
    const u = t / 0.48;
    r = lerp(255, 242, u);
    g = lerp(213, 140, u);
    b = lerp(128, 82, u);
  } else {
    const u = (t - 0.48) / 0.52;
    r = lerp(242, 93, u);
    g = lerp(140, 107, u);
    b = lerp(82, 232, u);
  }

  // Soft internal glass specular highlight (upper-left arc on top & bottom bulbs)
  const specTop = Math.exp(-Math.pow((x - 20.8) / 3.4, 2) - Math.pow((y - 13.4) / 2.6, 2)) * 0.48;
  const specBot = Math.exp(-Math.pow((x - 17.5) / 4.2, 2) - Math.pow((y - 29.8) / 4.8, 2)) * 0.36;
  // Subtle inner rim light near edge
  const rim = Math.exp(dBody * 0.85) * 0.16;
  const hi = Math.min(0.68, specTop + specBot + rim);

  r = lerp(r, 255, hi);
  g = lerp(g, 255, hi);
  b = lerp(b, 255, hi);

  return [r, g, b, 1];
}

function renderRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const ss = size <= 32 ? 8 : 4;
  const invSs = 1 / ss;
  const samples = ss * ss;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const nx = ((px + (sx + 0.5) * invSs) / size) * 48;
          const ny = ((py + (sy + 0.5) * invSs) / size) * 48;
          const [r, g, b, a] = sampleColor(nx, ny);
          if (a > 0) {
            rAcc += r * a;
            gAcc += g * a;
            bAcc += b * a;
            aAcc += a;
          }
        }
      }
      const idx = (py * size + px) * 4;
      if (aAcc > 0) {
        buf[idx] = Math.round(rAcc / aAcc);
        buf[idx + 1] = Math.round(gAcc / aAcc);
        buf[idx + 2] = Math.round(bAcc / aAcc);
        buf[idx + 3] = Math.round((aAcc / samples) * 255);
      }
    }
  }
  return buf;
}

// Minimal CRC32 + PNG encoder
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function encodePng(size, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeIco(pngEntries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(pngEntries.length, 4);

  const dirEntries = [];
  let offset = 6 + pngEntries.length * 16;
  for (const { size, png } of pngEntries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += png.length;
  }
  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.png)]);
}

const sizes = [16, 32, 48, 128, 256];
const pngs = new Map();
for (const s of sizes) {
  pngs.set(s, encodePng(s, renderRgba(s)));
}

fs.writeFileSync(path.join(outDir, '32x32.png'), pngs.get(32));
fs.writeFileSync(path.join(outDir, '128x128.png'), pngs.get(128));
fs.writeFileSync(path.join(outDir, 'icon.png'), pngs.get(256));
fs.writeFileSync(
  path.join(outDir, 'icon.ico'),
  encodeIco([
    { size: 16, png: pngs.get(16) },
    { size: 32, png: pngs.get(32) },
    { size: 48, png: pngs.get(48) },
    { size: 256, png: pngs.get(256) },
  ]),
);

console.log('Generated Liquid Glass Gourd icons in src-tauri/icons/');
