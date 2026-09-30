/**
 * 小葫芦图标 —— 单一数据源（single source of truth）。
 *
 * 为什么要 Node 脚本生成而不是手放图片：
 *   托盘需要的是**位图**（不同 DPI 下 16/24/32px），而界面需要的是**矢量**。
 *   手画两套必然走样。所以这里用同一份几何 + 同一份配色，
 *   一次生成 SVG（界面用）与多尺寸 PNG/BGRA（托盘用）。
 *
 * 设计：葫芦造型，斜向三色分割（琥珀/陶土/赭石）。
 *   配色与详报的 --accent（#c96442，陶土橙）同色系，整体统一。
 *
 * 用法：node scripts/make-icon.mjs
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/* ============================================================
   几何与配色 —— 改这里就能换图标
   ============================================================ */

/** 三色斜分（左上 → 右下）。改这三个值即可整体换配色。 */
const PALETTE = {
  c1: '#f7c948', // 琥珀（上）
  c2: '#e07b3c', // 陶土（中）
  c3: '#9c4a1a', // 赭石（下）
};
const ANGLE = -38;             // 斜向角度
const STROKE = '#7a3f10';      // 轮廓色（暖深棕，比黑柔和）
const STROKE_W = 1.7;

/** 葫芦路径（64×64 画布）：上小球 + 下大球，中间自然收腰 */
const GOURD_PATH =
  'M32 4 C25 4 19.5 9.2 19.5 16.2 C19.5 20.6 21.4 24.4 24.4 26.8 ' +
  'C16.6 29.6 11 37 11 45.8 C11 54.9 17.6 61 32 61 ' +
  'C46.4 61 53 54.9 53 45.8 C53 37 47.4 29.6 39.6 26.8 ' +
  'C42.6 24.4 44.5 20.6 44.5 16.2 C44.5 9.2 39 4 32 4 Z';

/** 蒂（顶部小柄） */
const STEM_PATH = 'M32 4.8 C31.5 2.6 32.4 .9 34.2 .2 C35.4 1.4 35.6 3.1 34.9 4.8';

/* ============================================================
   SVG 生成（界面 / 文档用）
   ============================================================ */

