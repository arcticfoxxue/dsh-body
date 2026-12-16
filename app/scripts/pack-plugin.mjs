#!/usr/bin/env node
// 把「桥 + 外壳」装成一个可分发的 DSH 插件包（P4）。
// 产物：<shell>/.build/plugin/ = 一个 npm 包（桥在根，外壳在 shell/），然后 npm pack。
//
//   node scripts/pack-plugin.mjs            # 组装 + pack 到 .build/
//   node scripts/pack-plugin.mjs --no-pack  # 只组装
//
// 只放白名单里的文件；data/、docs/、node_modules/、Cubism Core、鲸语、模型一律不进包。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.join(HERE, '..');
const BRIDGE = path.join(SHELL, 'bridge', 'dsh-pet-bridge');
const BUILD = path.join(SHELL, '.build');
const OUT = path.join(BUILD, 'plugin');

const SHELL_FILES = ['src', 'assets', 'tools', 'patch', 'cli', 'integ', 'scripts', 'locale', 'README.md', 'README.en.md', 'LICENSE', 'THIRD-PARTY.txt', '许可.md', 'CHANGELOG.md', 'package.json'];

function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch {} }
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, ent.name), d = path.join(to, ent.name);
    if (ent.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

rmrf(OUT);
fs.mkdirSync(OUT, { recursive: true });

// 桥：lib + cordis.patch.yml + package.json（作为插件入口）
copyDir(path.join(BRIDGE, 'lib'), path.join(OUT, 'lib'));
fs.copyFileSync(path.join(BRIDGE, 'cordis.patch.yml'), path.join(OUT, 'cordis.patch.yml'));

// 外壳：作为包内资源 shell/
for (const name of SHELL_FILES) {
  const s = path.join(SHELL, name);
  if (!fs.existsSync(s)) continue;
  const d = path.join(OUT, 'shell', name);
  if (fs.statSync(s).isDirectory()) copyDir(s, d);
  else { fs.mkdirSync(path.dirname(d), { recursive: true }); fs.copyFileSync(s, d); }
}

const bridgePkg = JSON.parse(fs.readFileSync(path.join(BRIDGE, 'package.json'), 'utf8'));
const shellPkg = JSON.parse(fs.readFileSync(path.join(SHELL, 'package.json'), 'utf8'));
const pkg = {
  name: bridgePkg.name,
  version: shellPkg.version,
  description: 'DSH 桌宠：桥（DSH 插件）+ 外壳（Electron 资源）。鲸语/模型/Core 由用户自备，不分发。',
  type: 'module',
  main: 'lib/index.js',
  exports: {
    '.': './lib/index.js',
    './shell': './shell/src/main.js',
    './icon': './shell/assets/icon-256.png',
    './locale/*.json': './shell/locale/*.json',
    './package.json': './package.json',
  },
  dsh: { bundle: { patch: './cordis.patch.yml' } },
  files: ['lib/', 'shell/', 'cordis.patch.yml'],
  dependencies: {},
  license: 'MIT',
  engines: { node: '>=20' },
};
fs.writeFileSync(path.join(OUT, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');

// 体积检查：> 2 MB 直接失败（红线）
let bytes = 0, files = 0;
(function walk(d) {
  for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, ent.name);
    if (ent.isDirectory()) walk(p);
    else { bytes += fs.statSync(p).size; files++; }
  }
})(OUT);
const kb = (bytes / 1024).toFixed(1);
console.log(`组装完成：${OUT}\n  ${files} 个文件 / ${kb} KB`);
const forbidden = ['data/', 'docs/', 'node_modules/', 'live2dcubismcore', '.whl'];
(function check(d, rel = '') {
  for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
    const r = rel + ent.name;
    for (const f of forbidden) if ((r + '/').includes(f)) console.log('  ⚠ 不该进包：' + r);
    if (ent.isDirectory()) check(path.join(d, ent.name), r + '/');
  }
})(OUT);

if (process.argv.includes('--no-pack')) process.exit(bytes > 2 * 1024 * 1024 ? 1 : 0);
for (const f of fs.readdirSync(BUILD)) if (f.endsWith('.tgz')) rmrf(path.join(BUILD, f));
// 不解析 npm 的 JSON 输出、也不抓它的管道（有些受限终端里子进程拿不到管道）：直接看产物。
spawnSync('npm', ['pack', '--pack-destination', BUILD, '--cache', path.join(BUILD, '.npm-cache')], { cwd: OUT, stdio: 'inherit', shell: true, timeout: 300000 });
const tgzName = fs.readdirSync(BUILD).find((f) => f.endsWith('.tgz'));
if (!tgzName) {
  console.error('npm pack 没有产出 tarball（npm 不在 PATH？或写不了 .build/？）');
  process.exit(1);
}
const tgz = path.join(BUILD, tgzName);
const sz = fs.statSync(tgz).size;
console.log(`tarball：${tgz}\n  ${(sz / 1024).toFixed(1)} KB${sz > 2 * 1024 * 1024 ? '  ⚠ 超过 2 MB' : ''}`);
process.exit(sz > 2 * 1024 * 1024 ? 1 : 0);
