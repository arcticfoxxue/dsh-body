#!/usr/bin/env node
// 手动安装桌宠插件（等价 `dsh plugin add <tarball>`，用于机器上没有 dsh CLI 的情况）。
//
//   node scripts/pet-install.mjs                # 只打印计划（dry-run，默认）
//   node scripts/pet-install.mjs --check        # 体检当前安装状态，不改任何东西
//   node scripts/pet-install.mjs --yes          # 真正安装
//   node scripts/pet-install.mjs --yes --tgz <path/to/dsh-pet-bridge-x.y.z.tgz>
//
// 它只碰三处：
//   1) <profile>/node_modules/dsh-pet-bridge（换成解包后的真实目录）
//   2) <profile>/package.json（依赖改 file:，bundles 里补上插件）
//   3) ~/.dsh/dist/<tgz>（把包放稳定位置，.build 会被重新打包清掉）
// 不碰鲸语、模型、Cubism Core、仓库源码、DSH 本体。
// 装完要**完整重启 DSH** 才生效。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.join(HERE, '..');
const YES = process.argv.includes('--yes');
const CHECK = process.argv.includes('--check');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const NAME = 'dsh-pet-bridge';
const HOME = process.env.USERPROFILE || process.env.HOME || '';
const PROFILE_NAME = process.env.DSH_PROFILE || 'desktop';
const PROFILE = path.join(HOME, '.dsh', 'profiles', PROFILE_NAME);
const DIST = path.join(HOME, '.dsh', 'dist');
const DEST = path.join(PROFILE, 'node_modules', NAME);
const ELECTRON = path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'whale-pet', 'electron', 'electron.exe');

function findTgz() {
  const explicit = arg('--tgz', '');
  if (explicit) return path.resolve(explicit);
  const build = path.join(SHELL, '.build');
  try {
    const list = fs.readdirSync(build).filter((f) => f.endsWith('.tgz')).map((f) => path.join(build, f));
    list.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    if (list[0]) return list[0];
  } catch {}
  // 再找仓库自带的 dist/：从 GitHub 下载的仓库里没有 .build（被 .gitignore 排除），只有 dist/<包名>-<版本>.tgz。
  // 少了这一步，新用户照着 README 敲第一条命令就会得到「找不到 tarball」。
  for (const dir of [path.join(SHELL, 'dist'), path.join(SHELL, '..', 'dist')]) {
    try {
      const list = fs.readdirSync(dir).filter((f) => f.startsWith(NAME) && f.endsWith('.tgz')).map((f) => path.join(dir, f));
      list.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      if (list[0]) return list[0];
    } catch {}
  }
  // 退而求其次：~/.dsh/dist 里已有的包（重装场景，.build 已经清掉）
  try {
    const list = fs.readdirSync(DIST).filter((f) => f.startsWith(NAME) && f.endsWith('.tgz')).map((f) => path.join(DIST, f));
    list.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    if (list[0]) return list[0];
  } catch {}
  return '';
}
const readPkg = () => JSON.parse(fs.readFileSync(path.join(PROFILE, 'package.json'), 'utf8'));
const isLink = (p) => { try { const st = fs.lstatSync(p); return st.isSymbolicLink() || (st.isDirectory() && st.isSymbolicLink()); } catch { return false; } };
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };

if (CHECK) {
  const fails = [];
  const ok = (c, m) => { console.log(`${c ? '✔' : '✘'} ${m}`); if (!c) fails.push(m); };
  const pkg = readPkg();
  ok(!isLink(DEST), isLink(DEST)
    ? `安装目录是链接（开发安装）：${(() => { try { return fs.readlinkSync(DEST); } catch { return '?'; } })()} —— 重跑 pet-install 才会变成真实目录`
    : '安装目录是真实目录（不是 link 安装）');
  ok(exists(path.join(DEST, 'lib', 'index.js')), `安装目录存在：${DEST}`);
  ok(exists(path.join(DEST, 'shell', 'src', 'main.js')), '外壳资源 <install>/shell/src/main.js');
  ok(exists(path.join(DEST, 'shell', 'tools', 'tts-voice.mjs')), '外壳自带的 TTS 脚本在位（朗读要用它）');
  try {
    const ip = JSON.parse(fs.readFileSync(path.join(DEST, 'package.json'), 'utf8'));
    ok(ip.name === NAME && !!ip.dsh?.bundle?.patch, `包元数据：${ip.name}@${ip.version}，patch=${ip.dsh?.bundle?.patch}`);
  } catch (e) { ok(false, '安装目录里的 package.json 读不出来：' + e.message); }
  const dep = String(pkg.dependencies?.[NAME] || '');
  ok(dep.startsWith('file:') && exists(dep.slice(5)), `profile 依赖指向本地包：${dep || '(缺)'}`);
  ok((pkg.dsh?.profile?.bundles || []).includes(NAME), 'profile bundles 里有这个插件');
  ok(exists(ELECTRON), `Electron：${ELECTRON}`);
  const health = await (async (u) => { try { const r = await fetch(u, { signal: AbortSignal.timeout(2500) }); return r.ok ? await r.json() : null; } catch { return null; } })('http://127.0.0.1:61944/health');
  ok(!!health, '桥 61944 在线（DSH 已加载插件）');
  if (health) ok(health.desktop?.status === 'running', `桥报外壳状态：${health.desktop?.status}${health.desktop?.error ? '｜' + health.desktop.error : ''}`);
  // 外壳到底跑的是哪一份：安装副本 vs 仓库里的开发副本。
  // 两者混用时，配置里指向安装目录的绝对路径（TTS 脚本等）会失效，表现是「开了朗读却没声音」。
  const st = await (async (u) => { try { const r = await fetch(u, { signal: AbortSignal.timeout(2500) }); return r.ok ? await r.json() : null; } catch { return null; } })('http://127.0.0.1:61943/status');
  if (st) {
    const want = path.join(DEST, 'shell').toLowerCase();
    const got = String(st.appRoot || '').toLowerCase();
    ok(got === want, got === want
      ? `运行中的外壳来自安装副本：${st.appRoot}`
      : `运行中的外壳不是安装副本：${st.appRoot}（期望 ${path.join(DEST, 'shell')}）—— 重装/完整重启 DSH 一下，否则配置里指向安装目录的路径会错位`);
  }
  console.log(fails.length ? `\n${fails.length} 项不通过` : '\n安装状态正常');
  process.exit(fails.length ? 1 : 0);
}

