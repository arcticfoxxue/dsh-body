#!/usr/bin/env node
// 桌宠体检（P2 · doctor）：12 项逐条 ✔/✘，每条都给「怎么修」。
// 用法：
//   node tools/doctor.mjs                     # 人类可读
//   node tools/doctor.mjs --json              # 给向导 / CI 用
//   node tools/doctor.mjs --shell <外壳目录>   # 默认用本脚本所在目录的上一级
// 退出码：全绿 0；有 ✘ 1（「需人工确认」的项不影响退出码）。
//
// 注意：doctor 会起子进程（补丁 --check / python --version / powershell 查音色）。
// 如果把它塞进 DSH 的工具沙箱里跑，子进程拿不到管道会 EPERM —— 那种情况下本脚本会标「!」并说明，
// 不当成红项：请在普通终端（或外壳自己）里跑。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : dflt; };
const SHELL = path.resolve(arg('--shell', path.join(HERE, '..')));
const JSON_OUT = process.argv.includes('--json');
const CFG_FILE = (() => {
  try {
    const m = createRequire(path.join(SHELL, 'src', 'x.js'))(path.join(SHELL, 'src', 'config.js'));
    return m.CFG_FILE;
  } catch { return path.join(SHELL, 'data', 'config.json'); }
})();
const EXPECTED_DSH = '0.2.1-rc.2';

const items = [];
const add = (name, level, detail, fix) => items.push({ name, level, ok: level === 'ok', detail, fix: level === 'ok' ? '' : fix });

const readCfg = () => { try { return JSON.parse(fs.readFileSync(CFG_FILE, 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; } };
const cfg = readCfg();
const cfgGet = (k, d = '') => String(cfg[k] ?? d).trim();
const exists = (p) => { try { return !!p && fs.existsSync(p); } catch { return false; } };
const EPERM = (r) => !!(r && r.error && (r.error.code === 'EPERM' || /EPERM/.test(String(r.error.message))));
const firstLine = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean)[0] || '';

async function httpJson(url, timeoutMs = 2500) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ac.signal });
    const txt = await r.text();
    try { return { ok: r.ok, status: r.status, json: JSON.parse(txt) }; } catch { return { ok: r.ok, status: r.status, text: txt }; }
  } catch (e) { return { ok: false, error: String(e.message || e) }; } finally { clearTimeout(t); }
}
const portUp = async (url) => (await httpJson(url)).ok === true;

// ── 1 鲸语仓库 ──
const repo = cfgGet('jingyuRepo');
const repoOk = !!repo && exists(path.join(repo, 'server.py'));
add('鲸语仓库', repoOk ? 'ok' : 'fail', repoOk ? repo : (repo || '(未填)'),
  '在「设置…」里填鲸语目录（含 server.py 的那一层）。鲸语无 license，本项目不分发，要自己下载 1.4.0-beta.3。');

// ── 2 鲸语补丁（9 处）──
let patchLevel = 'fail', patchDetail = '鲸语目录未填，跳过';
if (repo) {
  const r = spawnSync(process.execPath, [path.join(SHELL, 'patch', 'apply-jingyu.mjs'), '--repo', repo, '--check', '--json'], { encoding: 'utf8' });
  if (EPERM(r)) { patchLevel = 'warn'; patchDetail = '被沙箱限制，起不了子进程：请在普通终端里跑这条检查'; }
  else {
    try {
      const j = JSON.parse(r.stdout);
      const bad = (j.items || []).filter((x) => !x.ok).map((x) => x.id);
      patchLevel = j.ok === true && j.versionOk === true ? 'ok' : 'fail';
      patchDetail = `${(j.items || []).length - bad.length}/${(j.items || []).length} ok，版本 ${j.version || '?'}${bad.length ? '，缺：' + bad.join(',') : ''}`;
    } catch { patchDetail = firstLine(r.stderr) || firstLine(r.stdout) || '补丁脚本没有输出'; }
  }
}
add('鲸语补丁', patchLevel, patchDetail,
  'node patch/apply-jingyu.mjs --repo "<鲸语>"；9 项全 ok 才算打全（换装/表情靠 sticky + expressions）。');

