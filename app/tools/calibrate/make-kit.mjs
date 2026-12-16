#!/usr/bin/env node
// 标定第 1 步（P1）：从正在运行的外壳取「底图 + 画布→模型换算 + 调色板」，生成涂色套件。
//
//   node tools/calibrate/make-kit.mjs --out paint-kit [--shell http://127.0.0.1:61943]
//
// 产出（--out 目录）：
//   base.png      当前姿势的窗口截图（在这张图上涂色）
//   kit.json      三个画布点 → 模型坐标、调色板（28 区）、画布尺寸、图片缩放
//   palette.png   调色板图例（每格一个区名和颜色）
//   说明.txt       怎么涂、涂完怎么生成档案
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const SHELL_URL = String(arg('--shell', 'http://127.0.0.1:61943')).replace(/\/+$/, '');
const OUT = path.resolve(arg('--out', 'paint-kit'));

async function getJson(u) {
  const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j || !j.ok) throw new Error(`${u} → ${(j && j.error) || r.status}`);
  return j;
}
async function getBuf(u) {
  const r = await fetch(u, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`${u} → ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

// 最小 PNG 编码器（无第三方依赖）：8-bit RGBA，filter=0
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
export function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (width * 4 + 1);
    raw[o] = 0;
    rgba.copy(raw, o + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function pngSize(buf) {
  if (buf.length < 24 || buf.toString('ascii', 12, 16) !== 'IHDR') throw new Error('不是 PNG');
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}
const hexToRgb = (h) => { const s = String(h).replace('#', ''); return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)]; };

fs.mkdirSync(OUT, { recursive: true });
const kit = await getJson(`${SHELL_URL}/calib/kit`);
const base = await getBuf(`${SHELL_URL}/calib/base`);
const img = pngSize(base);
const scale = img.w / (kit.view && kit.view.w ? kit.view.w : img.w);
fs.writeFileSync(path.join(OUT, 'base.png'), base);
fs.writeFileSync(path.join(OUT, 'kit.json'), JSON.stringify({ ...kit, image: { w: img.w, h: img.h, scale } }, null, 1));

// 调色板图例：每行一个区（40x28 色块 + 预留写字空间），用同一个小 PNG 编码器画
const entries = Object.entries(kit.palette || {});
const cell = 26, pad = 8, labelW = 132;
const W = labelW + entries.length * (cell + pad), H = cell + pad * 2;
const px = Buffer.alloc(W * H * 4, 255);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4; px[o] = 24; px[o + 1] = 24; px[o + 2] = 24; px[o + 3] = 255; }
entries.forEach(([zone, hex], i) => {
  const [r, g, b] = hexToRgb(hex);
  for (let y = pad; y < pad + cell; y++) for (let x = labelW + i * (cell + pad); x < labelW + i * (cell + pad) + cell; x++) {
    const o = (y * W + x) * 4; px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = 255;
  }
});
fs.writeFileSync(path.join(OUT, 'palette.png'), encodePng(W, H, px));

const lines = [
  '桌宠标定套件',
  '',
  `底图：base.png（${img.w}×${img.h}，窗口内容 ${kit.view.w}×${kit.view.h}，缩放 ${scale.toFixed(3)}）`,
  '做法：在 base.png 上把每个部位涂成调色板对应的颜色（palette.json / kit.json 里的 palette）。',
  '  · 只涂角色身上；背景、气泡、透明处不要涂。',
  '  · 一个像素只涂一种颜色；涂错了没关系，按面积多数决定格子。',
  '  · 28 个区：head/face/mouth/hair/neck/... 见 kit.json 的 palette（颜色 → 区名）。',
  '',
  '涂完保存成 painted.png（尺寸必须和 base.png 一样），然后：',
  '  node tools/calibrate/build-profile.mjs --painted painted.png --kit kit.json --out "<模型目录>/pet-profile.json"',
  '',
  '生成后让外壳重读档案，再自检：',
  '  curl -X POST http://127.0.0.1:61943/profile/reload',
  '  curl "http://127.0.0.1:61943/zone-selftest?per=40"',
  '',
  `当前档案状态：${(kit.profile && kit.profile.label) || '?'}（${(kit.profile && kit.profile.status) || '?'}）`,
];
fs.writeFileSync(path.join(OUT, '说明.txt'), lines.join('\n') + '\n', 'utf8');
console.log(`✔ 套件已生成：${OUT}`);
console.log(`  base.png ${img.w}×${img.h}｜kit.json｜palette.png｜说明.txt｜调色板 ${entries.length} 区`);
