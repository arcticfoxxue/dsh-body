#!/usr/bin/env node
// Python 兜底下载（P4-1b）：只在「pythonPath / WHALE_PET_PYTHON / DSH 自带 runtime / python / py -3」
// 五条都探测不到时才用。下 PSF embeddable 包（约 11 MB），解到 <data>/python/，只给鲸语用
// （鲸语只用标准库，embeddable 够）。
//
//   node tools/install-python.mjs [--version 3.12.10] [--force] [--json]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.join(HERE, '..');
const JSON_OUT = process.argv.includes('--json');
const FORCE = process.argv.includes('--force');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const CFG = createRequire(path.join(SHELL, 'src', 'x.js'))(path.join(SHELL, 'src', 'config.js'));
const DATA = CFG.DATA_DIR;
const VERSION = String(arg('--version', process.env.WHALE_PET_PYTHON_VERSION || '3.12.10')).trim();
const TARGET = path.join(DATA, 'python');
const EXE = path.join(TARGET, 'python.exe');
const ZIP = path.join(DATA, `python-${VERSION}-embed-amd64.zip`);
const URLS = [
  `https://www.python.org/ftp/python/${VERSION}/python-${VERSION}-embed-amd64.zip`,
  `https://npmmirror.com/mirrors/python/${VERSION}/python-${VERSION}-embed-amd64.zip`,
];
const say = (m) => { if (!JSON_OUT) console.log(m); };
const human = (n) => (n / 1024 / 1024).toFixed(1) + ' MB';

function usable(exe) {
  if (!fs.existsSync(exe)) return false;
  const r = spawnSync(exe, ['-c', 'import json,http.server,urllib.request;print("ok")'], { encoding: 'utf8', timeout: 20000, windowsHide: true });
  if (!(r.status === 0 && String(r.stdout).includes('ok'))) return false;
  // 再验「脚本目录在 sys.path 里」——鲸语 server.py 的 `from compiler import ...` 就靠这个。
  // embeddable 带 ._pth 时会失败，这一条就是用来抓它的。
  const dir = path.join(DATA, '.pyprobe');
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.py'), 'from b import v\nprint(v)\n');
    fs.writeFileSync(path.join(dir, 'b.py'), 'v = "sibling-ok"\n');
    const r2 = spawnSync(exe, [path.join(dir, 'a.py')], { encoding: 'utf8', timeout: 20000, windowsHide: true });
    return r2.status === 0 && String(r2.stdout).includes('sibling-ok');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

if (!FORCE && usable(EXE)) {
  say(`✔ 自带 Python 已就绪：${EXE}`);
  if (JSON_OUT) console.log(JSON.stringify({ ok: true, skipped: true, python: EXE, version: VERSION }));
  process.exit(0);
}

fs.mkdirSync(TARGET, { recursive: true });
let ok = false, err = '';
for (const u of URLS) {
  try {
    say(`下载 Python ${VERSION}\n  ${u}`);
    const r = await fetch(u, { signal: AbortSignal.timeout(10 * 60 * 1000), redirect: 'follow' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 5 * 1024 * 1024) throw new Error('文件太小，可能不是完整包');
    fs.writeFileSync(ZIP, buf);
    say(`  完成 ${human(buf.length)}`);
    const t = spawnSync('tar', ['-xf', ZIP, '-C', TARGET], { windowsHide: true, timeout: 5 * 60 * 1000 });
    if (t.status !== 0 && !fs.existsSync(EXE)) throw new Error('解压失败（tar 解不了这个 zip）');
    // 关键：embeddable 包带 python312._pth，会让解释器进「隔离模式」——
    // 脚本目录不在 sys.path，鲸语 server.py 里 `from compiler import ...` 直接 ModuleNotFoundError。
    // 实测（2026-11-09）：把 ._pth 改名禁用后，sys.path = [脚本目录, python312.zip, exe 目录]，鲸语正常起。
    for (const f of fs.readdirSync(TARGET)) {
      if (f.endsWith('._pth')) { try { fs.renameSync(path.join(TARGET, f), path.join(TARGET, f + '.disabled')); } catch {} }
    }
    ok = usable(EXE);
    if (!ok) throw new Error('解压后 python.exe 跑不起来');
    fs.rmSync(ZIP, { force: true });
    err = '';
    break;
  } catch (e) {
    err = `${u} → ${e.message}`;
    say('  失败：' + e.message);
  }
}

if (JSON_OUT) console.log(JSON.stringify({ ok, version: VERSION, python: ok ? EXE : '', error: ok ? '' : err }));
else if (ok) console.log(`✔ 自带 Python ${VERSION} 就绪：${EXE}\n  外壳的 Python 探测会自动用它（第 3 顺位之后）。`);
else { console.error(`✘ 没下成：${err}`); console.error('  也可以直接装 Python 3.10+，或在「设置…」里填 pythonPath。'); }
process.exit(ok ? 0 : 1);