export function gourdSvg(size = 64, { withBackground = false } = {}) {
  const [x1, y1, x2, y2] = gradientVector(ANGLE);
  return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" fill="none"
     xmlns="http://www.w3.org/2000/svg" role="img" aria-label="小葫芦">
  <title>小葫芦</title>
  <defs>
    <linearGradient id="xg" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">
      <stop offset="0%"   stop-color="${PALETTE.c1}"/>
      <stop offset="47%"  stop-color="${PALETTE.c1}"/>
      <stop offset="49%"  stop-color="${PALETTE.c2}"/>
      <stop offset="82%"  stop-color="${PALETTE.c2}"/>
      <stop offset="84%"  stop-color="${PALETTE.c3}"/>
      <stop offset="100%" stop-color="${PALETTE.c3}"/>
    </linearGradient>
    <clipPath id="xc"><path d="${GOURD_PATH}"/></clipPath>
    <radialGradient id="xh" cx="32%" cy="24%" r="52%">
      <stop offset="0%"   stop-color="#fff" stop-opacity=".55"/>
      <stop offset="55%"  stop-color="#fff" stop-opacity=".12"/>
      <stop offset="100%" stop-color="#fff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  ${withBackground ? '<rect width="64" height="64" rx="14" fill="#fff"/>' : ''}
  <g clip-path="url(#xc)">
    <rect width="64" height="64" fill="url(#xg)"/>
    <ellipse cx="24" cy="18.5" rx="8.5" ry="6.5" fill="#fff" opacity=".28"/>
    <ellipse cx="21.5" cy="44" rx="10.5" ry="9" fill="#fff" opacity=".15"/>
    <rect width="64" height="64" fill="url(#xh)"/>
  </g>
  <path d="${GOURD_PATH}" stroke="${STROKE}" stroke-width="${STROKE_W}" fill="none"
        stroke-linejoin="round"/>
  <path d="${STEM_PATH}" stroke="${STROKE}" stroke-width="1.6" fill="none"
        stroke-linecap="round"/>
</svg>`;
}

/** 角度 → SVG linearGradient 的 x1/y1/x2/y2（单位向量，支持任意角） */
function gradientVector(deg) {
  const rad = (deg * Math.PI) / 180;
  // 归一化到 0..1 空间
  const dx = Math.sin(rad) / 2;
  const dy = Math.cos(rad) / 2;
  return [0.5 - dx, 0.5 - dy, 0.5 + dx, 0.5 + dy].map((v) => v.toFixed(4));
}

/* ============================================================
   位图生成（托盘用）—— 不做 SVG 光栅化，直接按几何算像素
   ============================================================ */

/**
 * 葫芦的解析式距离场：返回点是否在葫芦内。
 * 用两个圆 + 平滑过渡的"腰"，比手抠像素精确。
 */
function insideGourd(px, py) {
  // 画布 64×64 归一化坐标
  const cx = 32;
  // 上球：圆心 (32,16.2)，半径 12.5
  const dTop = Math.hypot(px - cx, py - 16.2) - 12.5;
  // 下球：圆心 (32,45.8)，半径 21
  const dBot = Math.hypot(px - cx, py - 45.8) - 21;
  // 腰：两条平滑连接线，用"到中轴距离"随 y 变化的包络近似
  // 腰半径从 12.5（y=26.8）平滑过渡到 17（y=30）再到 21（y=45.8）
  const t = Math.min(1, Math.max(0, (py - 26.8) / (45.8 - 26.8)));
  const smooth = t * t * (3 - 2 * t); // smoothstep
  const waistR = 12.5 + (21 - 12.5) * smooth;
  const dWaist = Math.abs(px - cx) - waistR;
  // 葫芦 = 上球 ∪ 下球 ∪ 腰部（腰部只在 y∈[26.8,45.8] 生效）
  const inWaist = py >= 26.8 && py <= 45.8 ? dWaist : 1e9;
  const d = Math.min(dTop, dBot, inWaist);
  return d;
}

/**
 * 生成 RGBA 像素缓冲。
 *
 * 抗锯齿做法：超采样。每个子像素判断是否在葫芦内，把**颜色和覆盖率分别累积**，
 * 最后按覆盖率还原 —— 这样边缘会有 0..255 的渐变 alpha，不是硬锯齿。
 *
 * @param size   输出边长
 * @param scale  超采样倍数（4 足够；16px 用 8 更平滑）
 * @param contrast 三色对比度（1=原色；小尺寸可调低让分区更清楚）
 */
function renderBitmap(size, scale = 8, contrast = 1) {
  const SS = size * scale;
  const accR = new Float32Array(size * size);
  const accG = new Float32Array(size * size);
  const accB = new Float32Array(size * size);
  const accCov = new Float32Array(size * size);   // 覆盖率累积（0..1）

  const edge = STROKE_W / 2; // 轮廓半宽（设计空间）

  for (let sy = 0; sy < SS; sy++) {
    for (let sx = 0; sx < SS; sx++) {
      // 映射到 64×64 设计空间（取子像素中心）
      const px = ((sx + 0.5) / SS) * 64;
      const py = ((sy + 0.5) / SS) * 64;
      const d = insideGourd(px, py);
      if (d > edge) continue; // 完全在外

      const tx = Math.min(size - 1, ((sx / scale) | 0));
      const ty = Math.min(size - 1, ((sy / scale) | 0));
      const i = ty * size + tx;

      // 覆盖率：轮廓内侧完全覆盖，轮廓带上按距离衰减（1px 过渡）
      const cov = d <= -edge ? 1 : 1 - (d + edge) / (2 * edge);
      if (cov <= 0) continue;

      // 颜色：沿斜向取三色插值
      const rad = (ANGLE * Math.PI) / 180;
      let t =
        0.5 +
        (((px - 32) / 64) * Math.sin(rad) + ((py - 32) / 64) * Math.cos(rad)) * 1.5;
      t = Math.min(1, Math.max(0, t));
      // 对比度：把 t 推向两端，让三个色区更分明
      if (contrast !== 1) t = Math.min(1, Math.max(0, (t - 0.5) * contrast + 0.5));
      let [r, g, b] = pickColor(t);

      // 轮廓压暗
      if (d > -edge) {
        const k = 0.55 + 0.45 * (1 - (d + edge) / (2 * edge));
        r *= k; g *= k; b *= k;
      }
      // 高光（仿 SVG 里那两个椭圆）
      const hi1 = Math.max(0, 1 - Math.hypot((px - 24) / 8.5, (py - 18.5) / 6.5)) * 0.30;
      const hi2 = Math.max(0, 1 - Math.hypot((px - 21.5) / 10.5, (py - 44) / 9)) * 0.15;
      const hi = Math.min(0.65, hi1 + hi2);
      r += (255 - r) * hi; g += (255 - g) * hi; b += (255 - b) * hi;

      accR[i] += r * cov;
      accG[i] += g * cov;
      accB[i] += b * cov;
      accCov[i] += cov;
    }
  }

  const total = scale * scale;
  const rgba = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const cov = accCov[i];
    if (cov <= 0) continue;
    const o = i * 4;
    // 颜色按覆盖率加权平均；alpha 是覆盖率相对满采样的比例
    rgba[o] = Math.round(accR[i] / cov);
    rgba[o + 1] = Math.round(accG[i] / cov);
    rgba[o + 2] = Math.round(accB[i] / cov);
    rgba[o + 3] = Math.round(Math.min(1, cov / total) * 255);
  }
  return rgba;
}

function pickColor(t) {
  const hex = (h) => [
    parseInt(h.slice(1, 3), 16),
    parseInt(h.slice(3, 5), 16),
    parseInt(h.slice(5, 7), 16),
  ];
  const [a, b, c] = [PALETTE.c1, PALETTE.c2, PALETTE.c3].map(hex);
  if (t < 0.5) return mix(a, b, t / 0.5);
  return mix(b, c, (t - 0.5) / 0.5);
}
function mix(p, q, k) {
  return [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k];
}

/* ============================================================
   PNG 编码（手写，避免依赖 canvas 库）
   ============================================================ */

function pngEncode(rgba, w, h) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter: none
    for (let x = 0; x < w * 4; x++) {
      raw[y * (w * 4 + 1) + 1 + x] = rgba[y * w * 4 + x];
    }
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // color type RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

let CRC_TABLE = null;
function crc32(buf) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return c ^ -1;
}

/** RGBA → BGRA（Electron nativeImage 在 Windows 上要 BGRA） */
function toBgra(rgba) {
  const out = Buffer.alloc(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    out[i] = rgba[i + 2];
    out[i + 1] = rgba[i + 1];
    out[i + 2] = rgba[i];
    out[i + 3] = rgba[i + 3];
  }
  return out;
}

/* ============================================================
   导出
   ============================================================ */

/**
 * 尺寸 → 渲染参数。
 *
 * ⚠ 关键设计取舍：斜向三色在 16px 下会糊成一团橙（实测过），
 * 所以小尺寸**加大对比度并减少色段**（用两色硬分割），
 * 让"斜着隔开"这个特征在小图标上仍然看得出来。
 */
function paramsFor(size) {
  if (size <= 16) return { scale: 12, contrast: 2.6 };  // 小：强对比、硬斜分
  if (size <= 24) return { scale: 10, contrast: 1.9 };
  if (size <= 32) return { scale: 8, contrast: 1.4 };
  return { scale: 6, contrast: 1.0 };
}

const outDir = path.join(process.cwd(), 'assets');
await fs.mkdir(outDir, { recursive: true });

// 1. SVG（界面/文档用）
const svg = gourdSvg(64);
await fs.writeFile(path.join(outDir, 'xiaohulu.svg'), svg, 'utf8');
console.log('✓ assets/xiaohulu.svg');

// 2. 各尺寸 PNG（人能看，便于检查）
const PNG_SIZES = [16, 24, 32, 48, 64, 128, 256];
for (const size of PNG_SIZES) {
  const { scale, contrast } = paramsFor(size);
  const rgba = renderBitmap(size, scale, contrast);
  await fs.writeFile(path.join(outDir, `xiaohulu-${size}.png`), pngEncode(rgba, size, size));
  console.log(`✓ assets/xiaohulu-${size}.png`);
}

// 3. 托盘用 BGRA 原始数据（运行时零依赖，不用图片解码器）
const sizes = [16, 24, 32];
const parts = [];
for (const size of sizes) {
  const { scale, contrast } = paramsFor(size);
  const bgra = toBgra(renderBitmap(size, scale, contrast));
  const hdr = Buffer.alloc(8);
  hdr.writeUInt32LE(size, 0);
  hdr.writeUInt32LE(bgra.length, 4);
  parts.push(hdr, bgra);
}
const head = Buffer.alloc(4);
head.writeUInt32LE(sizes.length, 0);
const blob = Buffer.concat([head, ...parts]);
await fs.writeFile(path.join(outDir, 'tray-icons.bin'), blob);
console.log(`✓ assets/tray-icons.bin  (${sizes.join('/')}px BGRA, ${Math.round(blob.length / 1024)}KB)`);