const tgz = findTgz();
const stablePlan = tgz ? path.join(DIST, path.basename(tgz)) : '';
const pkg = exists(path.join(PROFILE, 'package.json')) ? readPkg() : null;

console.log('安装计划');
console.log('  插件包     ', tgz || '(找不到！先跑 node scripts/pack-plugin.mjs)');
console.log('  profile    ', PROFILE);
console.log('  安装到     ', DEST, isLink(DEST) ? '（当前是 link 安装，会换成真实目录）' : (exists(DEST) ? '（当前已有真实目录，会覆盖）' : '（当前没有）'));
console.log('  拷贝到     ', stablePlan || '(无)');
console.log('  依赖改为   ', `"${NAME}": "file:${(stablePlan || '').replace(/\\/g, '/')}"`);
console.log('  bundles    ', pkg && (pkg.dsh?.profile?.bundles || []).includes(NAME) ? '已包含，无需改' : '会补上');
console.log('  不碰       鲸语 / 模型 / Cubism Core / 仓库源码');
if (!YES) { console.log('\n这是 dry-run。确认无误后加 --yes 执行；装完要完整重启 DSH。'); process.exit(0); }

if (!tgz) { console.error('找不到 tarball：先 node scripts/pack-plugin.mjs'); process.exit(2); }
if (!pkg) { console.error('profile 里没有 package.json：' + PROFILE); process.exit(2); }

// 1) 包放稳定位置
fs.mkdirSync(DIST, { recursive: true });
const stable = path.join(DIST, path.basename(tgz));
if (path.resolve(stable) !== path.resolve(tgz)) fs.copyFileSync(tgz, stable);
console.log('✔ 包已放到', stable);

// 2) 替换安装目录（junction 用 rmdir 只删链接，不碰目标内容）
if (exists(DEST)) {
  if (isLink(DEST)) {
    spawnSync('cmd', ['/c', 'rmdir', DEST], { stdio: 'ignore', windowsHide: true });
  } else {
    fs.rmSync(DEST, { recursive: true, force: true });
  }
}
fs.mkdirSync(DEST, { recursive: true });
const x = spawnSync('tar', ['-xzf', stable, '-C', DEST, '--strip-components=1'], { stdio: 'inherit', windowsHide: true });
if (x.status !== 0 || !exists(path.join(DEST, 'lib', 'index.js'))) { console.error('✘ 解包失败'); process.exit(1); }
console.log('✔ 已解包到', DEST);

// 3) 改 profile 的依赖 + bundles（先备份）
const pkgFile = path.join(PROFILE, 'package.json');
fs.copyFileSync(pkgFile, path.join(PROFILE, `package.json.before-install-${Date.now()}`));
const spec = 'file:' + stable.replace(/\\/g, '/');
pkg.dependencies = pkg.dependencies || {};
pkg.dependencies[NAME] = spec;
pkg.dsh = pkg.dsh || {};
pkg.dsh.profile = pkg.dsh.profile || {};
const bundles = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : [];
if (!bundles.includes(NAME)) bundles.push(NAME);
pkg.dsh.profile.bundles = bundles;
fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
console.log('✔ 依赖改为', spec);
console.log('✔ bundles 已包含', NAME);

if (!exists(ELECTRON)) {
  console.log('\n⚠ 还没装 Electron：跑一次 node shell/tools/install-electron.mjs（首次下载/复制约 250 MB）');
}
console.log('\n装完了。**请完整重启 DSH**，然后跑：node scripts/pet-install.mjs --check');
