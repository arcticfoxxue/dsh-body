#!/usr/bin/env node
// 首启向导（P2）：9 步，缺什么当场说。能交互就一步步问；也能用参数全自动（CI / 复现）。
//
//   node tools/wizard.mjs
//   node tools/wizard.mjs --jingyu <目录> --model <目录> --core <min.js> --python <exe> [--yes]
//   node tools/wizard.mjs --json --yes --jingyu ... （机器可读结果）
//
// 九步：① DSH 版本 ② 鲸语 ③ 打补丁 ④ 模型 ⑤ Cubism Core ⑥ Python ⑦ Electron ⑧ 写 config ⑨ doctor
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.join(HERE, '..');
const JSON_OUT = process.argv.includes('--json');
const YES = process.argv.includes('--yes');
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : dflt; };
const CFG = createRequire(path.join(SHELL, 'src', 'x.js'))(path.join(SHELL, 'src', 'config.js'));
const EXPECTED_JY = '1.4.0-beta.3';
const EXPECTED_DSH = '0.2.1-rc.2';

const steps = [];
const say = (m) => { if (!JSON_OUT) console.log(m); };
const step = (n, name, status, detail) => { steps.push({ n, name, status, detail }); say(`${status === 'ok' ? '✔' : status === 'warn' ? '!' : '✘'} ${n}. ${name}：${detail}`); };
const exists = (p) => { try { return !!p && fs.existsSync(p); } catch { return false; } };

let rl = null;
async function ask(q, dflt = '') {
  if (YES || JSON_OUT) return String(dflt || '');
  if (!rl) rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`${q}${dflt ? `（默认 ${dflt}）` : ''}: `)).trim();
  return a || dflt;
}

// ① DSH 版本
let dshVer = String(process.env.DSH_VERSION || '').trim();
if (!dshVer) {
  const r = spawnSync('dsh', ['--version'], { encoding: 'utf8', timeout: 6000, shell: true });
  if (r.status === 0) dshVer = String(r.stdout || '').trim().split('\n').pop();
}
step(1, 'DSH 版本', !dshVer ? 'warn' : (dshVer.includes(EXPECTED_DSH) ? 'ok' : 'warn'), dshVer || `读不到（按 ${EXPECTED_DSH} 适配，继续）`);

// ② 鲸语
let jingyu = arg('--jingyu', '') || String(CFG.load().jingyuRepo || '');
if (!jingyu) jingyu = await ask('鲸语目录（含 server.py；没有就去下载 1.4.0-beta.3）');
let jyVer = '';
try { jyVer = JSON.parse(fs.readFileSync(path.join(jingyu, 'beta.json'), 'utf8')).version || ''; } catch {}
const jyOk = !!jingyu && exists(path.join(jingyu, 'server.py'));
if (!jyOk) {
  step(2, '鲸语', 'fail', jingyu ? `不是鲸语目录（找不到 server.py）：${jingyu}` : '没有填鲸语目录');
  say('   鲸语没有 license，本项目不分发：请自行下载 1.4.0-beta.3 后重跑向导。');
} else {
  step(2, '鲸语', !jyVer || jyVer === EXPECTED_JY ? 'ok' : 'warn', `${jingyu}｜版本 ${jyVer || '未知'}${jyVer && jyVer !== EXPECTED_JY ? `（期望 ${EXPECTED_JY}，锚点可能对不上）` : ''}`);
}

// ③ 打补丁（9 处）
if (jyOk) {
  const patchScript = path.join(SHELL, 'patch', 'apply-jingyu.mjs');
  const check = () => {
    const r = spawnSync(process.execPath, [patchScript, '--repo', jingyu, '--check', '--json'], { encoding: 'utf8' });
    try { return JSON.parse(r.stdout); } catch { return null; }
  };
  let c = check();
  if (c && c.ok) step(3, '鲸语补丁', 'ok', `9/9 ok（${jyVer || '?'}）`);
  else {
    say('   补丁不完整，正在打…');
    const r = spawnSync(process.execPath, [patchScript, '--repo', jingyu, '--json'], { encoding: 'utf8' });
    c = check();
    if (c && c.ok) step(3, '鲸语补丁', 'ok', '刚打完 9/9 ok（重启鲸语后生效）');
    else {
      let err = String(r.stderr || '').trim().split('\n')[0];
      try { err = (JSON.parse(r.stdout).errors || []).map((x) => x.id + ':' + x.note).join('；') || err; } catch {}
      step(3, '鲸语补丁', 'fail', err || '补丁没打全，看 patch/apply-jingyu.mjs --check');
    }
  }
} else step(3, '鲸语补丁', 'fail', '跳过（鲸语没找到）');

