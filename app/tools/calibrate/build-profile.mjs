#!/usr/bin/env node
// 标定第 2 步（P1）：涂色图 → pet-profile.json（+ 预览图）。
//
//   node tools/calibrate/build-profile.mjs --painted painted.png --kit paint-kit/kit.json \
//        --out "<模型目录>/pet-profile.json" [--preview preview.png] [--cols 120 --rows 200]
//
// 真正干活的是同目录的 build_profile.py（用 Pillow 读图，避免给外壳引 npm 依赖）；
// 本脚本只负责找 Python、把结果转成人话，并顺手校验生成的档案。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.join(HERE, '..', '..');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };

const painted = path.resolve(arg('--painted', ''));
const kit = path.resolve(arg('--kit', 'kit.json'));
const out = path.resolve(arg('--out', ''));
const preview = arg('--preview', '') ? path.resolve(arg('--preview', '')) : path.join(path.dirname(out), 'pet-profile-preview.png');
const cols = arg('--cols', '120'), rows = arg('--rows', '200');
if (!painted || !fs.existsSync(painted)) { console.error('缺少 --painted <涂色图.png>'); process.exit(2); }
if (!fs.existsSync(kit)) { console.error('缺少 --kit <kit.json>（先跑 make-kit.mjs）'); process.exit(2); }
if (!out) { console.error('缺少 --out <pet-profile.json>'); process.exit(2); }

const CFG = createRequire(path.join(SHELL, 'src', 'x.js'))(path.join(SHELL, 'src', 'config.js'));
const R = CFG.resolve(CFG.load());
const py = R.python;

const r = spawnSync(py, [...(R.pythonArgs || []), path.join(HERE, 'build_profile.py'),
  '--painted', painted, '--kit', kit, '--out', out,
  '--cols', String(cols), '--rows', String(rows), '--preview', preview,
], { stdio: 'inherit', windowsHide: true, timeout: 20 * 60 * 1000 });

if (r.error) {
  console.error('起不了 Python：' + r.error.message);
  console.error('可以在「设置…」里填 pythonPath；本工具需要 Pillow（python -m pip install pillow）。');
  process.exit(1);
}
if (r.status !== 0 || !fs.existsSync(out)) {
  console.error('生成失败（exit ' + r.status + '）。常见原因：Pillow 没装、painted.png 尺寸/颜色不对。');
  process.exit(1);
}

// 顺手校验：读回来交给 pet-profile 的校验器
try {
  const mod = createRequire(path.join(SHELL, 'src', 'x.js'))(path.join(SHELL, 'src', 'pet-profile.js'));
  const raw = JSON.parse(fs.readFileSync(out, 'utf8'));
  const errs = mod.validate(raw);
  if (errs.length) { console.error('✘ 档案校验不过：' + errs.join('；')); process.exit(1); }
  const p = mod.load(path.dirname(out));
  console.log(`✔ 档案已写入 ${out}`);
  console.log(`  状态 ${p.describe.label}｜${p.describe.zones} 区 / ${p.describe.parts} 挂点｜预览 ${preview}`);
  console.log('  下一步：POST /profile/reload 让外壳重读，再 GET /zone-selftest?per=40 逐区核对。');
} catch (e) {
  console.error('写完了但校验读不回来：' + e.message);
  process.exit(1);
}
