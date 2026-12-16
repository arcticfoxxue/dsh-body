#!/usr/bin/env node
// 校验打包产物「像不像一个能装的 DSH 插件」（P4）：没有 dsh CLI 时的静态+动态自证。
//
//   node scripts/verify-bundle.mjs [tarball]
//
// 检查项：tarball 结构、package.json 字段、dsh.bundle.patch 指向、patch 里挂载的包名是否就是这个包、
// 入口可 import 且导出 apply、外壳资源在 shell/、没有 data/docs/Core/鲸语/模型。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.join(HERE, '..');
const BUILD = path.join(SHELL, '.build');
const tarball = path.resolve(process.argv[2] || fs.readdirSync(BUILD).filter((f) => f.endsWith('.tgz')).map((f) => path.join(BUILD, f)).pop() || '');
if (!tarball || !fs.existsSync(tarball)) { console.error('找不到 tarball，先跑 node scripts/pack-plugin.mjs'); process.exit(2); }

const TMP = path.join(BUILD, 'verify');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
// stdio:ignore：有些受限终端里子进程拿不到管道，解包本身不需要输出
const x = spawnSync('tar', ['-xzf', tarball, '-C', TMP], { windowsHide: true, stdio: 'ignore' });
if (x.status !== 0) { console.error('解包失败'); process.exit(1); }
const PKG = path.join(TMP, 'package');

// 真实文件清单（不依赖 tar -t 的输出管道）
const entries = [];
(function walk(d, rel) {
  for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
    const r = rel ? rel + '/' + ent.name : ent.name;
    if (ent.isDirectory()) walk(path.join(d, ent.name), r);
    else entries.push(r);
  }
})(PKG, '');

const fails = [];
const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) fails.push(m); };
const pkg = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8'));
const patchPath = path.join(PKG, pkg.dsh?.bundle?.patch || '');
const patchTxt = fs.existsSync(patchPath) ? fs.readFileSync(patchPath, 'utf8') : '';

ok(typeof pkg.name === 'string' && pkg.name.length > 0, `包名 ${pkg.name}@${pkg.version}`);
ok(!!pkg.dsh?.bundle?.patch && fs.existsSync(patchPath), `dsh.bundle.patch → ${pkg.dsh?.bundle?.patch}（文件存在）`);
const mounted = [...patchTxt.matchAll(/^\s*name:\s*(\S+)\s*$/gm)].map((m) => m[1]);
ok(mounted.length > 0 && mounted.every((n) => n === pkg.name), `patch 挂载的包名与包一致：${mounted.join(',')}`);
ok(/- insert:/.test(patchTxt) && /\bid:/.test(patchTxt), 'patch 里有 insert + id');
const mainFile = path.join(PKG, pkg.main || 'index.js');
ok(fs.existsSync(mainFile), `入口存在：${pkg.main}`);
const mod = await import('file:///' + mainFile.replace(/\\/g, '/')).catch((e) => null);
ok(mod && typeof mod.apply === 'function', '入口能 import 且导出 apply()');
ok(fs.existsSync(path.join(PKG, 'shell', 'src', 'main.js')), '外壳作为包内资源 shell/src/main.js');
ok(fs.existsSync(path.join(PKG, 'shell', 'tools', 'wizard.mjs')), '向导随包（shell/tools/wizard.mjs）');
ok(fs.existsSync(path.join(PKG, 'shell', 'tools', 'doctor.mjs')), 'doctor 随包（shell/tools/doctor.mjs）');
ok(fs.existsSync(path.join(PKG, 'shell', 'patch', 'apply-jingyu.mjs')), '补丁脚本随包（shell/patch/）');

// 红线：这些绝不能出现在包里
const banned = [
  [/^shell\/data\//, '外壳运行期数据 data/'],
  [/^shell\/docs\//, 'docs/ 截图'],
  [/live2dcubismcore/i, 'Cubism Core（Live2D 专有，不分发）'],
  [/jingyu-live2d-agent/i, '鲸语（无 license，不分发）'],
  [/\.model3\.json$|\.moc3$|\.exp3\.json$|\.motion3\.json$/i, '模型文件'],
  [/(^|\/)node_modules\//, 'node_modules'],
];
for (const [re, label] of banned) {
  const hit = entries.filter((e) => re.test(e));
  ok(hit.length === 0, `包里没有${label}${hit.length ? '（命中 ' + hit.slice(0, 3).join(',') + '）' : ''}`);
}

const size = fs.statSync(tarball).size;
ok(size < 2 * 1024 * 1024, `tarball ${(size / 1024).toFixed(1)} KB < 2 MB`);

fs.rmSync(TMP, { recursive: true, force: true });
console.log(fails.length ? `\n${fails.length} 项失败` : `\n✔ ${path.basename(tarball)} 结构自证通过`);
process.exit(fails.length ? 1 : 0);
