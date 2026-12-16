#!/usr/bin/env node
// Electron 首启下载（P4）：只下载 + 校验 + 解压，不注册任何自启。
// 用法：node tools/install-electron.mjs [--version 45.2.1] [--force] [--json]
// 目标目录：<data>/electron/（data 与 config.js 一致：WHALE_PET_DATA 或 ~/.dsh/pets/<profile>）
// 下载源：npmmirror 镜像优先，GitHub Release 兜底；支持断点续传（Range）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.join(HERE, '..');
const JSON_OUT = process.argv.includes('--json');
const FORCE = process.argv.includes('--force');
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : dflt; };

const CFG = createRequire(path.join(SHELL, 'src', 'x.js'))(path.join(SHELL, 'src', 'config.js'));
const DATA = CFG.DATA_DIR;
// 稳定位置：%LOCALAPPDATA%/whale-pet/electron（数据目录可能被换掉，Electron 不该跟着丢）
const TARGET = CFG.ELECTRON_DIR || path.join(DATA, 'electron');

// 版本：显式参数 → 环境变量 → 包内 devDependencies 的主版本已装 dist → 兜底 45.2.1
function pickVersion() {
  const explicit = String(arg('--version', '') || process.env.WHALE_PET_ELECTRON_VERSION || '').trim();
  if (explicit) return explicit;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(SHELL, 'package.json'), 'utf8'));
    const want = String(pkg.devDependencies?.electron || '').replace(/^[^0-9]*/, '');
    const localPkg = path.join(SHELL, 'node_modules', 'electron', 'package.json');
    if (fs.existsSync(localPkg)) {
      const v = JSON.parse(fs.readFileSync(localPkg, 'utf8')).version;
      if (v) return v;
    }
    if (want) return want;
  } catch {}
  return '45.2.1';
}
const VERSION = pickVersion();
const ZIP_NAME = `electron-v${VERSION}-win32-x64.zip`;
const EXE = path.join(TARGET, 'electron.exe');

const out = (o) => { if (!JSON_OUT) console.log(o); };
const say = (m) => { if (!JSON_OUT) console.log(m); };

function humanSize(n) {
  if (!Number.isFinite(n)) return '?';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return v.toFixed(1) + ' ' + u[i];
}

async function download(url, dest) {
  let start = 0;
  try { start = fs.statSync(dest).size; } catch {}
  const headers = start > 0 ? { Range: `bytes=${start}-` } : {};
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 15 * 60 * 1000);
  try {
    const r = await fetch(url, { headers, signal: ac.signal, redirect: 'follow' });
    if (!r.ok && r.status !== 206) throw new Error(`HTTP ${r.status}`);
    if (start > 0 && r.status !== 206) start = 0;   // 服务器不支持续传：重头下
    const total = Number(r.headers.get('content-length') || 0) + start;
    const fd = fs.openSync(dest, start > 0 ? 'a' : 'w');
    let got = start, lastLog = 0;
    for await (const chunk of r.body) {
      fs.writeSync(fd, chunk);
      got += chunk.length;
      if (Date.now() - lastLog > 2000) {
        lastLog = Date.now();
        say(`  下载中 ${humanSize(got)}/${humanSize(total)}`);
      }
    }
    fs.closeSync(fd);
    const size = fs.statSync(dest).size;
    if (total && size !== total) throw new Error(`大小不对：${size} ≠ ${total}`);
    return size;
  } finally { clearTimeout(timer); }
}

async function sha256(file) {
  const h = crypto.createHash('sha256');
  await new Promise((res, rej) => {
    const s = fs.createReadStream(file);
    s.on('data', (d) => h.update(d));
    s.on('end', res);
    s.on('error', rej);
  });
  return h.digest('hex');
}

const urls = [
  `https://npmmirror.com/mirrors/electron/${VERSION}/${ZIP_NAME}`,
  `https://github.com/electron/electron/releases/download/v${VERSION}/${ZIP_NAME}`,
];

if (!FORCE && fs.existsSync(EXE)) {
  const st = fs.statSync(EXE);
  out(`✔ Electron 已存在：${EXE}（${humanSize(st.size)}），跳过下载。--force 可重下`);
  if (JSON_OUT) console.log(JSON.stringify({ ok: true, skipped: true, version: VERSION, electron: EXE }));
  process.exit(0);
}