// ④ 模型
let modelDir = arg('--model', '') || String(CFG.load().modelDir || '');
if (!modelDir) modelDir = await ask('模型目录（含 *.model3.json）');
let model3 = '';
try { model3 = fs.readdirSync(modelDir).find((f) => f.toLowerCase().endsWith('.model3.json')) || ''; } catch {}
if (!model3) step(4, '模型', 'fail', modelDir ? `目录里没有 *.model3.json：${modelDir}` : '没有填模型目录');
else {
  const exp3 = (() => { try { return fs.readdirSync(path.join(modelDir, 'Exp3')).length; } catch { return 0; } })();
  const anim = (() => { try { return fs.readdirSync(path.join(modelDir, 'Animation')).length; } catch { return 0; } })();
  const lvl = exp3 && anim ? 'ok' : 'warn';
  step(4, '模型', lvl, `${model3}｜Exp3 ${exp3}｜Animation ${anim}${exp3 ? '' : '（没有 Exp3 → 没有表情）'}${anim ? '' : '（没有 Animation → 没有手势）'}`);
}

// ⑤ Cubism Core（用户自备）
const core = arg('--core', '') || (jingyu ? path.join(jingyu, 'web', 'vendor', 'live2dcubismcore.min.js') : '');
if (exists(core)) step(5, 'Cubism Core', 'ok', core);
else {
  const from = await ask('Core 文件路径（live2dcubismcore.min.js；没有就去 Live2D 官方下载后指过来）');
  if (exists(from)) {
    try {
      fs.mkdirSync(path.join(jingyu, 'web', 'vendor'), { recursive: true });
      fs.copyFileSync(from, path.join(jingyu, 'web', 'vendor', 'live2dcubismcore.min.js'));
      step(5, 'Cubism Core', 'ok', '已复制到鲸语 web/vendor/');
    } catch (e) { step(5, 'Cubism Core', 'fail', '复制失败：' + e.message); }
  } else step(5, 'Cubism Core', exists(core) ? 'ok' : 'fail', '缺 live2dcubismcore.min.js（Core 是 Live2D 专有授权，本项目不分发）');
}

// ⑥ Python：pythonPath → WHALE_PET_PYTHON → DSH runtime → 插件自带 → python → py -3
let pyOk = false, pyDetail = '';
{
  const R = CFG.resolve({ ...CFG.load(), jingyuRepo: jingyu, modelDir });
  const probe = spawnSync(R.python, [...(R.pythonArgs || []), '-c', 'print(1)'], { encoding: 'utf8', timeout: 8000 });
  if (probe.status === 0) { pyOk = true; pyDetail = `${R.python}（${R.pythonSource}）`; }
  else {
    const launcher = CFG.findPyLauncher();
    const p2 = spawnSync(launcher.cmd, [...launcher.args, '-c', 'print(1)'], { encoding: 'utf8', timeout: 8000 });
    if (p2.status === 0) { pyOk = true; pyDetail = 'py -3 可用（python 不在 PATH）'; }
    else {
      say('   五条探测都没找到 Python，正在下 embeddable（约 11 MB，只给鲸语用）…');
      const r = spawnSync(process.execPath, [path.join(HERE, 'install-python.mjs'), ...(JSON_OUT ? ['--json'] : [])], { encoding: 'utf8', timeout: 20 * 60 * 1000, stdio: JSON_OUT ? 'pipe' : 'inherit' });
      const R2 = CFG.resolve({ ...CFG.load(), jingyuRepo: jingyu, modelDir });
      const p3 = spawnSync(R2.python, [...(R2.pythonArgs || []), '-c', 'print(1)'], { encoding: 'utf8', timeout: 8000 });
      if (p3.status === 0) { pyOk = true; pyDetail = `已下载 embeddable：${R2.python}`; }
      else pyDetail = '找不到 Python 3.10+（自动下载也没成功）';
    }
  }
}
step(6, 'Python', pyOk ? 'ok' : 'fail', pyDetail + (pyOk ? '' : '：装一个 Python 3.10+，或在设置里填 pythonPath；鲸语只用标准库'));