// ── 3 模型目录 ──
const modelDir = cfgGet('modelDir');
let model3 = '';
try { model3 = fs.readdirSync(modelDir).find((f) => f.toLowerCase().endsWith('.model3.json')) || ''; } catch {}
const countJson = (d) => { try { return fs.readdirSync(path.join(modelDir, d)).filter((f) => f.endsWith('.json')).length; } catch { return 0; } };
const exp3 = countJson('Exp3'), anim = countJson('Animation');
add('模型目录', model3 ? 'ok' : 'fail',
  model3 ? `${model3}｜Exp3 ${exp3} 个｜Animation ${anim} 个` : (modelDir || '(未填)'),
  '选一个含 *.model3.json 的目录（模型作者禁止再分发，必须自己准备）。缺 Exp3 会没有表情、缺 Animation 会没有手势。');

// ── 4 Cubism Core ──
const core = repo ? path.join(repo, 'web', 'vendor', 'live2dcubismcore.min.js') : '';
add('Cubism Core', core && exists(core) ? 'ok' : 'fail', core ? (exists(core) ? core : core + '（不存在）') : '鲸语目录未填',
  '把 live2dcubismcore.min.js 放到 <鲸语>/web/vendor/。Core 是 Live2D 专有授权：不进任何仓库、不分发。');

// ── 5 Python（pythonPath → WHALE_PET_PYTHON → DSH runtime → python → py -3）──
let pyLevel = 'fail', pyDetail = '探测失败';
try {
  const CFG = createRequire(path.join(SHELL, 'src', 'x.js'))(path.join(SHELL, 'src', 'config.js'));
  const R = CFG.resolve(cfg);
  let probe = spawnSync(R.python, [...(R.pythonArgs || []), '-c', 'import sys;print(sys.version.split()[0])'], { encoding: 'utf8', timeout: 8000 });
  if (EPERM(probe)) { pyLevel = 'warn'; pyDetail = `找到 ${R.python}（${R.pythonSource}），但沙箱里起不了子进程，无法验版本`; }
  else if (probe.status !== 0) {
    const py2 = CFG.findPyLauncher();
    const p2 = spawnSync(py2.cmd, [...py2.args, '-c', 'import sys;print(sys.version.split()[0])'], { encoding: 'utf8', timeout: 8000 });
    if (p2.status === 0) { pyLevel = 'ok'; pyDetail = `python 不在 PATH，但 py -3 可用 → Python ${String(p2.stdout).trim()}`; }
    else if (!EPERM(p2)) pyDetail = `${R.python} 起不来：${firstLine(probe.stderr) || 'exit ' + probe.status}`;
  } else { pyLevel = 'ok'; pyDetail = `${R.python} → Python ${String(probe.stdout).trim()}（来源 ${R.pythonSource}）`; }
} catch (e) { pyDetail = '读 config.js 失败：' + e.message; }
add('Python', pyLevel, pyDetail, '装 Python 3.10+ 并在「设置…」填 pythonPath；鲸语只用标准库，不需要 pip install。');

// ── 6 端口 61942 / 61943 / 61944 ──
const stagePort = cfgGet('stagePort', 61942), moodPort = cfgGet('moodPort', 61943);
const p42 = await portUp(`http://127.0.0.1:${stagePort}/api/state`);
const p43 = await httpJson(`http://127.0.0.1:${moodPort}/status`);
const p44 = await httpJson('http://127.0.0.1:61944/health');
const portsOk = p42 && p43.ok === true && p44.ok === true;
const portDetail = [`鲸语 ${stagePort} ${p42 ? '✔' : '✘'}`, `外壳 ${moodPort} ${p43.ok ? '✔' : '✘'}`, `桥 61944 ${p44.ok ? '✔' : '✘'}`].join('｜');
add('端口/服务', portsOk ? 'ok' : 'fail', portDetail,
  '鲸语没起 → 重新启用插件（或开发时 restart-shell）；外壳没起 → 看 data/pet.log；桥没起 → `dsh plugin add` 后要完整重启 DSH。');

// ── 7 STT provider（DSH 内部配置，探测不到）──
add('语音识别 provider', 'warn', '需要在 DSH 设置里选 SenseVoice（本项目探测不到 DSH 内部配置）',
  '打开 DSH 设置 → 语音识别 → 选 SenseVoice；没有模型会自动下（231 MB）。不选则语音 503。');

// ── 8 麦克风 ──
add('麦克风权限', 'warn', 'Windows 隐私设置要允许桌面应用访问麦克风（探测不到，只能人工确认）',
  '设置 → 隐私和安全性 → 麦克风 → 允许桌面应用访问麦克风。');