// 机器上已经有一份 Electron（开发目录 / 本地 electron 包 / WHALE_PET_ELECTRON）时，
// 直接整目录复制过来，不重复下 250 MB。--force 才会强制重新下载。
const adopt = [
  String(arg('--from', '') || '').trim(),
  String(process.env.WHALE_PET_ELECTRON || '').trim(),
  path.join(SHELL, 'data', 'electron', 'electron.exe'),
  path.join(SHELL, 'node_modules', 'electron', 'dist', 'electron.exe'),
].filter(Boolean).map((p) => (p.toLowerCase().endsWith('.exe') ? p : path.join(p, 'electron.exe'))).filter((p) => fs.existsSync(p));
if (!FORCE && adopt.length) {
  const from = adopt[0];
  const srcDir = path.dirname(from);
  say(`发现本机已有 Electron：${srcDir}\n  复制到 ${TARGET}（不重新下载）…`);
  try {
    fs.mkdirSync(path.dirname(TARGET), { recursive: true });
    fs.cpSync(srcDir, TARGET, { recursive: true, force: true });
    const okNow = fs.existsSync(EXE);
    if (JSON_OUT) console.log(JSON.stringify({ ok: okNow, adopted: srcDir, electron: okNow ? EXE : '' }));
    else if (okNow) out(`✔ 已复制：${EXE}\n  （来源 ${srcDir}；只下载/复制一次，不注册任何自启）`);
    else out(`✘ 复制后没找到 electron.exe：${EXE}`);
    process.exit(okNow ? 0 : 1);
  } catch (e) { say('  复制失败，改为下载：' + e.message); }
}

fs.mkdirSync(TARGET, { recursive: true });
const zip = path.join(TARGET, ZIP_NAME);
let lastErr = '';
for (const u of urls) {
  try {
    say(`下载 Electron ${VERSION}\n  ${u}`);
    const size = await download(u, zip);
    say(`  完成 ${humanSize(size)}`);
    const sumUrl = u.replace(ZIP_NAME, 'SHASUMS256.txt');
    try {
      const r = await fetch(sumUrl, { signal: AbortSignal.timeout(20000) });
      if (r.ok) {
        const txt = await r.text();
        const line = txt.split('\n').find((l) => l.includes(ZIP_NAME));
        if (line) {
          const want = line.trim().split(/\s+/)[0];
          const got = await sha256(zip);
          if (want && got !== want) throw new Error(`SHA256 不匹配：${got} ≠ ${want}`);
          say('  SHA256 校验通过');
        }
      }
    } catch (e) { say('  （SHA256 校验跳过：' + e.message + '）'); }
    lastErr = '';
    break;
  } catch (e) {
    lastErr = `${u} → ${e.message}`;
    say('  失败：' + e.message);
  }
}
if (lastErr) {
  out(`✘ 下载失败：${lastErr}\n  可以先手动下 ${ZIP_NAME}，放到 ${TARGET} 再重跑本脚本；或用「设置…」里的 electronPath 指到已有的 electron.exe。`);
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, version: VERSION, error: lastErr }));
  process.exit(1);
}

// 解压：Windows 自带 tar 能解 zip（不用引第三方库）
say('解压…');
const r = spawnSync('tar', ['-xf', zip, '-C', TARGET], { windowsHide: true, timeout: 10 * 60 * 1000, encoding: 'utf8' });
if (r.status !== 0 && !fs.existsSync(EXE)) {
  say('tar 解压失败，改用 PowerShell Expand-Archive');
  spawnSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${TARGET}' -Force`], { windowsHide: true, timeout: 10 * 60 * 1000 });
}
try { fs.rmSync(zip, { force: true }); } catch {}

const ok = fs.existsSync(EXE);
if (JSON_OUT) console.log(JSON.stringify({ ok, version: VERSION, electron: ok ? EXE : '' }));
else if (ok) out(`✔ Electron ${VERSION} 就绪：${EXE}\n  （只下载，不注册任何自启；启动时由插件/外壳带 --no-sandbox 起）`);
else out(`✘ 解压后没找到 electron.exe：${EXE}`);
process.exit(ok ? 0 : 1);
