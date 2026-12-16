#!/usr/bin/env node
// 干净卸载桌宠插件（为「从零装一遍」准备）。
//
//   node scripts/pet-uninstall.mjs                 # 只打印计划（dry-run，默认）
//   node scripts/pet-uninstall.mjs --yes           # 真正卸载（保留数据目录）
//   node scripts/pet-uninstall.mjs --yes --purge-data     # 连数据目录一起删（真正的从零）
//   node scripts/pet-uninstall.mjs --yes --purge-data --purge-electron   # 连 Electron 一起删（重下 250MB）
//
// 只删「插件装出来的东西」：profile 依赖/bundles 条目、node_modules/dsh-pet-bridge、
// 数据目录、Electron 副本、稳定位置的 tgz、桥的状态文件。
// **绝不碰**：鲸语仓库、模型目录、Cubism Core、仓库里的源码、DSH 本体。
// 卸载后要完整重启 DSH。
import fs from 'node:fs';
import path from 'node:path';

const YES = process.argv.includes('--yes');
const PURGE_DATA = process.argv.includes('--purge-data');
const PURGE_ELECTRON = process.argv.includes('--purge-electron');
const KEEP_TGZ = process.argv.includes('--keep-tgz');
const HOME = process.env.USERPROFILE || process.env.HOME || '';
const PROFILE_NAME = process.env.DSH_PROFILE || 'desktop';
const PROFILE = path.join(HOME, '.dsh', 'profiles', PROFILE_NAME);
const NAME = 'dsh-pet-bridge';
const DEST = path.join(PROFILE, 'node_modules', NAME);
const DATA = path.join(HOME, '.dsh', 'pets', PROFILE_NAME);
const ELECTRON = path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'), 'whale-pet');
const DIST = path.join(HOME, '.dsh', 'dist');
const STATE = path.join(HOME, '.dsh', 'pet-bridge.json');
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const size = (p) => { try { const s = fs.statSync(p); return s.isDirectory() ? '(目录)' : (s.size / 1024).toFixed(1) + ' KB'; } catch { return '?'; } };

let pkg = null;
try { pkg = JSON.parse(fs.readFileSync(path.join(PROFILE, 'package.json'), 'utf8')); } catch {}
const dep = pkg?.dependencies?.[NAME];
const inBundles = (pkg?.dsh?.profile?.bundles || []).includes(NAME);

const steps = [];
steps.push(['profile 依赖', dep ? `移除 "${NAME}": "${dep}"` : '（本来就没有）', !!dep]);
steps.push(['profile bundles', inBundles ? `移除 ${NAME}` : '（本来就没有）', inBundles]);
steps.push(['安装目录', `${DEST}（${size(DEST)}）`, exists(DEST)]);
steps.push(['数据目录', `${DATA}（${PURGE_DATA ? '整个删掉：config/voice/日志/缓存' : '保留：config/voice 不删'}）`, PURGE_DATA && exists(DATA)]);
steps.push(['Electron 副本', `${ELECTRON}（${PURGE_ELECTRON ? '删掉，下次要重下/重拷贝 250 MB' : '保留'}）`, PURGE_ELECTRON && exists(ELECTRON)]);
steps.push(['稳定位置的 tgz', `${DIST}\\${NAME}-*.tgz（${KEEP_TGZ ? '保留' : '删掉'}）`, !KEEP_TGZ]);
steps.push(['桥状态文件', STATE, exists(STATE)]);

console.log('卸载计划（只删插件装出来的东西；鲸语/模型/Core/仓库源码一律不碰）');
for (const [what, detail, will] of steps) console.log(`  ${will ? '×' : ' '} ${what.padEnd(14)} ${detail}`);
if (!YES) { console.log('\n这是 dry-run。确认后加 --yes；要从零装就连 --purge-data（可选 --purge-electron）。'); process.exit(0); }

if (pkg && (dep || inBundles)) {
  const pkgFile = path.join(PROFILE, 'package.json');
  fs.copyFileSync(pkgFile, path.join(PROFILE, `package.json.before-uninstall-${Date.now()}`));
  if (dep) delete pkg.dependencies[NAME];
  if (inBundles) pkg.dsh.profile.bundles = pkg.dsh.profile.bundles.filter((b) => b !== NAME);
  fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
  console.log('✔ 已从 profile 移除依赖与 bundles 条目');
}
if (exists(DEST)) { fs.rmSync(DEST, { recursive: true, force: true }); console.log('✔ 已删安装目录'); }
if (PURGE_DATA && exists(DATA)) {
  // 数据目录里可能有 Electron 进程正开着的文件；让它先被重启收掉（提示改成软失败）
  try { fs.rmSync(DATA, { recursive: true, force: true }); console.log('✔ 已删数据目录'); }
  catch (e) { console.log('⚠ 数据目录删不干净（进程还占着？）：', e.message); }
}
if (PURGE_ELECTRON && exists(ELECTRON)) {
  try { fs.rmSync(ELECTRON, { recursive: true, force: true }); console.log('✔ 已删 Electron 副本'); }
  catch (e) { console.log('⚠ Electron 删不掉：', e.message); }
}
if (!KEEP_TGZ) {
  try {
    for (const f of fs.readdirSync(DIST)) if (f.startsWith(NAME) && f.endsWith('.tgz')) fs.rmSync(path.join(DIST, f), { force: true });
    console.log('✔ 已删稳定位置的 tgz');
  } catch {}
}
if (exists(STATE)) { try { fs.rmSync(STATE, { force: true }); console.log('✔ 已删桥状态文件'); } catch {} }

console.log('\n卸载完成。**请完整重启 DSH**（不重启的话，正在跑的外壳和插件还活着）。');