// ── 9 朗读音色 ──
let voices = '', voiceLevel = 'fail', voiceDetail = '查不到 SAPI 音色';
try {
  const ps = spawnSync('powershell', ['-NoProfile', '-Command', "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name }"], { encoding: 'utf8', timeout: 15000 });
  if (EPERM(ps)) { voiceLevel = 'warn'; voiceDetail = '沙箱里起不了 powershell，无法列音色'; }
  else {
    voices = String(ps.stdout || '').trim();
    const want = cfgGet('ttsVoice', 'Microsoft Huihui Desktop');
    if (voices && voices.includes(want)) { voiceLevel = 'ok'; voiceDetail = want; }
    else if (voices) { voiceLevel = 'fail'; voiceDetail = '已装：' + voices.split('\n').map((s) => s.trim()).filter(Boolean).join(' / '); }
  }
} catch {}
add('朗读音色', voiceLevel, voiceDetail,
  `装中文语音包（设置 → 时间和语言 → 语言 → 添加中文语音），或在右键菜单「音色」里换一个已装的。配置要的是 ${cfgGet('ttsVoice', 'Microsoft Huihui Desktop')}。`);

// ── 10 TTS 服务 61945 ──
const p45 = await httpJson('http://127.0.0.1:61945/health');
add('TTS 服务 61945', p45.ok === true ? 'ok' : 'fail', p45.ok ? '在线' : (p45.error || '没响应'),
  'TTS 由外壳（Host 正常令牌）派生，不能在 DSH 工具沙箱子进程里跑（SAPI 会报「没有当前安全设置可用的语音」）。外壳起来它还没起来就看 data/pet.log。');

// ── 11 DSH 版本 ──
let dshVer = String(process.env.DSH_VERSION || '').trim();
if (!dshVer) {
  try {
    const r = spawnSync('dsh', ['--version'], { encoding: 'utf8', timeout: 6000, shell: true });
    if (r.status === 0) dshVer = String(r.stdout || '').trim().split('\n').pop();
  } catch {}
}
const dshMatch = !!dshVer && dshVer.includes(EXPECTED_DSH);
add('DSH 版本', dshVer && !dshMatch ? 'warn' : 'ok', dshVer || `读不到（期望 ${EXPECTED_DSH}）`,
  `本项目按 ${EXPECTED_DSH} 的 Host API 适配；版本差太多时桥可能挂，升级前先备份 profile。`);

// ── 12 当前模型档案（精标 / 通用 / 未标定）──
let prof = (p43.ok && p43.json && p43.json.profile) ? p43.json.profile : null;
if (!prof) {
  try {
    const m = createRequire(path.join(SHELL, 'src', 'x.js'))(path.join(SHELL, 'src', 'pet-profile.js'));
    prof = m.load(modelDir).describe;
  } catch {}
}
add('模型档案', prof && prof.status !== 'none' ? 'ok' : 'fail',
  prof ? `${prof.label}（${prof.zones} 区 / ${prof.parts} 挂点）${prof.note ? '｜' + prof.note : ''}` : '查不到',
  '把 <模型目录>/pet-profile.json 放好（用 tools/wizard.mjs 或 tools/calibrate 标一次）；没有就退化为通用粗区。');

const fails = items.filter((i) => i.level === 'fail');
const warns = items.filter((i) => i.level === 'warn');
if (JSON_OUT) {
  console.log(JSON.stringify({ shell: SHELL, ok: fails.length === 0, total: items.length, fails: fails.length, warns: warns.length, items }, null, 2));
} else {
  console.log(`桌宠体检 · ${SHELL}\n`);
  for (const it of items) {
    const mark = it.level === 'ok' ? '✔' : it.level === 'warn' ? '!' : '✘';
    console.log(`${mark} ${it.name.padEnd(14)} ${it.detail}`);
    if (it.level !== 'ok' && it.fix) console.log(`    → ${it.fix}`);
  }
  console.log(`\n${items.length} 项：${items.filter((i) => i.level === 'ok').length} 绿 / ${warns.length} 需人工确认 / ${fails.length} 红`);
  if (fails.length) console.log('红的按每项下面的「→ 怎么修」处理；改完重跑一次。');
}
process.exit(fails.length ? 1 : 0);