// ⑦ Electron：只下载，不注册自启
const electronExe = String(arg('--electron', '') || process.env.WHALE_PET_ELECTRON || '').trim();
// Electron 有两个合法落地点：稳定目录 ELECTRON_DIR（%LOCALAPPDATA%\whale-pet\electron，
// install-electron.mjs 默认就装这儿）和旧的数据目录。只认后者会让「已经装好」的机器在向导里报下载失败。
const electronPaths = [
  electronExe,
  CFG.ELECTRON_DIR ? path.join(CFG.ELECTRON_DIR, 'electron.exe') : '',
  path.join(CFG.DATA_DIR, 'electron', 'electron.exe'),
  path.join(SHELL, 'node_modules', 'electron', 'dist', 'electron.exe'),
].filter(Boolean);
const localElectron = electronPaths.find((p) => exists(p));
if (localElectron) step(7, 'Electron', 'ok', localElectron);
else {
  say('   没找到 Electron（357 MB，不进 npm 包）。正在首次下载…');
  const r = spawnSync(process.execPath, [path.join(HERE, 'install-electron.mjs'), ...(JSON_OUT ? ['--json'] : [])], { encoding: 'utf8', timeout: 30 * 60 * 1000 });
  const found = electronPaths.find((p) => exists(p));
  const why = String(r.stderr || '').split('\n').map((s) => s.trim()).filter(Boolean)[0] || '下载失败，可手动放到 data/electron/ 或用 electronPath 指定';
  step(7, 'Electron', found ? 'ok' : 'fail', found || why);
}

// ⑧ 写配置（11 个功能键，只补空值，不覆盖用户改过的）
{
  const cur = CFG.load();
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const profile = process.env.DSH_PROFILE || 'desktop';
  const wanted = {
    jingyuRepo: jingyu || cur.jingyuRepo,
    modelDir: modelDir || cur.modelDir,
    pythonPath: String(arg('--python', '') || cur.pythonPath || ''),
    dshWatch: cur.dshWatch !== undefined ? cur.dshWatch : true,
    dshSessionsDir: cur.dshSessionsDir || path.join(home, '.dsh', 'profiles', profile, 'sessions'),
    // 不往配置里写 TTS 脚本的绝对路径：外壳自己会默认用自己的 tools/tts-voice.mjs。
    // 写死绝对路径的后果是——换 profile、重装、改成 junction 安装后路径失效，朗读静默失效。
    voicePrepare: cur.voicePrepare || '',
    voiceWavDir: cur.voiceWavDir || path.join(CFG.DATA_DIR, 'voice'),
    bridgeUrl: cur.bridgeUrl || 'http://127.0.0.1:61944/event',
    action: cur.action || 'pet',
    speakReplies: cur.speakReplies !== undefined ? cur.speakReplies : false,
    bubblePos: cur.bubblePos || 'left',
  };
  const filled = Object.entries(wanted).filter(([k, v]) => {
    const old = cur[k];
    return (old === undefined || old === '' || old === null) && v !== '' && v !== undefined;
  }).map(([k]) => k);
  try {
    CFG.save(wanted);
    step(8, '写入配置', 'ok', `${CFG.CFG_FILE}${filled.length ? `（补了 ${filled.join('/')}）` : '（已是最新）'}`);
  } catch (e) { step(8, '写入配置', 'fail', e.message); }
}

// ⑨ doctor
const doc = spawnSync(process.execPath, [path.join(HERE, 'doctor.mjs')], { encoding: 'utf8', timeout: 120000 });
const docTxt = String(doc.stdout || '');
const reds = (docTxt.match(/^✘/gm) || []).length;
step(9, 'doctor', reds === 0 ? 'ok' : 'warn', reds === 0 ? '12 项无红项（2 项需人工确认：STT provider / 麦克风）' : `${reds} 项红：跑 node tools/doctor.mjs 看「怎么修」`);

if (!JSON_OUT) {
  say('\n提示：语音要在 DSH 设置里选 SenseVoice；插件启用时桌宠自己出现，禁用后重启 DSH 也不会出现（没有开机自启）。');
  say('下一步：node tools/doctor.mjs 复核，然后正常启动 DSH。');
}
if (rl) rl.close();

const fails = steps.filter((s) => s.status === 'fail');
if (JSON_OUT) console.log(JSON.stringify({ ok: fails.length === 0, steps, config: CFG.CFG_FILE }, null, 2));
process.exit(fails.length ? 1 : 0);
